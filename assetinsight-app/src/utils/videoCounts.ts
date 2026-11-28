/**
 * Video counts shown beside lot and image counts.
 *
 * Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
 * Every place in the phone app that says how many lots and images a form,
 * draft, preview or merge holds now also says how many videos, even when there
 * are none. Arrival photos never carry video (LotManager keeps a stray clip on
 * the device and never sends it), so arrival screens keep Lots and Images only.
 *
 * Videos live in four shapes, and each is counted the way the screen that
 * already counted it does:
 * - a lot still in a form holds at most one clip (`lot.videoFile`), so the
 *   count is the lots that have one (LotListingFormSheet's bottom bar);
 * - a saved preview lists each lot's video URLs (`video_urls`); camera clips
 *   and preview-added videos are each counted once (Listing Statistics);
 * - a cloud draft lists its media; a video is the 'video' slot or a video/
 *   type (OfflineReportsScreen's draft counts);
 * - a local auto-save keeps each lot's `videoFiles`.
 */

type FormLotLike = { videoFile?: { uri?: string | null } | null } | null | undefined;
type PreviewLotLike = { video_urls?: unknown } | null | undefined;
type SavedLotLike = { videoFiles?: readonly unknown[] | null } | null | undefined;

/** Lots in a form that hold a video clip (one clip per lot at most). */
export function countFormLotVideos(lots: readonly FormLotLike[] | null | undefined): number {
  if (!Array.isArray(lots)) return 0;
  return lots.filter((lot) => Boolean(lot?.videoFile?.uri)).length;
}

/** Distinct, non-empty video URLs across a saved preview's lots. */
export function countPreviewLotVideos(lots: readonly PreviewLotLike[] | null | undefined): number {
  if (!Array.isArray(lots)) return 0;
  return new Set(
    lots.flatMap((lot) =>
      Array.isArray(lot?.video_urls)
        ? (lot.video_urls as unknown[]).filter((url): url is string => typeof url === 'string' && url.trim().length > 0)
        : []
    )
  ).size;
}

/** A cloud draft media item is a video when its slot or its type says so. */
export function isDraftVideoMedia(item: unknown): boolean {
  if (!item || typeof item !== 'object') return false;
  const media = item as { slot?: unknown; mimeType?: unknown; type?: unknown };
  const slot = String(media.slot || '').toLowerCase();
  const mimeType = String(media.mimeType || media.type || '').toLowerCase();
  return slot === 'video' || mimeType.startsWith('video/');
}

/** Videos in a cloud draft's media list. */
export function countDraftMediaVideos(media: readonly unknown[] | null | undefined): number {
  if (!Array.isArray(media)) return 0;
  return media.filter(isDraftVideoMedia).length;
}

/** Videos kept by a local auto-save or offline draft (`lots[].videoFiles`). */
export function countSavedLotVideos(lots: readonly SavedLotLike[] | null | undefined): number {
  if (!Array.isArray(lots)) return 0;
  return lots.reduce((sum, lot) => sum + (Array.isArray(lot?.videoFiles) ? lot.videoFiles.length : 0), 0);
}

/** "0 videos", "1 video", "3 videos" for sentence-style counts. */
export function videoCountLabel(count: number): string {
  const value = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return `${value} ${value === 1 ? 'video' : 'videos'}`;
}
