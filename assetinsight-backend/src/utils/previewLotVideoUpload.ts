/**
 * Adding a video to a lot from a saved Lot Listing preview (owner, 2026-11-27:
 * "if i upload, can it not process it like the way it does if i had use asset
 * insight camera"). It can: the server never converts camera video either. A
 * camera clip is stored as the MP4/MOV the phone recorded and listed on the
 * lot (`video_urls`) and in the report's own list (`videoUrls`). The listing
 * ZIP, the YouTube upload and the Auctioneer YouTube link read only those, so a
 * video saved the same way here goes through exactly the same steps.
 *
 * YouTube trusts a lot video only when the report's own `videoUrls` lists it
 * (youtubeVideoPolicy.ts trustedLotVideos), and clients can send any lot
 * fields back on Save, so only this server code adds to that list.
 *
 * Unlike a phone camera clip, a laptop file can be any size or format, so this
 * accepts MP4 / MOV (checked from the file's bytes, not its name) up to a size
 * limit, and every file is checked before any is stored.
 */
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { getPositiveIntEnv } from "./concurrency.js";
import { reportJobStorage } from "./multerStorage.js";
import { cleanupMulterFiles } from "./reportTempFiles.js";
import { getCurrentR2StorageTarget, getR2PublicUrl, headR2Object, uploadFilePathToR2 } from "./r2Storage/r2Upload.js";
import { normalizePreviewLotKey } from "./previewLotImageUpload.js";
import { matchesSupportMediaSignature } from "./supportMediaSignature.js";

/** Largest single video accepted from a preview (default 500 MB). */
export const PREVIEW_LOT_VIDEO_MAX_BYTES = getPositiveIntEnv(
  "PREVIEW_LOT_VIDEO_MAX_BYTES",
  500 * 1024 * 1024
);
/** Videos per request, and per lot in total. */
export const PREVIEW_LOT_VIDEO_MAX_FILES = 5;
export const PREVIEW_LOT_VIDEO_MAX_PER_LOT = 10;

const VIDEO_EXTENSIONS = new Set([".mp4", ".m4v", ".mov"]);
const VIDEO_MIME_TYPES = new Set(["video/mp4", "video/quicktime", "video/x-m4v"]);

class PreviewVideoUploadError extends Error {
  constructor(message: string, public statusCode = 400, public code = "preview_video_invalid") {
    super(message);
  }
}

const maxSizeLabel = () => PREVIEW_LOT_VIDEO_MAX_BYTES < 1024 * 1024
  ? `${Math.floor(PREVIEW_LOT_VIDEO_MAX_BYTES / 1024)} KB`
  : `${Math.floor(PREVIEW_LOT_VIDEO_MAX_BYTES / (1024 * 1024))} MB`;

const multerUpload = multer({
  storage: reportJobStorage,
  limits: {
    files: PREVIEW_LOT_VIDEO_MAX_FILES,
    fileSize: PREVIEW_LOT_VIDEO_MAX_BYTES,
    fields: 1,
    parts: PREVIEW_LOT_VIDEO_MAX_FILES + 2,
    fieldSize: 16 * 1024 * 1024,
  },
  fileFilter: (_req, file, cb) => {
    const extension = (file.originalname.match(/\.[^./\\]+$/)?.[0] || "").toLowerCase();
    // Windows browsers often send no type for .mov; the bytes are checked later.
    const looksLikeVideo = VIDEO_MIME_TYPES.has(String(file.mimetype).toLowerCase()) || VIDEO_EXTENSIONS.has(extension);
    if (!looksLikeVideo) {
      cb(new PreviewVideoUploadError("Only MP4 or MOV videos can be added to a lot."));
      return;
    }
    cb(null, true);
  },
}).fields([
  { name: "videos", maxCount: PREVIEW_LOT_VIDEO_MAX_FILES },
  { name: "videos[]", maxCount: PREVIEW_LOT_VIDEO_MAX_FILES },
]);

