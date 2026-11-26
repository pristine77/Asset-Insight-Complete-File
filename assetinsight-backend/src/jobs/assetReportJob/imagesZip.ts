import archiver from "archiver";
import axios from "axios";
import { once } from "node:events";
import { PassThrough, Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  getCloudinaryCustomUrl,
  isCloudinaryFetchConfigured,
} from "../../utils/cloudinary.js";
import { getPositiveIntEnv, mapWithConcurrency } from "../../utils/concurrency.js";
import { processImageWithLogo } from "../../utils/imageProcessing.js";
import {
  getR2ObjectStream,
  resolveR2ObjectLocationFromUrl,
  uploadR2ArchiveStream,
} from "../../utils/r2Storage/r2Upload.js";

// Options used when packaging report images into a ZIP archive.
export type GenerateImagesZipOptions = {
  optimizeSize?: boolean;
  maxSizeKB?: number;
  enhance?: boolean;
  /** Only enable for raw, unprocessed inputs; saved report photos are already prepared. */
  watermark?: boolean;
  filenames?: string[];
  rawFiles?: Array<{ url: string; filename: string }>;
};

// Prefetch the normal camera files in parallel. Larger originals are streamed
// individually instead of buffering an arbitrary number of bytes per photo.
const MAX_PREFETCH_BYTES = 16 * 1024 * 1024;
class MediaPrefetchLimit extends Error {}
class MediaZipReadFailure extends Error {}

function uniqueZipFilename(filename: string, fallbackExtension: string, used: Set<string>, nextSuffix: Map<string, number>): string {
  if (used.has(filename)) {
    const base = filename.replace(/\.[^.]+$/, "");
    const ext = (filename.match(/\.[^.]+$/) || [fallbackExtension])[0];
    const key = `${base}\0${ext}`;
    let suffix = nextSuffix.get(key) || 2;
    while (used.has(`${base} (${suffix})${ext}`)) suffix += 1;
    filename = `${base} (${suffix})${ext}`;
    nextSuffix.set(key, suffix + 1);
  }
  used.add(filename);
  return filename;
}

function normalizeZipFilename(filename: string, watermark: boolean): string {
  const fallback = "image.jpg";
  const safe = String(filename || fallback)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  const withName = safe || fallback;
  return watermark ? withName.replace(/\.[^.]+$/, "") + ".jpg" : withName;
}

function resolveZipFilenames(
  imageUrls: string[],
  renameMap: Record<string, string> | undefined,
  filenames: string[],
  watermark: boolean
): string[] {
  const used = new Set<string>();
  const nextSuffix = new Map<string, number>();

  return imageUrls.map((imageUrl, i) => {
    let desired = filenames[i] || renameMap?.[imageUrl];
    if (!desired || typeof desired !== "string") {
      const clean = imageUrl.split("?")[0];
      const urlParts = clean.split("/");
      desired = urlParts[urlParts.length - 1] || `image-${i + 1}.jpg`;
    }

    return uniqueZipFilename(normalizeZipFilename(desired, watermark), ".jpg", used, nextSuffix);
  });
}

function mediaReadFailureCode(error: any): string {
  const status = Number(error?.response?.status ?? error?.$metadata?.httpStatusCode);
  if (Number.isInteger(status) && status >= 100 && status <= 599) return `http_${status}`;
  const code = String(error?.code || error?.name || "");
  return ["ETIMEDOUT", "ECONNABORTED", "ECONNRESET", "EAI_AGAIN", "EPIPE", "TimeoutError", "AbortError"].includes(code)
    ? code : "read_failed";
}

