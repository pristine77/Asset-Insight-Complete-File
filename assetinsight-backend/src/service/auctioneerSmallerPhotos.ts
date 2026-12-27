/*
   ── A LARGE PHOTO AUCTIONEER CANNOT READ IS SENT SMALLER (owner 2026-12-26) ──

   Braeden (826145) and Chris (826323) could not send: "Auctioneer 2.0 rejected
   the request with status 400: Maximum call stack size exceeded." Auctioneer
   tests a photo's whole Base64 text with one pattern (normalizeBase64 in its
   server/imageBytes.ts). Once its server has been running for a while, any
   photo over about 3 MB is too long for that test. After a restart the same
   photo goes through, so the error comes and goes.

   Photos are still sent at full size. Only when Auctioneer answers with this
   error is the batch sent once more with its large photos under 2 MB, and so
   is the rest of that send. Auctioneer reads a whole batch before it stores
   any of it, so nothing arrives twice. Asset Insight keeps the originals.
*/
import sharp from "sharp";
import { Auctioneer2ClientError, type Auctioneer2Photo } from "./auctioneer2Client.js";

export const SMALLER_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

const ATTEMPTS = [
  { side: 4000, quality: 82 },
  { side: 3200, quality: 78 },
  { side: 2560, quality: 72 },
  { side: 1920, quality: 68 },
];

export function isLargePhotoRefusal(error: unknown): boolean {
  return error instanceof Auctioneer2ClientError
    && error.upstreamStatus === 400
    && /^maximum call stack size exceeded\.?$/i.test(error.upstreamReason ?? "");
}

/** The photo as a JPEG under 2 MB, or the photo itself when it is already small or cannot be converted. */
async function smaller<T extends Auctioneer2Photo>(photo: T): Promise<T> {
  if (photo.buffer.byteLength <= SMALLER_PHOTO_MAX_BYTES) return photo;
  try {
    for (const { side, quality } of ATTEMPTS) {
      const buffer = await sharp(photo.buffer)
        .rotate()
        .resize({ width: side, height: side, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      if (buffer.byteLength <= SMALLER_PHOTO_MAX_BYTES) {
        return { ...photo, buffer, contentType: "image/jpeg", filename: photo.filename.replace(/\.[^.]*$/, "") + ".jpg" };
      }
    }
  } catch {
    // Auctioneer's own answer about this photo is the one worth showing.
  }
  return photo;
}

/** Sends one lot's (or one arrival request's) photo batches; make one per send. */
export function photoBatchSender<R>(upload: (photos: Auctioneer2Photo[]) => Promise<R>) {
  let sendSmaller = false;
  const shrink = async (photos: Auctioneer2Photo[]) => {
    const result: Auctioneer2Photo[] = [];
    // One at a time: a decoded 20 MB photo takes a lot of memory.
    for (const photo of photos) result.push(await smaller(photo));
    return result;
  };
  return async (photos: Auctioneer2Photo[]): Promise<R> => {
    if (sendSmaller) return upload(await shrink(photos));
    try {
      return await upload(photos);
    } catch (error) {
      if (!isLargePhotoRefusal(error)) throw error;
      const reduced = await shrink(photos);
      if (reduced.every((photo, index) => photo === photos[index])) throw error;
      const result = await upload(reduced);
      sendSmaller = true;
      console.warn("[Auctioneer2] Auctioneer could not read large photos; the rest of this send uses smaller copies");
      return result;
    }
  };
}
