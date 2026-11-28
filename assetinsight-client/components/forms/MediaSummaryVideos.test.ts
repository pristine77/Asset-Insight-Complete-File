/*
 * The Lots & Media section summary names videos after photos (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video"), even
 * when there are none. Lot Listing's arrival-photo mode keeps photos only,
 * since arrival photos never carry video. Read from source, as the counts bar
 * test does, because rendering either whole form needs every upload service.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");
const lotListingForm = read("components/forms/LotListingForm.tsx");
const assetForm = read("components/forms/AssetForm.tsx");

const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  if (from < 0) return "";
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe("Lot Listing section summary", () => {
  const summary = between(lotListingForm, "const mediaSummary = arrivalPhotos", "const detailsComplete");

  it("reads lots, photos and videos, with videos always shown", () => {
    expect(summary).not.toBe("");
    expect(summary).toContain(
      '`${countWithNoun(mixedLots.length, "lot")} · ${countWithNoun(totalMainPhotos + totalExtraPhotos, "photo")} · ${countWithNoun(totalVideos, "video")}`'
    );
    expect(summary).not.toMatch(/totalVideos\s*\?/);
  });

  it("keeps videos out of the arrival-photo summary", () => {
    const arrivalBranch = between(summary, "? totalMainPhotos + totalExtraPhotos === 0", ': mixedLots.length === 0');
    expect(arrivalBranch).toContain('countWithNoun(totalMainPhotos + totalExtraPhotos, "photo")');
    expect(arrivalBranch).not.toContain("video");
  });

  it("is the summary the Lots & Media section shows", () => {
    expect(lotListingForm).toContain("summary={mediaSummary}");
  });
});

describe("Asset section summary", () => {
  it("always names videos after photos", () => {
    expect(assetForm).toContain(
      'summary={`${countWithNoun(mixedLots.length, "lot")} · ${countWithNoun(mediaTotals.photos, "photo")} · ${countWithNoun(mediaTotals.videos, "video")}`}'
    );
    expect(assetForm).not.toContain("${mediaTotals.videos ? ");
  });

  it("counts each lot's videos", () => {
    expect(assetForm).toContain("videos: totals.videos + (lot.videoFiles || []).length,");
  });
});
