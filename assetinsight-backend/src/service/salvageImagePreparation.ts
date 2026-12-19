import { SALVAGE_AI_BATCH_SIZE, SALVAGE_MAX_PHOTOS } from "../utils/salvagePhotoLimits.js";
import axios from "axios";
import sharp from "sharp";
import { normalizeHeicToJpegBuffer } from "../utils/imageProcessing.js";
import { mapWithConcurrency } from "../utils/concurrency.js";
import { drawDamageLoops, salvageDamageCropBox, type SalvageDamageMark } from "../utils/salvageDamageMarks.js";
import { auctioneerReportPdfMaxBytes } from "../utils/auctioneerReportPdfLimit.js";

/**
 * Damage marks (owner, 2026-11-01; utils/salvageDamageMarks.ts): a marked
 * photo's copy has its loops drawn on, as the report prints it, and when close-
 * ups are asked for, damageCrops holds a full-detail close-up of each loop's
 * area, cut from the clean full-size original (not the 1600 px copy), in the
 * order the loops were drawn.
 *
 * The report cover shows clean photos (owner, 2026-11-01: "clean photos on
 * the cover"): for the indexes in cleanCopyIndexes, a marked photo also
 * returns cleanBuffer, the same copy without its loops, from the same download.
 * With cleanCopyMaxDimension, every photo in cleanCopyIndexes returns a clean
 * copy at that size, marked or not (the PDF's photo pages use smaller copies
 * than its full-bleed cover).
 */
export type SalvagePreparedPhoto = { buffer: Buffer; width: number; height: number; damageCrops?: Buffer[]; cleanBuffer?: Buffer };
export { SALVAGE_AI_BATCH_SIZE, SALVAGE_MAX_PHOTOS };
export const SALVAGE_AI_MAX_ENCODED_BYTES = 72 * 1024 * 1024;
/** Longest side of a document copy (Word report, PDF cover). */
export const SALVAGE_DOCUMENT_PHOTO_MAX = 1600;
/** Longest side of a PDF photo-page copy: two to a row, about 85 mm wide. */
export const SALVAGE_PDF_PHOTO_MAX = 1200;
/*
  Auctioneer 2.0 takes a returned Salvage Appraisal PDF of at most 25 MB, and a
  report can hold 500 photos (owner, 2026-12-16/17). Past 50 photos the photo
  pages share one budget, so the PDF aims at about 22 MB: what is left after the
  cover copies, logos, fonts and text, and after the CV and appendices. At 500
  photos each page copy is about 38 KB (around 600 px, still about 190 dpi at
  85 mm); up to about 100 photos they stay at 1200 px.

  The aim is 3 MB under Auctioneer's limit, which follows the server setting
  AUCTIONEER_REPORT_PDF_MAX_MB (owner 2026-12-19: "raise it to 50mb"): 22 MB at
  25, 47 MB at 50 (utils/auctioneerReportPdfLimit.ts).
*/
export const SALVAGE_PDF_HEADROOM_BYTES = 3 * 1024 * 1024;
/** What the whole PDF aims at: Auctioneer's limit less the headroom. */
export const salvagePdfTargetBytes = () => auctioneerReportPdfMaxBytes() - SALVAGE_PDF_HEADROOM_BYTES;
/** The cover's three clean 1600 px copies, logos, fonts and text. */
export const SALVAGE_PDF_FIXED_BYTES = 3 * 1024 * 1024;
/** The least the photo pages get when the CV and appendices are large. */
export const SALVAGE_PDF_MIN_PHOTO_BYTES = 8 * 1024 * 1024;
/** Bytes for all of a report's photo-page copies, given the PDF's other embedded files. */
export function salvagePdfPhotoBudget(otherBytes = 0): number {
  return Math.max(SALVAGE_PDF_MIN_PHOTO_BYTES, salvagePdfTargetBytes() - SALVAGE_PDF_FIXED_BYTES - Math.max(0, otherBytes));
}

/**
 * Keep the original dimensions and quality whenever the copy fits. For a
 * high-entropy image, reduce the quality first, then reduce the dimensions
 * proportionally. This only runs on ephemeral JPEGs, never on R2 originals.
 */