async function downloadMediaOnce(url: string, timeoutMs: number, signal?: AbortSignal, maxBytes?: number): Promise<Buffer> {
  // Read only exact owned storage origins through the SDK. Public CDN errors
  // must not make a retained original disappear from a large media package.
  const location = resolveR2ObjectLocationFromUrl(url);
  let buffer: Buffer;
  if (location) {
    const { stream, contentLength } = await getR2ObjectStream(location.bucketName, location.key, {
      timeoutMs, ...(signal ? { signal } : {}),
    });
    const cancel = () => stream.destroy(signal?.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stream.destroy(Object.assign(new Error("Media read timed out"), { code: "ETIMEDOUT" })), timeoutMs);
    timer.unref();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      signal?.throwIfAborted();
      if (maxBytes !== undefined && contentLength !== undefined && contentLength > maxBytes) throw new MediaPrefetchLimit();
      for await (const chunk of stream) {
        size += chunk.length;
        if (maxBytes !== undefined && size > maxBytes) throw new MediaPrefetchLimit();
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      if (contentLength !== undefined && size !== contentLength) {
        throw Object.assign(new Error("Incomplete media body"), { code: "ECONNRESET" });
      }
      buffer = Buffer.concat(chunks);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      stream.destroy();
    }
  } else {
    const response = await axios.get(url, {
      responseType: "arraybuffer", timeout: timeoutMs, ...(signal ? { signal } : {}),
      ...(maxBytes !== undefined ? { maxContentLength: maxBytes } :
        timeoutMs > 30000 ? { maxContentLength: Infinity, maxBodyLength: Infinity } : {}),
    }).catch(error => {
      if (maxBytes !== undefined && error?.code === "ERR_BAD_RESPONSE" &&
          String(error?.message || "").startsWith("maxContentLength size of")) throw new MediaPrefetchLimit();
      throw error;
    });
    buffer = Buffer.from(response.data as ArrayBuffer);
  }
  if (maxBytes !== undefined && buffer.length > maxBytes) throw new MediaPrefetchLimit();
  if (buffer.length === 0) throw new Error("Empty media response");
  return buffer;
}

async function retryMedia<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted();
    try {
      return await read();
    } catch (error) {
      const code = mediaReadFailureCode(error);
      const retryable = /^http_(408|429|5\d\d)$/.test(code) || (code !== "read_failed" && !code.startsWith("http_"));
      if (attempt >= 1 || !retryable) throw error;
      await delay(200, undefined, { signal });
    }
  }
}

function downloadMedia(url: string, timeoutMs: number, signal?: AbortSignal, maxBytes?: number): Promise<Buffer> {
  return retryMedia(() => downloadMediaOnce(url, timeoutMs, signal, maxBytes), signal);
}

function resolveRawFilenames(
  rawFiles: Array<{ url: string; filename: string }>,
  imageFilenames: string[]
): string[] {
  const used = new Set(imageFilenames);
  const nextSuffix = new Map<string, number>();
  return rawFiles.map((file, index) => uniqueZipFilename(
    normalizeZipFilename(file.filename || `video-${index + 1}.mp4`, false), ".mp4", used, nextSuffix
  ));
}

function shouldLogImageProgress(index: number, total: number): boolean {
  const completed = index + 1;
  return completed <= 3 || completed === total || completed % (total > 5000 ? 250 : 25) === 0;
}

type ZipWriteOptions = GenerateImagesZipOptions & { signal?: AbortSignal };

function mediaError(kind: "photo" | "video", index: number, total: number, error: unknown) {
  const position = kind === "photo" ? `${index + 1} of ${total}` : String(index + 1);
  console.warn(`[generateImagesZip] ${kind} ${position} read failed (${mediaReadFailureCode(error)})`);
  return new MediaZipReadFailure(`Failed to include ${kind} ${position} in the media ZIP. Retry generation when the original is available.`);
}

async function openMediaStream(url: string, timeoutMs: number, signal: AbortSignal) {
  return retryMedia(async () => {
    const location = resolveR2ObjectLocationFromUrl(url);
    if (location) return getR2ObjectStream(location.bucketName, location.key, { timeoutMs, signal });
    const response = await axios.get<Readable>(url, { responseType: "stream", timeout: timeoutMs, signal })
      .catch(error => {
        error?.response?.data?.destroy?.();
        throw error;
      });
    const contentLength = !response.headers?.["content-encoding"] && response.headers?.["content-length"]
      ? Number(response.headers["content-length"])
      : undefined;
    return { stream: response.data, contentLength };
  }, signal);
}