/** Multer for preview videos, answering its refusals as JSON with a clear reason. */
export function previewLotVideoUploadMiddleware(req: Request, res: Response, next: NextFunction) {
  multerUpload(req, res, async (error: unknown) => {
    if (!error) return next();
    await cleanupMulterFiles(collectPreviewVideoUploadFiles((req as any).files));
    const multerCode = (error as any)?.code;
    const message = multerCode === "LIMIT_FILE_SIZE"
      ? `Each video must be ${maxSizeLabel()} or smaller.`
      : multerCode === "LIMIT_FILE_COUNT" || multerCode === "LIMIT_UNEXPECTED_FILE"
        ? `Add up to ${PREVIEW_LOT_VIDEO_MAX_FILES} videos at a time.`
        : error instanceof PreviewVideoUploadError
          ? error.message
          : "The videos could not be received. Try again.";
    return res.status(multerCode === "LIMIT_FILE_SIZE" ? 413 : 400).json({ code: "preview_video_invalid", message });
  });
}

export function collectPreviewVideoUploadFiles(files: unknown): Express.Multer.File[] {
  if (Array.isArray(files)) return files as Express.Multer.File[];
  const byField = files as Record<string, Express.Multer.File[]> | undefined;
  if (!byField || typeof byField !== "object") return [];
  return [
    ...(Array.isArray(byField.videos) ? byField.videos : []),
    ...(Array.isArray(byField["videos[]"]) ? byField["videos[]"] : []),
  ];
}

/**
 * MP4 and MOV are both ISO media files: bytes 4-8 read "ftyp", and the brand
 * after it tells QuickTime ("qt  ") from MP4. Returns null for anything else.
 */
export async function detectPreviewVideoMedia(
  filePath: string
): Promise<{ extension: ".mp4" | ".mov"; contentType: "video/mp4" | "video/quicktime" } | null> {
  const handle = await fs.open(filePath, "r");
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead !== header.length) return null;
    const description = matchesSupportMediaSignature("video/quicktime", header)
      ? { extension: ".mov", contentType: "video/quicktime" } as const
      : matchesSupportMediaSignature("video/mp4", header)
        ? { extension: ".mp4", contentType: "video/mp4" } as const
        : null;
    if (!description) return null;
    const file = await handle.stat();
    if (!file.isFile() || file.size > PREVIEW_LOT_VIDEO_MAX_BYTES) return null;
    const shortSize = header.readUInt32BE(0);
    const boxSize = shortSize === 1 ? header.readBigUInt64BE(8) : BigInt(shortSize);
    // The format box consists of the brand/version plus optional 4-byte
    // compatible brands. A video also needs media boxes after that header.
    return boxSize % 4n === 0n && boxSize + 8n <= BigInt(file.size) ? description : null;
  } finally {
    await handle.close();
  }
}

async function sha256File(filePath: string): Promise<string> {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) digest.update(chunk as Buffer);
  return digest.digest("hex");
}

/** One immutable object per report, lot and content. */
export function buildPreviewVideoObjectKey(input: {
  reportId: unknown;
  lotKey: unknown;
  contentDigest: string;
  extension: string;
}): string {
  const reportId = String(input.reportId || "").trim();
  const lotKey = String(input.lotKey ?? "").trim();
  if (!reportId) throw new Error("Report identity is required for preview video upload.");
  if (!lotKey) throw new Error("Lot identity is required for preview video upload.");
  const scope = createHash("sha256").update(`lot-listing-video\0${reportId}\0${lotKey}`).digest("hex").slice(0, 24);
  return `uploads/lot-listing/preview-additions/videos/${scope}/${input.contentDigest}${input.extension}`;
}

const urlList = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((item) => String(item || "").trim()).filter(Boolean) : [];

function stableLotId(lot: any): string {
  return String(lot?.lot_id ?? lot?.id ?? lot?._id ?? "").trim();
}