async function fitPhoto(buffer: Buffer, byteLimit: number, analysis = false): Promise<SalvagePreparedPhoto | undefined> {
  if (buffer.length <= byteLimit) return;
  const metadata = await sharp(buffer).metadata();
  let size = Math.max(metadata.width, metadata.height);
  for (let attempt = 0; attempt < 5; attempt++) {
    // Downsampling already removes high-frequency detail. On an AI copy,
    // try the proportional size with less JPEG loss before shrinking further.
    const { data, info } = await sharp(buffer)
      .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: analysis && attempt === 1 ? 78 : 72 }).toBuffer({ resolveWithObject: true });
    if (data.length <= byteLimit) return { buffer: data, width: info.width, height: info.height };
    const margin = analysis && attempt === 0 ? 1 : 0.93;
    size = Math.max(1, Math.floor(size * Math.sqrt(byteLimit / data.length) * margin));
  }
  throw new Error("A photo could not be fitted to the request.");
}

/** Ephemeral AI/document copies only; stored originals and URL order are unchanged. */
export async function prepareSalvagePhotos(imageUrls: string[], options: {
  maxEncodedBytes?: number;
  /** Total across all units, so splitting the gallery cannot multiply the document memory allowance. */
  reportPhotoCount?: number;
  /** Damage marks per photo, aligned with imageUrls; their loops are drawn on the copies. */
  damageMarks?: (SalvageDamageMark | undefined)[];
  /** Also cut a close-up of each marked area (the analysis asks; documents do not). */
  damageCloseUps?: boolean;
  /** Photos that also need a copy without loops (the report cover). */
  cleanCopyIndexes?: number[];
  /** Longest side of each copy; SALVAGE_DOCUMENT_PHOTO_MAX when not given. */
  maxDimension?: number;
  /** Make every clean copy at this size instead of reusing the photo's own copy. */
  cleanCopyMaxDimension?: number;
  /** All photo copies of a report over 50 photos share this many bytes (72 MB when not given). */
  pagePhotoBudgetBytes?: number;
  signal?: AbortSignal;
} = {}): Promise<SalvagePreparedPhoto[]> {
  const copy = (input: Buffer, size: number) => sharp(input, { limitInputPixels: 40_000_000 })
    .rotate().resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 82 }).toBuffer({ resolveWithObject: true });
  if (imageUrls.length > SALVAGE_MAX_PHOTOS) throw new Error(`Salvage supports at most ${SALVAGE_MAX_PHOTOS} photos; no photos were discarded.`);
  const analysis = options.damageCloseUps === true;
  // Leave room for the bounded 180 kB research text, image labels and JSON.
  let encodedBytes = (analysis ? 256 : 64) * 1024;
  const requestedBytes = options.maxEncodedBytes ?? 256 * 1024 * 1024;
  const maxBytes = analysis ? Math.min(requestedBytes, SALVAGE_AI_MAX_ENCODED_BYTES) : requestedBytes;
  const dimension = options.maxDimension ?? SALVAGE_DOCUMENT_PHOTO_MAX;
  const maxDimension = analysis ? Math.min(dimension, 1600) : dimension;
  const cleanIndexes = new Set(options.cleanCopyIndexes || []);
  const copies = imageUrls.reduce((total, _, index) => total + 1 + Number(cleanIndexes.has(index))
    + (options.damageCloseUps ? options.damageMarks?.[index]?.regions.length || 0 : 0), 0);
  if (analysis && copies > SALVAGE_AI_BATCH_SIZE) throw new Error("Too many images and close-ups for one salvage analysis request.");
  if (!Number.isFinite(maxBytes) || maxBytes <= encodedBytes) throw new Error("Image preparation size limit exceeded.");
  // Each group of 3 bytes expands to 4 base64 bytes. Count every crop and
  // every optional clean cover copy in the request before doing any downloads.
  const copyLimit = Math.floor((maxBytes - encodedBytes) / Math.max(copies, 1) / 4) * 3;
  const reportCount = Math.max(imageUrls.length, options.reportPhotoCount || 0);
  // Limit combined document graphics without reducing the quality of the
  // original 50-photo reports or the full-size clean cover images.
  const pageBudget = options.pagePhotoBudgetBytes ?? 72 * 1024 * 1024;
  const pageLimit = reportCount > 50 ? Math.min(copyLimit, Math.floor(pageBudget / reportCount)) : copyLimit;
  // Stop sibling downloads on failure. Otherwise the other runners could
  // keep downloading the remainder of a failed 100-photo batch during retry.
  const batch = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, batch.signal]) : batch.signal;
  return mapWithConcurrency(imageUrls, 4, async (url, index) => {
    try {
      signal.throwIfAborted();
      const response = await axios.get(url, {
        responseType: "arraybuffer", timeout: 30_000, maxContentLength: 30 * 1024 * 1024,
        maxBodyLength: 30 * 1024 * 1024, maxRedirects: 3, signal,
      });
      signal.throwIfAborted();
      const source = Buffer.isBuffer(response.data) ? response.data : Buffer.from(response.data as ArrayBuffer);
      const normalized = await normalizeHeicToJpegBuffer(source, { maxInputPixels: 40_000_000 });
      signal.throwIfAborted();
      const result = await copy(normalized, maxDimension);
      const mark = options.damageMarks?.[index];
      const originalCopy = mark?.loops.length ? await drawDamageLoops(result.data, result.info.width, result.info.height, mark.loops) : result.data;
      const fitted = await fitPhoto(originalCopy, pageLimit, analysis);
      const buffer = fitted?.buffer || originalCopy;
      encodedBytes += Math.ceil(buffer.length / 3) * 4;
      const originalClean = !cleanIndexes.has(index) ? undefined
        : options.cleanCopyMaxDimension ? (await copy(normalized, options.cleanCopyMaxDimension)).data
        : buffer !== result.data ? result.data : undefined;
      const cleanBuffer = originalClean && ((await fitPhoto(originalClean, copyLimit))?.buffer || originalClean);
      if (cleanBuffer) encodedBytes += Math.ceil(cleanBuffer.length / 3) * 4;
      let damageCrops: Buffer[] | undefined;
      if (options.damageCloseUps && mark?.regions.length) {
        // The loops were placed on the photo as displayed, so crop the
        // orientation-corrected original at full resolution.
        const oriented = await sharp(normalized, { limitInputPixels: 40_000_000 }).rotate().toBuffer({ resolveWithObject: true });
        damageCrops = [];
        for (const region of mark.regions) {
          signal.throwIfAborted();
          const originalCrop = await sharp(oriented.data, { limitInputPixels: 40_000_000 })
            .extract(salvageDamageCropBox(region, oriented.info.width, oriented.info.height))
            .resize({ width: 1200, height: 1200, fit: "inside", withoutEnlargement: true })
            .jpeg({ quality: 85 }).toBuffer();
          const crop = (await fitPhoto(originalCrop, copyLimit, analysis))?.buffer || originalCrop;
          encodedBytes += Math.ceil(crop.length / 3) * 4;
          damageCrops.push(crop);
        }
      }
      if (encodedBytes > maxBytes) throw new Error("Image preparation size limit exceeded.");
      return { buffer, width: fitted?.width ?? result.info.width, height: fitted?.height ?? result.info.height, ...(damageCrops ? { damageCrops } : {}), ...(cleanBuffer ? { cleanBuffer } : {}) };
    } catch {
      batch.abort();
      options.signal?.throwIfAborted();
      // A partial report would silently lose evidence. Fail without logging URLs,
      // which may contain bearer-like data, and retain every original for retry.
      throw new Error("A salvage photo could not be prepared. Original photos are retained; retry report generation.");
    }
  });
}

