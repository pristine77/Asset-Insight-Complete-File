import axios from "axios";
import sharp from "sharp";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  prepareSalvagePhotos, salvagePhotoBatches, SALVAGE_AI_MAX_ENCODED_BYTES,
} from "../src/service/salvageImagePreparation.js";
import { normalizeSalvageDamageMarks } from "../src/utils/salvageDamageMarks.js";

const photos = (count: number) => Array.from({ length: count }, (_, i) => `fixture-${i}`);
const mark = (photoIndex: number, count: number) => normalizeSalvageDamageMarks([{
  photoIndex, loops: Array.from({ length: count }, (_, offset) => {
    const x = offset / 4;
    return { points: [[x, 0.1], [x + 0.2, 0.1], [x + 0.2, 0.4], [x, 0.4]] };
  }),
}], photoIndex + 1)[0];

afterEach(() => { vi.restoreAllMocks(); });

describe("Salvage photo batch boundaries", () => {
  it.each([0, 1, 99, 100, 101, 200, 499, 500])("plans %i originals once each in upload order", (count) => {
    const urls = photos(count);
    const batches = salvagePhotoBatches(urls);
    expect(batches).toHaveLength(Math.ceil(count / 100));
    expect(batches.flatMap(batch => batch.urls)).toEqual(urls);
    batches.forEach((batch, i) => {
      expect(batch.startIndex).toBe(100 * i);
      expect(batch.urls).toHaveLength(Math.min(100, count - 100 * i));
    });
  });

  it("keeps each photo with its close-ups, then fills the next batch across the old boundary", () => {
    const urls = photos(200);
    urls[100] = urls[99]; // A repeated URL still has its own position and photo ID.
    const marks = [];
    marks[99] = mark(99, 2);
    const batches = salvagePhotoBatches(urls, marks);
    expect(batches.map(batch => [batch.startIndex, batch.urls.length])).toEqual([[0, 99], [99, 98], [197, 3]]);
    expect(batches.flatMap(batch => batch.urls)).toEqual(urls);
  });

  it("includes all 500 originals and 2,000 close-ups in 25 bounded calls", () => {
    const urls = photos(500);
    const batches = salvagePhotoBatches(urls, urls.map((_, i) => mark(i, 4)));
    expect(batches).toHaveLength(25);
    expect(batches.every(batch => batch.urls.length === 20)).toBe(true);
    expect(batches.flatMap(batch => batch.urls)).toEqual(urls);
  });

  it("replays the exact ten-photo pages and marked subgroups of old checkpoints", () => {
    const marks = [mark(0, 4), mark(1, 4), mark(2, 4)];
    expect(salvagePhotoBatches(photos(11), marks, 10).map(batch => [batch.startIndex, batch.urls.length]))
      .toEqual([[0, 2], [2, 6], [8, 2], [10, 1]]);
  });

  it("refuses impossible plans and oversized requests before any download", async () => {
    const get = vi.spyOn(axios, "get").mockRejectedValue(new Error("Unexpected download"));
    expect(() => salvagePhotoBatches(photos(501))).toThrow("at most 500");
    expect(() => salvagePhotoBatches(photos(1), [mark(0, 4)], 4)).toThrow("close-ups");
    for (const limit of [0, 1.5, 101]) expect(() => salvagePhotoBatches(photos(1), [], limit)).toThrow("batch size");
    await expect(prepareSalvagePhotos(photos(100), { damageCloseUps: true, damageMarks: [mark(0, 1)] }))
      .rejects.toThrow("Too many images");
    expect(get).not.toHaveBeenCalled();
  });
});

describe("Salvage analysis image copies", () => {
  it("fits 100 inputs under a tighter wire budget and preserves the source buffers", async () => {
    const noisy = await sharp({ create: { width: 320, height: 240, channels: 3,
      noise: { type: "gaussian", mean: 128, sigma: 80 } } }).jpeg({ quality: 95 }).toBuffer();
    const original = Buffer.from(noisy);
    vi.spyOn(axios, "get").mockResolvedValue({ data: noisy });
    const maxEncodedBytes = 2 * 1024 * 1024;
    expect(SALVAGE_AI_MAX_ENCODED_BYTES).toBe(72 * 1024 * 1024);
    const prepared = await prepareSalvagePhotos(photos(99), {
      damageCloseUps: true, damageMarks: [mark(0, 1)], maxEncodedBytes,
    });
    const inputs = prepared.flatMap(photo => [photo.buffer, ...(photo.damageCrops || [])]);
    expect(inputs).toHaveLength(100);
    expect(inputs.reduce((sum, buffer) => sum + buffer.toString("base64").length, 256 * 1024)).toBeLessThanOrEqual(maxEncodedBytes);
    expect(prepared.every(photo => photo.width > 0 && photo.height > 0)).toBe(true);
    expect(noisy.equals(original)).toBe(true);
  }, 30_000);

  it("keeps full detail up to 1600 px without enlarging smaller images", async () => {
    const jpeg = (width: number) => sharp({ create: { width, height: width / 2, channels: 3, background: "#3584aa" } }).jpeg().toBuffer();
    vi.spyOn(axios, "get").mockResolvedValueOnce({ data: await jpeg(2400) }).mockResolvedValueOnce({ data: await jpeg(320) });
    const prepared = await prepareSalvagePhotos(photos(2), { damageCloseUps: true, maxDimension: 2400 });
    expect(prepared.map(photo => [photo.width, photo.height])).toEqual([[1600, 800], [320, 160]]);
  });

  it("stops all other downloads on failure instead of finishing a discarded batch", async () => {
    const aborted = vi.fn();
    const get = vi.spyOn(axios, "get").mockRejectedValueOnce(new Error("private source URL")).mockImplementation(
      (_, config) => new Promise((_, reject) => {
        (config!.signal as AbortSignal).addEventListener("abort", () => { aborted(); reject(new Error("cancelled")); });
      }),
    );
    await expect(prepareSalvagePhotos(photos(100), { damageCloseUps: true })).rejects.toThrow("Original photos are retained");
    expect(get).toHaveBeenCalledTimes(4);
    expect(aborted).toHaveBeenCalledTimes(3);
  });
});
