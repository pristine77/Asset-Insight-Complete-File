/*
 * Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
 * Every screen counts videos through these helpers, so the rules are pinned
 * here once.
 */
import { describe, expect, it } from "vitest";
import { countLotVideoUrls, countWithNoun, isVideoMediaItem } from "./mediaCounts";

describe("countLotVideoUrls", () => {
  it("counts each distinct non-empty lot video once", () => {
    const lots = [
      { video_urls: ["https://cdn.test/a.mp4", "https://cdn.test/b.mp4"] },
      { video_urls: [" https://cdn.test/a.mp4 ", "", "   "] },
      { video_urls: ["https://cdn.test/c.mp4"] },
    ];
    expect(countLotVideoUrls(lots)).toBe(3);
  });

  it("reads 0 for lots without videos, malformed entries and missing lots", () => {
    expect(countLotVideoUrls([{}, { video_urls: null }, { video_urls: "x.mp4" }, null, { video_urls: [42, null] }])).toBe(0);
    expect(countLotVideoUrls(undefined)).toBe(0);
    expect(countLotVideoUrls(null)).toBe(0);
    expect(countLotVideoUrls({ video_urls: ["x.mp4"] })).toBe(0);
  });
});

describe("isVideoMediaItem", () => {
  it("treats the video slot or a video MIME type as a video", () => {
    expect(isVideoMediaItem({ slot: "video", mimeType: "application/octet-stream" })).toBe(true);
    expect(isVideoMediaItem({ slot: "main", mimeType: "video/mp4" })).toBe(true);
    expect(isVideoMediaItem({ slot: "extra", mimeType: "VIDEO/QUICKTIME" })).toBe(true);
  });

  it("leaves photos and empty items as non-videos", () => {
    expect(isVideoMediaItem({ slot: "main", mimeType: "image/jpeg" })).toBe(false);
    expect(isVideoMediaItem({ slot: "extra" })).toBe(false);
    expect(isVideoMediaItem(undefined)).toBe(false);
    expect(isVideoMediaItem(null)).toBe(false);
  });
});

describe("countWithNoun", () => {
  it("uses the singular for exactly one and the plural otherwise, 0 included", () => {
    expect(countWithNoun(1, "video")).toBe("1 video");
    expect(countWithNoun(0, "video")).toBe("0 videos");
    expect(countWithNoun(3, "lot")).toBe("3 lots");
    expect(countWithNoun(2, "child", "children")).toBe("2 children");
  });
});
