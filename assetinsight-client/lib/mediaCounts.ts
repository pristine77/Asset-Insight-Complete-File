/*
 * Video counts shown beside lot and image counts.
 *
 * Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
 * Each place that shows how many lots and images a report holds now shows its
 * videos too, counted the same way everywhere so two screens never disagree
 * about the same report.
 */

/**
 * Videos on saved or preview lots: the distinct, non-empty strings in each
 * lot's `video_urls`. A URL listed twice (on one lot or on two) is one video,
 * which is how the Lot Listing preview's statistics already count them.
 */
export function countLotVideoUrls(lots: unknown): number {
  if (!Array.isArray(lots)) return 0;
  const urls = new Set<string>();
  for (const lot of lots) {
    const videoUrls = (lot as { video_urls?: unknown } | null | undefined)?.video_urls;
    if (!Array.isArray(videoUrls)) continue;
    for (const url of videoUrls) {
      if (typeof url !== "string") continue;
      const normalized = url.trim();
      if (normalized) urls.add(normalized);
    }
  }
  return urls.size;
}

/**
 * A saved draft's media item is a video when it sits in the video slot or its
 * file is a video. The MIME check covers an item whose slot was lost, so a clip
 * is never counted as an image.
 */
export function isVideoMediaItem(
  item: { slot?: string; mimeType?: string } | null | undefined
): boolean {
  if (!item) return false;
  return item.slot === "video" || /^video\//i.test(item.mimeType || "");
}

/** "1 video", "0 videos", "3 lots": the count with its noun, singular for one. */
export function countWithNoun(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}
