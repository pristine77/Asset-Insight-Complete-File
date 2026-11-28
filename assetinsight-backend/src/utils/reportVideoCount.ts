/**
 * How many videos a saved report has, wherever a page counts its lots and
 * images. Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add
 * Video".
 *
 * A report's videos are the distinct non-empty URLs across three lists:
 * - the report's own `videoUrls` (every uploaded clip, including one no lot
 *   claims, which the ZIP still adds as "Unassigned-Video");
 * - the preview's copy, `preview_data.videoUrls` (the files job reads it first);
 * - each lot's `video_urls` (camera clips and videos added from the preview).
 * The same clip is normally listed on its lot AND on the report, so each URL is
 * counted once. Removing a video from a lot already takes it off the report's
 * lists unless another lot still shows it (previewLotVideoUpload.ts), so the
 * union never counts a removed video.
 *
 * Callers pass the lots they already count (preview lots or saved root lots),
 * so "N lots" and "N videos" always describe the same set of lots.
 */

const cleanUrls = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
    : [];

/** Default lots: the preview's when it has an array, otherwise the saved root lots. */
function defaultLots(report: any): unknown[] {
  if (Array.isArray(report?.preview_data?.lots)) return report.preview_data.lots;
  return Array.isArray(report?.lots) ? report.lots : [];
}

/** Distinct video URLs of one report (see the file comment for the sources). */
export function countReportVideos(report: any, lots: unknown = defaultLots(report)): number {
  const urls = new Set<string>([
    ...cleanUrls(report?.videoUrls),
    ...cleanUrls(report?.preview_data?.videoUrls),
  ]);
  for (const lot of Array.isArray(lots) ? lots : []) {
    for (const url of cleanUrls((lot as any)?.video_urls)) urls.add(url);
  }
  return urls.size;
}

/** Videos on one lot (distinct non-empty `video_urls`). */
export function countLotVideos(lot: any): number {
  return new Set(cleanUrls(lot?.video_urls)).size;
}

/**
 * The same count as a MongoDB aggregation expression, for `$project` stages
 * that must not load whole reports. Missing or non-array fields count as empty
 * ($cond/$isArray, like the image-count expressions), non-string entries and
 * blank URLs are ignored, URLs are trimmed, and `$setUnion` counts each once.
 */
export function reportVideoCountExpression(lotsExpression: unknown): Record<string, unknown> {
  const arrayOrEmpty = (value: unknown) => ({ $cond: [{ $isArray: value }, value, []] });
  const trimmedStrings = (value: unknown) => ({
    $map: {
      input: arrayOrEmpty(value),
      as: "videoUrl",
      in: {
        $cond: [
          { $eq: [{ $type: "$$videoUrl" }, "string"] },
          { $trim: { input: "$$videoUrl" } },
          "",
        ],
      },
    },
  });
  const lotVideoUrls = {
    $reduce: {
      input: arrayOrEmpty(lotsExpression),
      initialValue: [],
      in: { $concatArrays: ["$$value", arrayOrEmpty("$$this.video_urls")] },
    },
  };
  return {
    $size: {
      $filter: {
        input: {
          $setUnion: [
            trimmedStrings("$videoUrls"),
            trimmedStrings("$preview_data.videoUrls"),
            trimmedStrings(lotVideoUrls),
          ],
        },
        as: "videoUrl",
        cond: { $ne: ["$$videoUrl", ""] },
      },
    },
  };
}
