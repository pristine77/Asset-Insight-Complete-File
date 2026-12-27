import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Auctioneer2ClientError, type Auctioneer2Photo } from "../src/service/auctioneer2Client.js";
import { SMALLER_PHOTO_MAX_BYTES, photoBatchSender } from "../src/service/auctioneerSmallerPhotos.js";

const refusal = (reason = "Maximum call stack size exceeded", status = 400) =>
  new Auctioneer2ClientError("Auctioneer 2.0 rejected the request", {
    statusCode: status, code: "auctioneer2_upstream_error", upstreamStatus: status, upstreamReason: reason,
  });

let large: Buffer;
beforeAll(async () => {
  // Blurred noise: about as hard to compress as a detailed 12 MP phone photo.
  const noise = await sharp({
    create: { width: 1000, height: 750, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 60 } },
  }).png().toBuffer();
  large = await sharp(noise).resize(4000, 3000).withMetadata({ orientation: 6 }).jpeg({ quality: 96 }).toBuffer();
  expect(large.byteLength).toBeGreaterThan(3 * 1024 * 1024);
});

const photo = (buffer: Buffer, order: number, filename = `lot-001-photo-00${order + 1}.png`): Auctioneer2Photo =>
  ({ buffer, order, filename, contentType: "image/png" });

describe("sending photos Auctioneer cannot read at full size", () => {
  it("sends full-size photos untouched when Auctioneer takes them", async () => {
    const upload = vi.fn(async (_photos: Auctioneer2Photo[]) => "stored");
    const batch = [photo(large, 0)];
    expect(await photoBatchSender(upload)(batch)).toBe("stored");
    expect(upload).toHaveBeenCalledExactlyOnceWith(batch);
  });

  it("sends the refused batch once more with only its large photos smaller, then keeps the rest of the send smaller", async () => {
    const upload = vi.fn(async (_photos: Auctioneer2Photo[]) => "stored");
    upload.mockRejectedValueOnce(refusal());
    const send = photoBatchSender(upload);
    const small = photo(Buffer.from("already small"), 1);
    expect(await send([photo(large, 0), small])).toBe("stored");
    const [resent, untouched] = upload.mock.calls[1][0];
    expect(untouched).toBe(small);
    expect(resent).toMatchObject({ order: 0, contentType: "image/jpeg", filename: "lot-001-photo-001.jpg" });
    expect(resent.buffer.byteLength).toBeLessThanOrEqual(SMALLER_PHOTO_MAX_BYTES);
    const { width, height, format } = await sharp(resent.buffer).metadata();
    // Turned upright, because the note that says how to turn it is not kept.
    expect({ format, upright: height! > width! }).toEqual({ format: "jpeg", upright: true });
    expect(width).toBeGreaterThanOrEqual(1440);

    await send([photo(large, 2)]);
    expect(upload).toHaveBeenCalledTimes(3);
    expect(upload.mock.calls[2][0][0].buffer.byteLength).toBeLessThanOrEqual(SMALLER_PHOTO_MAX_BYTES);
  });

  it("does not resend when nothing can be made smaller, or for any other refusal", async () => {
    const cases: Array<[Error, Auctioneer2Photo]> = [
      [refusal(), photo(Buffer.from("small"), 0)],
      [refusal(), photo(Buffer.alloc(SMALLER_PHOTO_MAX_BYTES + 1), 0)],
      [refusal("Photo bytes are image/png but were declared as image/jpeg"), photo(large, 0)],
      [refusal("Maximum call stack size exceeded", 500), photo(large, 0)],
      [new Error("network"), photo(large, 0)],
    ];
    for (const [error, item] of cases) {
      const upload = vi.fn(async (_photos: Auctioneer2Photo[]) => { throw error; });
      await expect(photoBatchSender(upload)([item])).rejects.toBe(error);
      expect(upload).toHaveBeenCalledTimes(1);
    }
  });
});