function findPreviewVideoLotIndex(previewData: any, lotKey: string): number {
  const lots = Array.isArray(previewData?.lots) ? previewData.lots : [];
  const wanted = String(lotKey ?? "").trim();
  if (!wanted) return -1;
  const exact = lots.flatMap((lot: any, index: number) => stableLotId(lot) === wanted ? [index] : []);
  if (exact.length) return exact.length === 1 ? exact[0] : -1;
  const number = normalizePreviewLotKey(wanted);
  if (!number) return -1;
  const numbered = lots.flatMap((lot: any, index: number) =>
    normalizePreviewLotKey(lot?.lot_number) === number ? [index] : []);
  return numbered.length === 1 ? numbered[0] : -1;
}

export function assertSavedPreviewVideoLot(savedPreview: any, editedPreview: any, lotKey: string): void {
  const savedIndex = findPreviewVideoLotIndex(savedPreview, lotKey);
  const editedIndex = findPreviewVideoLotIndex(editedPreview, lotKey);
  if (savedIndex < 0 || editedIndex < 0) {
    throw new PreviewVideoUploadError("Lot not found. Refresh the preview and try again.", 404);
  }
  if (stableLotId(savedPreview.lots[savedIndex]) !== stableLotId(editedPreview.lots[editedIndex])) {
    throw new PreviewVideoUploadError("The lot changed. Refresh the preview and try again.", 409);
  }
}

/**
 * Takes one video off a lot (owner, 2026-11-27: "add video remove option").
 * Camera clips and preview-added videos alike. It also leaves the report's own
 * list and the preview's copy unless another lot still shows it: the ZIP adds
 * every listed video no lot claims as "Unassigned-Video", and YouTube uploads
 * only videos a lot shows. The stored file is kept (photo removal keeps
 * originals too), so nothing is lost if it was removed by mistake.
 */
export function removeVideoFromPreviewLot(input: {
  previewData: any;
  rootVideoUrls: unknown;
  lotKey: string;
  url: unknown;
}): { previewData: any; videoUrls: string[]; lotIndex: number; removed: string } {
  const previewData = input.previewData && typeof input.previewData === "object" ? input.previewData : {};
  const lots = Array.isArray(previewData.lots) ? [...previewData.lots] : [];
  const lotIndex = findPreviewVideoLotIndex(previewData, input.lotKey);
  if (lotIndex < 0 || !lots[lotIndex]) throw new PreviewVideoUploadError("Lot not found for video removal.", 404);
  const url = typeof input.url === "string" ? input.url.trim() : "";
  const lotVideos = urlList(lots[lotIndex].video_urls);
  if (!url || !lotVideos.includes(url)) {
    throw new PreviewVideoUploadError("That video is no longer on this lot. Refresh the preview.", 404, "preview_video_not_found");
  }
  lots[lotIndex] = { ...lots[lotIndex], video_urls: lotVideos.filter((item) => item !== url) };
  const stillShown = lots.some((lot: any) => urlList(lot?.video_urls).includes(url));
  const without = (value: unknown) => urlList(value).filter((item) => stillShown || item !== url);
  return {
    previewData: {
      ...previewData,
      lots,
      ...(Array.isArray(previewData.videoUrls) ? { videoUrls: without(previewData.videoUrls) } : {}),
    },
    videoUrls: without(input.rootVideoUrls),
    lotIndex,
    removed: url,
  };
}

export type PreviewLotVideoUploadResult = {
  previewData: any;
  videoUrls: string[];
  lotIndex: number;
  added: { url: string; name: string }[];
  duplicatesSkipped: number;
};

/**
 * Stores the videos and lists each on the lot, in the report's own list and,
 * when the preview keeps one, in the preview's copy (which the files job reads
 * first). Temporary upload files are always removed.
 */
