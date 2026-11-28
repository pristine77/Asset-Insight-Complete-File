import { PassThrough, Readable, Writable } from "node:stream";
import { setTimeout as realDelay } from "node:timers/promises";
import PizZip from "pizzip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const transport = vi.hoisted(() => ({ get: vi.fn(), stream: vi.fn(), optimize: vi.fn(), upload: vi.fn() }));
vi.mock("axios", () => ({ default: { get: transport.get } }));
vi.mock("../src/utils/cloudinary.js", () => ({
  isCloudinaryFetchConfigured: transport.optimize,
  getCloudinaryCustomUrl: () => "https://optimizer.example.test/photo.jpg",
}));
vi.mock("../src/utils/r2Storage/r2Upload.js", async (original) => ({
  ...await original<typeof import("../src/utils/r2Storage/r2Upload.js")>(),
  getR2ObjectStream: transport.stream,
  uploadR2ArchiveStream: transport.upload,
}));
import { generateImagesZip, uploadImagesZip, writeImagesZip } from "../src/jobs/assetReportJob/imagesZip.js";

const original = Buffer.from("retained original photo bytes");
const current = "https://assetinsight.test/photos/one.jpg";

beforeEach(() => {
  vi.resetAllMocks();
  transport.optimize.mockReturnValue(false);
  transport.stream.mockImplementation(async () => ({ stream: Readable.from([original]) }));
  transport.get.mockRejectedValue(Object.assign(new Error("Public CDN unavailable"), { response: { status: 403 } }));
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("complete ZIP reads retained media independently of public CDN access", () => {
  it("streams ordered originals and validates ZIP64 before returning a durable upload", async () => {
    const clip = Buffer.from("original video bytes");
    transport.stream.mockImplementation(async (_bucket, key) => ({
      stream: Readable.from([key.endsWith(".mp4") ? clip : original]),
    }));
    let uploaded: Buffer | undefined;
    let finishUpload: (() => void) | undefined;
    const afterWrites = new Promise<void>(resolve => { finishUpload = resolve; });
    let completeRead: (() => void) | undefined;
    const finishedReading = new Promise<void>(resolve => { completeRead = resolve; });
    transport.upload.mockImplementation(async (_bucket, _key, stream: Readable) => {
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      uploaded = Buffer.concat(chunks);
      completeRead?.();
      await afterWrites;
    });
    let settled = false;
    const pending = uploadImagesZip("asset-insight-test", "previews/example.zip", [current, current], undefined, {
      rawFiles: [{ url: "https://assetinsight.test/video.mp4", filename: "clip.mp4" }],
    }).then(() => { settled = true; });
    await finishedReading;
    try {
      expect(settled).toBe(false);
      expect(uploaded!.includes(Buffer.from([0x50, 0x4b, 0x06, 0x06]))).toBe(true);
      const zip = new PizZip(uploaded!);
      expect(Object.keys(zip.files)).toEqual(["one.jpg", "one (2).jpg", "clip.mp4"]);
      expect(zip.file("one (2).jpg")!.asNodeBuffer()).toEqual(original);
      expect(zip.file("clip.mp4")!.asNodeBuffer()).toEqual(clip);
    } finally {
      finishUpload?.();
      await pending;
    }
  });

  it("stops on a truncated video after writing its first ZIP bytes", async () => {
    const body = Readable.from([Buffer.from("partial")]);
    transport.stream.mockResolvedValue({ stream: body, contentLength: 42 });
    const chunks: Buffer[] = [];
    const sink = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
    await expect(writeImagesZip(sink, [], undefined, {
      rawFiles: [{ url: current, filename: "clip.mp4" }],
    })).rejects.toThrow("Failed to include video 1 in the media ZIP");
    expect(body.destroyed).toBe(true);
    expect(Buffer.concat(chunks).includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(false);
  });

  it("streams a 500 MiB Lot Listing video while the ZIP sink consumes it", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 0x42);
    const chunkCount = 500;
    let emitted = 0;
    let consumed = 0;
    let greatestReadAhead = 0;
    const bytes = async function* () {
      for (let index = 0; index < chunkCount; index++) {
        emitted += chunk.length;
        greatestReadAhead = Math.max(greatestReadAhead, emitted - consumed);
        yield chunk;
      }
    };
    transport.stream.mockResolvedValue({
      stream: Readable.from(bytes(), { objectMode: false }), contentLength: chunkCount * chunk.length,
    });
    const sink = new Writable({ write(data: Buffer, _encoding, done) {
      consumed += data.length;
      setImmediate(done);
    } });
    await writeImagesZip(sink, [], undefined, {
      rawFiles: [{ url: "https://assetinsight.test/video.mp4", filename: "500MiB-video.mp4" }],
    });
    expect(emitted).toBe(chunkCount * chunk.length);
    expect(consumed).toBeGreaterThan(emitted);
    expect(greatestReadAhead).toBeLessThan(16 * chunk.length);
    expect(transport.stream).toHaveBeenCalledTimes(1);
  });

  it("streams a large original that exceeds the photo prefetch budget", async () => {
    const exemplar = Buffer.alloc(256 * 1024, 0x9d);
    const repetitions = 65;
    const contentLength = exemplar.length * repetitions;
    const probe = new PassThrough();
    transport.stream.mockResolvedValueOnce({ stream: probe, contentLength });
    transport.stream.mockResolvedValueOnce({
      stream: Readable.from(Array(repetitions).fill(exemplar)), contentLength,
    });
    const chunks: Buffer[] = [];
    const sink = new Writable({ write(chunk, _encoding, done) { chunks.push(chunk); done(); } });
    await writeImagesZip(sink, [current]);
    expect(probe.destroyed).toBe(true);
    expect(transport.stream).toHaveBeenCalledTimes(2);
    const exported = new PizZip(Buffer.concat(chunks)).file("one.jpg")!.asNodeBuffer();
    expect(exported).toHaveLength(contentLength);
    expect(exported.subarray(-exemplar.length)).toEqual(exemplar);
  });

  it("aborts a blocked upstream video read if R2 upload fails", async () => {
    const uploadFailure = new Error("Fixture archive upload failed");
    const source = new PassThrough();
    let resolveReading: (() => void) | undefined;
    const reading = new Promise<void>(resolve => { resolveReading = resolve; });
    transport.stream.mockImplementation(async () => {
      resolveReading?.();
      return { stream: source };
    });
    transport.upload.mockImplementation(async () => {
      await reading;
      throw uploadFailure;
    });
    await expect(uploadImagesZip("asset-insight-test", "previews/example.zip", [], undefined, {
      rawFiles: [{ url: current, filename: "clip.mp4" }],
    })).rejects.toBe(uploadFailure);
    expect(source.destroyed).toBe(true);
  });

  it("reads an owned original directly when its public CDN refuses access", async () => {
    const zip = new PizZip(await generateImagesZip([current]));
    expect(zip.file("one.jpg")!.asNodeBuffer()).toEqual(original);
    expect(transport.stream).toHaveBeenCalledWith("asset-insight-test", "photos/one.jpg", expect.objectContaining({ timeoutMs: 30000 }));
    expect(transport.get).not.toHaveBeenCalled();
  });

  it("keeps historical media in its own legacy bucket", async () => {
    await generateImagesZip(["https://images.sellsnap.test/photos/old.jpg"]);
    expect(transport.stream).toHaveBeenCalledWith("sellsnap-test", "photos/old.jpg", expect.objectContaining({ timeoutMs: 30000 }));
  });

  it("preserves encoded object keys and ignores a public cache-version query", async () => {
    await generateImagesZip(["https://assetinsight.test/photos/lot%201.jpg?v=7"]);
    expect(transport.stream).toHaveBeenCalledWith("asset-insight-test", "photos/lot 1.jpg", expect.objectContaining({ timeoutMs: 30000 }));
  });

  it.each([
    "https://assetinsight.test.evil.example/photo.jpg",
    "https://assetinsight.test@foreign.example/photo.jpg",
  ])("does not send foreign URL %s to authenticated storage", async (url) => {
    transport.get.mockResolvedValue({ data: original });
    await generateImagesZip([url]);
    expect(transport.stream).not.toHaveBeenCalled();
    expect(transport.get).toHaveBeenCalledWith(url, expect.objectContaining({ timeout: 30000 }));
  });

  it("retries a temporary storage response on the same original", async () => {
    transport.stream.mockRejectedValueOnce({ $metadata: { httpStatusCode: 503 } });
    const zip = new PizZip(await generateImagesZip([current]));
    expect(zip.file("one.jpg")!.asNodeBuffer()).toEqual(original);
    expect(transport.stream).toHaveBeenCalledTimes(2);
    expect(transport.get).not.toHaveBeenCalled();
  });

  it("discards a broken partial stream before retrying, rather than concatenating it", async () => {
    const broken = Readable.from((async function* () {
      yield Buffer.from("partial bytes which must not be included");
      throw Object.assign(new Error("Connection reset"), { code: "ECONNRESET" });
    })());
    transport.stream.mockResolvedValueOnce({ stream: broken });
    const zip = new PizZip(await generateImagesZip([current]));
    expect(zip.file("one.jpg")!.asNodeBuffer()).toEqual(original);
    expect(transport.stream).toHaveBeenCalledTimes(2);
    expect(broken.destroyed).toBe(true);
  });

  it("still fails a genuinely missing original and never substitutes a cached or different photo", async () => {
    transport.stream.mockRejectedValue({ name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
    await expect(generateImagesZip([current])).rejects.toThrow("Failed to include photo 1 of 1");
    expect(transport.stream).toHaveBeenCalledTimes(1);
    expect(transport.get).not.toHaveBeenCalled();
  });

  it("stops after two temporary failures and keeps private diagnostic URLs out of logs", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    transport.stream.mockRejectedValue(Object.assign(new Error("https://private.example/?secret=hidden"), { code: "ETIMEDOUT" }));
    await expect(generateImagesZip([current])).rejects.toThrow("Failed to include photo 1 of 1");
    expect(transport.stream).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warning.mock.calls)).not.toContain("private.example");
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("ETIMEDOUT"));
  });

  it("destroys stalled body streams at the deadline and bounds their retry", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const streams: PassThrough[] = [];
    transport.stream.mockImplementation(async () => {
      const stream = new PassThrough(); streams.push(stream); return { stream };
    });
    const pending = expect(generateImagesZip([current])).rejects.toThrow("Failed to include photo 1 of 1");
    await realDelay(5);
    await vi.advanceTimersByTimeAsync(30000);
    await realDelay(230);
    expect(streams).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(30000);
    await pending;
    expect(streams.every(stream => stream.destroyed)).toBe(true);
    expect(transport.stream).toHaveBeenCalledTimes(2);
  });

  it("retains all 1,769 ordered entries with bounded reads when photo 180 needs a retry", async () => {
    const urls = Array.from({ length: 1769 }, (_, i) => `https://assetinsight.test/photos/${i % 1707}.jpg`);
    const names = urls.map((_, i) => `photo-${String(i + 1).padStart(4, "0")}.jpg`);
    let active = 0, peak = 0, retried = false;
    transport.stream.mockImplementation(async (_bucket, key: string) => {
      peak = Math.max(peak, ++active);
      try {
        await new Promise<void>(resolve => setImmediate(resolve));
        if (key === "photos/179.jpg" && !retried) {
          retried = true; throw { $metadata: { httpStatusCode: 503 } };
        }
        return { stream: Readable.from([Buffer.from(key)]) };
      } finally { active -= 1; }
    });
    const zip = new PizZip(await generateImagesZip(urls, undefined, { filenames: names }));
    expect(Object.keys(zip.files)).toEqual(names);
    names.forEach((name, i) => expect(zip.file(name)!.asNodeBuffer()).toEqual(Buffer.from(`photos/${i % 1707}.jpg`)));
    expect(peak).toBeLessThanOrEqual(3);
    expect(transport.stream).toHaveBeenCalledTimes(1770);
    expect(active).toBe(0);
  });

  it("keeps optimizer fallback and reads the same stored original after an optimizer refusal", async () => {
    transport.optimize.mockReturnValue(true);
    const zip = new PizZip(await generateImagesZip([current]));
    expect(zip.file("one.jpg")!.asNodeBuffer()).toEqual(original);
    expect(transport.get).toHaveBeenCalledTimes(1);
    expect(transport.stream).toHaveBeenCalledTimes(1);
  });

  it("copies owned video bytes too, and refuses an empty original", async () => {
    const zip = new PizZip(await generateImagesZip([], undefined, { rawFiles: [{ url: current, filename: "clip.mp4" }] }));
    expect(zip.file("clip.mp4")!.asNodeBuffer()).toEqual(original);
    expect(transport.stream).toHaveBeenCalledWith("asset-insight-test", "photos/one.jpg", expect.objectContaining({ timeoutMs: 120000 }));
    transport.stream.mockResolvedValue({ stream: Readable.from([]) });
    await expect(generateImagesZip([], undefined, { rawFiles: [{ url: current, filename: "clip.mp4" }] })).rejects.toThrow("Failed to include video 1");
  });
});