async function* streamArchiveMedia(
  url: string, kind: "photo" | "video", index: number, total: number, signal: AbortSignal
) {
  let stream: Readable | undefined;
  const cancel = () => stream?.destroy();
  try {
    const source = await openMediaStream(url, kind === "photo" ? 30000 : 120000, signal);
    stream = source.stream;
    signal.addEventListener("abort", cancel, { once: true });
    signal.throwIfAborted();
    let size = 0;
    for await (const chunk of stream) {
      size += chunk.length;
      yield chunk;
    }
    signal.throwIfAborted();
    if (!size || (source.contentLength !== undefined && source.contentLength !== size)) {
      throw new Error("Incomplete media body");
    }
  } catch (error) {
    signal.throwIfAborted();
    // An entry already in the ZIP cannot be replayed at the same position.
    throw mediaError(kind, index, total, error);
  } finally {
    signal.removeEventListener("abort", cancel);
    stream?.destroy();
  }
}

async function appendArchiveEntry(
  archive: archiver.Archiver, source: Buffer | Readable, name: string, store: boolean, signal: AbortSignal,
) {
  signal.throwIfAborted();
  const pending = once(archive, "entry", { signal });
  // Archiver wraps readable sources in pipe(), which does not forward errors.
  const forwardError = (error: Error) => archive.destroy(error);
  if (source instanceof Readable) source.on("error", forwardError);
  try {
    archive.append(source, { name, store });
    await pending;
  } finally {
    if (source instanceof Readable) source.destroy();
  }
}

async function writeArchive(
  output: Writable,
  imageUrls: string[],
  renameMap: Record<string, string> | undefined,
  options: ZipWriteOptions,
  streaming: boolean,
): Promise<void> {
  const {
    optimizeSize = true, maxSizeKB = 500, enhance = false, watermark = false,
    filenames = [], rawFiles = [], signal: parentSignal,
  } = options;
  const stop = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, stop.signal]) : stop.signal;
  const archive = archiver("zip", { forceZip64: streaming, zlib: { level: 9 } });
  const completion = pipeline(archive, output, { signal });
  void completion.catch(error => stop.abort(error));

  try {
    const configuredZipConcurrency = getPositiveIntEnv("REPORT_ZIP_FETCH_CONCURRENCY", 8);
    const zipFetchConcurrency = Math.min(configuredZipConcurrency, imageUrls.length >= 300 ? 3 : imageUrls.length >= 150 ? 4 : 8);
    const imageBatchSize = streaming ? zipFetchConcurrency : zipFetchConcurrency * 2;
    const resolvedFilenames = resolveZipFilenames(imageUrls, renameMap, filenames, watermark);
    const resolvedRawFilenames = resolveRawFilenames(rawFiles, resolvedFilenames);
    const useCloudinaryOptimization = optimizeSize && isCloudinaryFetchConfigured();
    const prefetchLimit = streaming && !watermark ? MAX_PREFETCH_BYTES : undefined;
    console.log(
      `[generateImagesZip] Processing ${imageUrls.length} images${useCloudinaryOptimization ? ` (Cloudinary target <${maxSizeKB}KB)` : ""} with concurrency ${zipFetchConcurrency}`
    );

    for (let start = 0; start < imageUrls.length; start += imageBatchSize) {
      signal.throwIfAborted();
      const downloads = await mapWithConcurrency(
        imageUrls.slice(start, start + imageBatchSize),
        zipFetchConcurrency,
        async (imageUrl, index): Promise<Buffer | string | Error> => {
          const i = start + index;
          try {
            let imageBuffer: Buffer;
            if (useCloudinaryOptimization) {
              try {
                const downloadUrl = getCloudinaryCustomUrl(imageUrl, {
                  width: 1600, height: 1200, quality: "auto:good", format: "jpg", enhance,
                });
                imageBuffer = await downloadMedia(downloadUrl, 30000, signal, prefetchLimit);
              } catch {
                signal.throwIfAborted();
                console.warn(`[generateImagesZip] Cloudinary fetch failed for image ${i + 1}; retrying the original object`);
                imageBuffer = await downloadMedia(imageUrl, 30000, signal, prefetchLimit);
              }
            } else {
              imageBuffer = await downloadMedia(imageUrl, 30000, signal, prefetchLimit);
            }
            if (watermark) {
              try {
                const processed = await processImageWithLogo(imageBuffer, "public/logoNobg.png", { maxBytes: maxSizeKB * 1024 });
                imageBuffer = processed.buffer;
              } catch {
                console.warn(`[generateImagesZip] Watermark processing failed for image ${i + 1}, using downloaded image`);
              }
            }
            if (shouldLogImageProgress(i, imageUrls.length)) {
              console.log(`[generateImagesZip] Image ${i + 1}/${imageUrls.length}: ${Math.round(imageBuffer.length / 1024)}KB`);
            }
            return imageBuffer;
          } catch (error) {
            if (signal.aborted) return signal.reason;
            if (error instanceof MediaPrefetchLimit) return imageUrl;
            return mediaError("photo", i, imageUrls.length, error);
          }
        }
      );
      // Settle bounded siblings before reporting failure.
      signal.throwIfAborted();
      const sources = downloads.map(download => {
        if (download instanceof Error) throw download;
        return download;
      });
      for (const [index, download] of sources.entries()) {
        const i = start + index;
        const source = typeof download === "string"
          ? Readable.from(streamArchiveMedia(download, "photo", i, imageUrls.length, signal), { objectMode: false })
          : (streaming ? Readable.from([download], { objectMode: false }) : download);
        // Prepared camera photos and video files are already compressed.
        // Waiting for each entry keeps Archiver's source queue bounded.
        await appendArchiveEntry(archive, source, resolvedFilenames[i], streaming, signal);
      }
    }

    if (streaming) {
      for (const [index, file] of rawFiles.entries()) {
        const source = Readable.from(streamArchiveMedia(file.url, "video", index, rawFiles.length, signal), { objectMode: false });
        await appendArchiveEntry(archive, source, resolvedRawFilenames[index], true, signal);
      }
    } else {
      const rawFetchConcurrency = Math.min(4, getPositiveIntEnv("REPORT_ZIP_VIDEO_FETCH_CONCURRENCY", 3));
      for (let start = 0; start < rawFiles.length; start += rawFetchConcurrency) {
        const downloads = await mapWithConcurrency(rawFiles.slice(start, start + rawFetchConcurrency), rawFetchConcurrency, async (file, index) => {
          try { return await downloadMedia(file.url, 120000, signal); }
          catch (error) { return mediaError("video", start + index, rawFiles.length, error); }
        });
        for (const [index, buffer] of downloads.entries()) {
          if (buffer instanceof Error) throw buffer;
          await appendArchiveEntry(archive, buffer, resolvedRawFilenames[start + index], true, signal);
        }
      }
    }
    await Promise.all([archive.finalize(), completion]);
  } catch (error) {
    stop.abort(error);
    archive.abort();
    await completion.catch(() => undefined);
    throw signal.reason ?? error;
  }
}