/** Bound each AI request independently; a document's complete gallery is not one AI request. */
export function salvagePhotoBatches(
  imageUrls: string[],
  marks: (SalvageDamageMark | undefined)[] = [],
  maximumInputs = SALVAGE_AI_BATCH_SIZE,
): { startIndex: number; urls: string[] }[] {
  if (imageUrls.length > SALVAGE_MAX_PHOTOS) throw new Error(`Salvage supports at most ${SALVAGE_MAX_PHOTOS} photos; no photos were discarded.`);
  if (!Number.isInteger(maximumInputs) || maximumInputs < 1 || maximumInputs > SALVAGE_AI_BATCH_SIZE) {
    throw new Error("Invalid salvage photo batch size.");
  }
  const batches: { startIndex: number; urls: string[] }[] = [];
  let start = 0, images = 0;
  for (let index = 0; index < imageUrls.length; index++) {
    const count = 1 + (marks[index]?.regions.length || 0);
    if (count > maximumInputs) throw new Error("A photo's damage close-ups exceed the bounded request size.");
    // A legacy checkpoint always began a new stage every ten originals,
    // even if close-ups had already forced an earlier split inside that page.
    const legacyBoundary = maximumInputs === 10 && index % 10 === 0;
    if (images && (legacyBoundary || images + count > maximumInputs)) {
      batches.push({ startIndex: start, urls: imageUrls.slice(start, index) });
      start = index;
      images = 0;
    }
    images += count;
  }
  if (images) batches.push({ startIndex: start, urls: imageUrls.slice(start) });
  return batches;
}
