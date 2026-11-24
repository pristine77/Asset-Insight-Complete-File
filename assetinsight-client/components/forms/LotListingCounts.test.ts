/*
 * The web Lot Listing has the phone app's counts bar (owner, 2026-11-23: "can
 * you add a video count?", then "add similar screen in web version too"):
 * Lots, Images (main and report-only) and Videos, above the form's buttons.
 * Arrival photos take no video, so that mode shows Lots and Images only.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const form = readFileSync(resolve(process.cwd(), "components/forms/LotListingForm.tsx"), "utf8");
const between = (source: string, start: string, end: string) =>
  source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start) + start.length));

describe("web Lot Listing counts bar", () => {
  it("counts every lot's videos", () => {
    expect(form).toContain("(sum, lot) => sum + (lot.videoFiles?.length || 0),");
  });

  it("shows Lots, Images and Videos above the form's buttons", () => {
    const bar = between(form, 'data-testid="lot-listing-counts"', '<FormActionBar className="static">');
    expect(bar).not.toBe("");
    const lotsAt = bar.indexOf(">Lots</span>");
    const imagesAt = bar.indexOf(">Images</span>");
    const videosAt = bar.indexOf(">Videos</span>");
    expect(lotsAt).toBeGreaterThan(-1);
    expect(imagesAt).toBeGreaterThan(lotsAt);
    expect(videosAt).toBeGreaterThan(imagesAt);
    expect(bar).toContain("{totalMainPhotos + totalExtraPhotos}</span>");
    expect(bar).toContain("{totalVideos}</span>");
    expect(form).toContain("{mixedLots.length > 0 ? (");
  });

  it("leaves Videos out for arrival photos", () => {
    const bar = between(form, 'data-testid="lot-listing-counts"', '<FormActionBar className="static">');
    const gate = bar.indexOf("{!arrivalPhotos ? (");
    expect(gate).toBeGreaterThan(bar.indexOf(">Images</span>"));
    expect(gate).toBeLessThan(bar.indexOf(">Videos</span>"));
  });
});
