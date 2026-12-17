/**
 * Salvage photo limits, shared by upload, research, assessment and report code.
 *
 * Owner, 2026-12-16: a Salvage report takes up to 200 photos (it was 50), shared by
 * all its vehicles, and the AI reads every one of them, ten photos per paid request.
 */
export const SALVAGE_MAX_PHOTOS = 200;
export const SALVAGE_AI_BATCH_SIZE = 10;

/** Photo ids are `photo-001` … `photo-200`, numbered in upload order. */
export function isSalvagePhotoId(value: unknown): value is string {
  if (typeof value !== "string" || !/^photo-\d{3}$/.test(value)) return false;
  const position = Number(value.slice(6));
  return position >= 1 && position <= SALVAGE_MAX_PHOTOS;
}

export const SALVAGE_PHOTO_LIMIT_MESSAGE = `Salvage supports at most ${SALVAGE_MAX_PHOTOS} photos; no photos were discarded.`;
