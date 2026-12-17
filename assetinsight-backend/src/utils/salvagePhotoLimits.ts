/** A single report shares this allowance across all its units. */
export const SALVAGE_MAX_PHOTOS = 500;
/** Each original and each additional marked close-up uses one image input. */
export const SALVAGE_AI_BATCH_SIZE = 100;

export function isSalvagePhotoId(id: unknown): id is string {
  return typeof id === "string" && /^photo-\d{3}$/.test(id) &&
    Number(id.slice(6)) >= 1 && Number(id.slice(6)) <= SALVAGE_MAX_PHOTOS;
}
