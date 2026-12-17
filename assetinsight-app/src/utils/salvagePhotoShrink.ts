import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';

/**
 * Salvage photos are sent at about the in-app camera's size (owner, 2026-12-16):
 * gallery photos are 2-4 MB each, and a report now takes up to 200 of them, which
 * is too much for one upload. Each photo is shrunk to at most 2400 px on its
 * longest side, and again if it is still over about 300 KB. The AI reads 1600 px
 * copies and the PDF prints 1200 px or smaller, so neither loses detail.
 */
export const SALVAGE_PHOTO_MAX_SIDE = 2400;
export const SALVAGE_PHOTO_TARGET_BYTES = 300 * 1024;
const STEPS = [
  { side: SALVAGE_PHOTO_MAX_SIDE, compress: 0.7 },
  { side: 1800, compress: 0.6 },
] as const;
/** Photos shrunk at the same time; each one decodes a full-size image. */
const SHRINK_CONCURRENCY = 3;

export type SalvagePhotoSource = { uri: string; name: string; type: string; width?: number; height?: number };
export type SalvagePhoto = { uri: string; name: string; type: string };

async function fileSize(uri: string): Promise<number | null> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    return info.exists && typeof (info as { size?: unknown }).size === 'number' ? (info as { size: number }).size : null;
  } catch {
    return null;
  }
}

const jpegName = (name: string) => `${name.replace(/\.[^./\\]*$/, '') || 'photo'}.jpg`;

/** One photo at about the camera's size; the original is kept if it cannot be read. */
export async function shrinkSalvagePhoto(photo: SalvagePhotoSource): Promise<SalvagePhoto> {
  const width = Number(photo.width) || 0;
  const height = Number(photo.height) || 0;
  let shrunk: SalvagePhoto | null = null;
  for (const step of STEPS) {
    // Never enlarged; only the longer side is given, so the shape is kept.
    const actions: ImageManipulator.Action[] = Math.max(width, height) > step.side
      ? [{ resize: width >= height ? { width: step.side } : { height: step.side } }]
      : [];
    try {
      const result = await ImageManipulator.manipulateAsync(photo.uri, actions, {
        compress: step.compress,
        format: ImageManipulator.SaveFormat.JPEG,
      });
      shrunk = { uri: result.uri, name: jpegName(photo.name), type: 'image/jpeg' };
    } catch {
      break;
    }
    const size = await fileSize(shrunk.uri);
    if (size === null || size <= SALVAGE_PHOTO_TARGET_BYTES) break;
  }
  return shrunk ?? { uri: photo.uri, name: photo.name, type: photo.type };
}

/** Every photo shrunk, in the order given, a few at a time. */
export async function shrinkSalvagePhotos(
  photos: SalvagePhotoSource[],
  onProgress?: (done: number, total: number) => void
): Promise<SalvagePhoto[]> {
  const output: SalvagePhoto[] = new Array(photos.length);
  let next = 0;
  let done = 0;
  await Promise.all(
    Array.from({ length: Math.min(SHRINK_CONCURRENCY, photos.length) }, async () => {
      while (next < photos.length) {
        const index = next++;
        output[index] = await shrinkSalvagePhoto(photos[index]);
        done += 1;
        onProgress?.(done, photos.length);
      }
    })
  );
  return output;
}
