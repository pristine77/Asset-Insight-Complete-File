import { describe, expect, it } from "vitest";
import { assertMixedLotPhotoManifest, assertReportLotPhotoManifest, leaveOutEmptyLots, resolveGroupModelImageIndex, resolveGroupModelImageUrl } from "../src/utils/mixedLotPhotoManifest.js";

describe("explicit lot photo manifests", () => {
  it("matches worker defaults while preserving ungrouped Lot and non-mixed Asset behavior", () => {
    expect(() => assertReportLotPhotoManifest("asset", { mixed_lots: [{ count: 1, extraCount: 1, mode: "single_lot" }] }, 2)).not.toThrow();
    expect(() => assertReportLotPhotoManifest("asset", {}, 2)).toThrow(/mapping/);
    expect(() => assertReportLotPhotoManifest("lotListing", {}, 2)).not.toThrow();
    expect(() => assertReportLotPhotoManifest("lotListing", { mixed_lots: [{ count: 1, extra_count: 1 }] }, 2)).not.toThrow();
    for (const grouping_mode of ["per_item", "per_photo", "combined", "single_lot"]) expect(() => assertReportLotPhotoManifest("asset", { grouping_mode }, 2)).not.toThrow();
  });
  it("checks 5,000 photos without changing separate groups or their capture order", () => {
    const groups = Array.from({ length: 100 }, (_, index) => ({ count: 48, extra_count: 2, mode: "single_lot", lot_number: "222", source_key: `separate-${index}` }));
    const before = structuredClone(groups);
    expect(() => assertMixedLotPhotoManifest(groups, 5000)).not.toThrow();
    expect(groups).toEqual(before);
  });

  it.each([
    undefined, [], [{ count: 0, extra_count: 4, mode: "single_lot" }],
    [{ count: 3, mode: "single_lot" }], [{ count: 5, mode: "single_lot" }],
    [{ count: 2, mode: "single_lot" }, { count: 2, mode: "unknown" }],
    [{ count: "4photos", mode: "single_lot" }], [{ count: 3.5, extra_count: 0.5, mode: "single_lot" }],
    [{ count: 4, extra_count: -1, mode: "single_lot" }],
    [{ count: 2, extra_count: 1, mode: "single_lot" }, { count: 2, mode: "single_lot" }],
  ])("rejects malformed boundaries without clipping or regrouping: %j", (groups) => {
    expect(() => assertMixedLotPhotoManifest(groups, 4)).toThrow(/lot photo mapping/i);
  });

  it("supports integer string counts and the established extra-count alias", () => {
    expect(() => assertMixedLotPhotoManifest([{ count: "3", extraCount: "1", mode: "single_lot" }], 4)).not.toThrow();
    expect(() => assertMixedLotPhotoManifest([{ count: 4 }], 4, { allowMissingMode: true })).not.toThrow();
    expect(() => assertMixedLotPhotoManifest([{ count: 4 }], 4)).toThrow();
  });

  it("limits model URL references to this group's sampled main-photo inputs", () => {
    const urls = ["earlier-lot", "lot-2-first", "sampled-out", "lot-2-last", "report-only"];
    for (const url of [urls[0], urls[2], urls[4], "unknown", null]) {
      expect(resolveGroupModelImageUrl(url, [1, 3], urls)).toBeUndefined();
    }
    expect(resolveGroupModelImageUrl(urls[3], [1, 3], urls)).toBe(urls[3]);
  });

  it("resolves repeated URLs to their own group's original position", () => {
    const urls = ["shared-photo", "first-serial", "shared-photo", "second-serial"];
    expect(resolveGroupModelImageIndex("shared-photo", [0, 1], urls)).toBe(0);
    expect(resolveGroupModelImageIndex("shared-photo", [2, 3], urls)).toBe(2);
    expect(resolveGroupModelImageIndex("first-serial", [2, 3], urls)).toBeUndefined();
    expect(resolveGroupModelImageIndex(null, [2, 3], urls)).toBeUndefined();
  });
});

describe("leaving out empty lots", () => {
  const lot = (count: number, extra: Record<string, unknown> = {}) => ({ count, extra_count: 0, video_count: 0, mode: "single_lot", ...extra });
  const files = (...lotIndexes: unknown[]) => lotIndexes.map((lotIndex, index) => ({ name: `${index}.jpg`, lotIndex }));

  it("drops only the empty lots and moves each file's position with its lot", () => {
    const details = { mixed_lots: [lot(0), lot(1, { cover_index: 0 }), lot(0), lot(2, { mode: "per_item" })] };
    const listed = files(1, 3, 3);
    expect(leaveOutEmptyLots(details, listed)).toBe(2);
    expect(details.mixed_lots).toEqual([lot(1, { cover_index: 0 }), lot(2, { mode: "per_item" })]);
    expect(listed.map((file) => [file.name, file.lotIndex])).toEqual([["0.jpg", 0], ["1.jpg", 1], ["2.jpg", 1]]);
    expect(() => assertMixedLotPhotoManifest(details.mixed_lots, 3)).not.toThrow();
    expect(leaveOutEmptyLots(details, listed)).toBe(0);
  });

  it.each([
    ["every lot is empty", [lot(0), lot(0)], files()],
    ["the lot has report-only photos", [lot(0, { extra_count: 1 }), lot(1)], files(0, 1)],
    ["the lot has a video", [lot(0, { video_count: 1 }), lot(1)], files(0, 1)],
    ["a file names the lot", [lot(0), lot(1)], files(0, 1)],
    ["the count is unclear", [lot(-1), { ...lot(0), count: "none" }, { mode: "single_lot" }, lot(1)], files(3)],
    ["the lot may not be left out", [lot(0, { listed: true }), lot(1)], files(1)],
    ["a file has no position and the lot does not say how many videos it has", [{ count: 0, mode: "single_lot" }, lot(1)], files(1, undefined)],
  ])("changes nothing when %s", (_label, mixed_lots, listed) => {
    const details = { mixed_lots };
    const before = structuredClone({ details, listed });
    expect(leaveOutEmptyLots(details, listed, (item) => !item.listed)).toBe(0);
    expect({ details, listed }).toEqual(before);
  });

  it("still moves the positions it was given when another file has none", () => {
    const details = { mixed_lots: [lot(0), lot(2)] };
    const listed = files(1, undefined);
    expect(leaveOutEmptyLots(details, listed)).toBe(1);
    expect(listed.map((file) => file.lotIndex)).toEqual([0, undefined]);
  });

  it("uses the lot's own counts when the files carry no positions, as in a multipart upload", () => {
    const details = { mixed_lots: [lot(0), lot(1)] };
    expect(leaveOutEmptyLots(details, undefined)).toBe(1);
    expect(details.mixed_lots).toEqual([lot(1)]);
    expect(leaveOutEmptyLots({}, undefined)).toBe(0);
  });
});