/** Write a ZIP64 report package to a backpressured sink without collecting it. */
export function writeImagesZip(
  output: Writable,
  imageUrls: string[],
  renameMap?: Record<string, string>,
  options: ZipWriteOptions = {},
): Promise<void> {
  return writeArchive(output, imageUrls, renameMap, options, true);
}

/** The URL may be published only after archive finalization and R2 completion. */
export async function uploadImagesZip(
  bucketName: string,
  key: string,
  imageUrls: string[],
  renameMap?: Record<string, string>,
  options: ZipWriteOptions = {},
): Promise<void> {
  const output = new PassThrough();
  const stop = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal;
  const writing = writeImagesZip(output, imageUrls, renameMap, { ...options, signal });
  const uploading = uploadR2ArchiveStream(bucketName, key, output).catch(error => {
    stop.abort(error);
    throw error;
  });
  // A failed write destroys the body. Wait for R2 to settle and clear its
  // multipart upload before returning the original, sanitized read failure.
  const [written, uploaded] = await Promise.allSettled([writing, uploading]);
  options.signal?.throwIfAborted();
  if (written.status === "rejected" && written.reason instanceof MediaZipReadFailure) throw written.reason;
  if (uploaded.status === "rejected") throw uploaded.reason;
  if (written.status === "rejected") throw written.reason;
}

/** Compatibility for callers which still require an in-memory report package. */
export async function generateImagesZip(
  imageUrls: string[],
  renameMap?: Record<string, string>,
  options: GenerateImagesZipOptions = {},
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const output = new Writable({ write(chunk, _encoding, callback) {
    chunks.push(chunk);
    callback();
  } });
  await writeArchive(output, imageUrls, renameMap, options, false);
  return Buffer.concat(chunks);
}