export async function appendVideosToPreviewLot(input: {
  previewData: any;
  rootVideoUrls: unknown;
  reportId: string;
  lotKey: string;
  files: Express.Multer.File[];
}): Promise<PreviewLotVideoUploadResult> {
  try {
    const previewData = input.previewData && typeof input.previewData === "object" ? input.previewData : {};
    const lots = Array.isArray(previewData.lots) ? [...previewData.lots] : [];
    const lotIndex = findPreviewVideoLotIndex(previewData, input.lotKey);
    if (lotIndex < 0 || !lots[lotIndex]) throw new PreviewVideoUploadError("Lot not found for video upload.", 404);
    if (!input.files.length) throw new PreviewVideoUploadError("Choose at least one MP4 or MOV video.");
    if (input.files.length > PREVIEW_LOT_VIDEO_MAX_FILES) {
      throw new PreviewVideoUploadError(`Add up to ${PREVIEW_LOT_VIDEO_MAX_FILES} videos at a time.`);
    }

    const lot = { ...lots[lotIndex] };
    const lotVideos = urlList(lot.video_urls);
    const rootVideos = urlList(input.rootVideoUrls);
    const known = new Set([...rootVideos, ...lotVideos]);
    const lotIdentity = stableLotId(lot) || `lot-number:${normalizePreviewLotKey(lot.lot_number)}`;

    // Check every file before storing any, so a refused batch leaves nothing behind.
    const prepared: { file: Express.Multer.File; key: string; url: string; contentType: string; name: string }[] = [];
    let duplicatesSkipped = 0;
    const target = getCurrentR2StorageTarget();
    for (const file of input.files) {
      const name = String(file.originalname || "video");
      if (Number(file.size) > PREVIEW_LOT_VIDEO_MAX_BYTES) {
        throw new PreviewVideoUploadError(`"${name}" is larger than ${maxSizeLabel()}.`, 413);
      }
      const media = typeof file.path === "string" && file.path ? await detectPreviewVideoMedia(file.path) : null;
      if (!media) throw new PreviewVideoUploadError(`"${name}" is not an MP4 or MOV video.`);
      const key = buildPreviewVideoObjectKey({
        reportId: input.reportId, lotKey: lotIdentity, contentDigest: await sha256File(file.path), extension: media.extension,
      });
      const url = getR2PublicUrl(key, target);
      if (known.has(url) || prepared.some((item) => item.url === url)) {
        duplicatesSkipped += 1;
        continue;
      }
      prepared.push({ file, key, url, contentType: media.contentType, name });
    }
    if (lotVideos.length + prepared.length > PREVIEW_LOT_VIDEO_MAX_PER_LOT) {
      const remaining = Math.max(0, PREVIEW_LOT_VIDEO_MAX_PER_LOT - lotVideos.length);
      throw new PreviewVideoUploadError(
        `This lot can take ${remaining} more video(s). The maximum is ${PREVIEW_LOT_VIDEO_MAX_PER_LOT} videos per lot.`
      );
    }

    const added: PreviewLotVideoUploadResult["added"] = [];
    for (const item of prepared) {
      let stored: string;
      try {
        stored = await uploadFilePathToR2(
          item.file.path, item.contentType, target.bucketName, item.key, item.file.size,
          { preventOverwrite: true }
        );
      } catch (error: any) {
        if (error?.$metadata?.httpStatusCode !== 412) throw error;
        // A retry can find the same bytes from an earlier report save that
        // lost its write race, or from a video the owner previously removed.
        const receipt = await headR2Object(target.bucketName, item.key, { timeoutMs: 10_000 });
        if (receipt.size !== item.file.size || receipt.contentType !== item.contentType) throw error;
        stored = item.url;
      }
      lotVideos.push(stored);
      rootVideos.push(stored);
      added.push({ url: stored, name: item.name });
    }

    lot.video_urls = lotVideos;
    lots[lotIndex] = lot;
    const previewCopy = Array.isArray(previewData.videoUrls)
      ? { videoUrls: [...new Set([...urlList(previewData.videoUrls), ...added.map((item) => item.url)])] }
      : {};
    return {
      previewData: { ...previewData, lots, ...previewCopy },
      videoUrls: rootVideos,
      lotIndex,
      added,
      duplicatesSkipped,
    };
  } finally {
    await cleanupMulterFiles(input.files);
  }
}
