/*
  Salvage photos are sent at about the Asset Insight camera's size (owner,
  2026-12-16): a report now takes up to 200 photos, and phone or camera photos
  of 2-8 MB each are too much for one upload. Each photo is redrawn upright at
  most 2400 px on its longest side as a JPEG, and again smaller if it is still
  over about 300 KB. The AI reads 1600 px copies and the PDF prints 1200 px or
  smaller, so neither loses detail. Damage marks are fractions of the photo, so
  they still line up. A photo the browser cannot read is sent as it is.
*/
export const SALVAGE_PHOTO_MAX_SIDE = 2400;
export const SALVAGE_PHOTO_TARGET_BYTES = 300 * 1024;
const STEPS = [
  { side: SALVAGE_PHOTO_MAX_SIDE, quality: 0.7 },
  { side: 1800, quality: 0.6 },
] as const;
/** Photos redrawn at the same time; each holds one full-size image in memory. */
const SHRINK_CONCURRENCY = 2;

const jpegName = (name: string) => `${name.replace(/\.[^./\\]*$/, "") || "photo"}.jpg`;

function encode(bitmap: ImageBitmap, side: number, quality: number): Promise<Blob | null> {
  const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) return Promise.resolve(null);
  // A JPEG has no transparency: see-through parts print white, not black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
}

/** One photo at about the camera's size; a small JPEG or an unreadable file is kept as it is. */
export async function shrinkSalvagePhoto(file: File): Promise<File> {
  if (file.type === "image/jpeg" && file.size <= SALVAGE_PHOTO_TARGET_BYTES) return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  let bitmap: ImageBitmap;
  try {
    // Upright, as the photo shows on screen and as the damage marks were drawn.
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return file;
  }
  try {
    let smallest: Blob | null = null;
    for (const step of STEPS) {
      const blob = await encode(bitmap, step.side, step.quality);
      if (!blob) break;
      smallest = blob;
      if (blob.size <= SALVAGE_PHOTO_TARGET_BYTES) break;
    }
    // Never send a copy larger than the photo itself.
    if (!smallest || smallest.size >= file.size) return file;
    return new File([smallest], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap.close();
  }
}

/** Every photo shrunk, in the order given, a couple at a time. */
export async function shrinkSalvagePhotos(files: File[], onProgress?: (done: number, total: number) => void): Promise<File[]> {
  const output: File[] = new Array(files.length);
  let next = 0;
  let done = 0;
  await Promise.all(Array.from({ length: Math.min(SHRINK_CONCURRENCY, files.length) }, async () => {
    while (next < files.length) {
      const index = next++;
      output[index] = await shrinkSalvagePhoto(files[index]);
      done += 1;
      onProgress?.(done, files.length);
    }
  }));
  return output;
}
