/**
 * Videos added to a lot from a saved Lot Listing preview (2026-11-27) are
 * listed exactly where camera clips are, so the listing ZIP, the YouTube
 * upload and the Auctioneer link treat them the same. Storage is a stand-in;
 * files are real temporary files.
 */
import { mkdtemp, writeFile, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import express from "express";
import request from "supertest";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => {
  process.env.PREVIEW_LOT_VIDEO_MAX_BYTES = String(64 * 1024);
  return {
    uploadFilePathToR2: vi.fn(async (_path: string, _type: string, _bucket: string, key: string) =>
      `https://assetinsight.test/${key}`),
  };
});

vi.mock("../src/utils/r2Storage/r2Upload.js", () => ({
  getCurrentR2StorageTarget: () => ({ bucketName: "asset-insight", publicBaseUrl: "https://assetinsight.test", generation: "current" }),
  getR2PublicUrl: (key: string) => `https://assetinsight.test/${key}`,
  uploadFilePathToR2: storage.uploadFilePathToR2,
}));

import {
  appendVideosToPreviewLot,
  PREVIEW_LOT_VIDEO_MAX_PER_LOT,
  previewLotVideoUploadMiddleware,
  removeVideoFromPreviewLot,
} from "../src/utils/previewLotVideoUpload.js";

const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(64, 1)]);
const MOV = Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from("ftypqt  "), Buffer.alloc(64, 2)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 3)]);

let dir = "";
async function upload(name: string, bytes: Buffer, mimetype = "video/mp4"): Promise<Express.Multer.File> {
  const filePath = path.join(dir, `${Math.random().toString(36).slice(2)}-${name}`);
  await writeFile(filePath, bytes);
  return { fieldname: "videos", originalname: name, encoding: "7bit", mimetype, size: bytes.length, path: filePath } as Express.Multer.File;
}
const exists = (filePath: string) => access(filePath).then(() => true, () => false);

const reportId = "66c000000000000000000009";
const cameraClip = "https://assetinsight.test/uploads/lot-listing/videos/camera.mp4";

beforeEach(async () => {
  storage.uploadFilePathToR2.mockClear();
  dir = await mkdtemp(path.join(os.tmpdir(), "preview-video-"));
});

describe("appendVideosToPreviewLot", () => {
  it("lists an added video on the lot, in the report's list and in the preview's copy, like a camera clip", async () => {
    const mp4 = await upload("walkaround.mp4", MP4);
    const mov = await upload("engine.MOV", MOV, "");
    const result = await appendVideosToPreviewLot({
      reportId, lotKey: "0936", files: [mp4, mov], rootVideoUrls: [cameraClip],
      previewData: { videoUrls: [cameraClip], lots: [{ lot_id: "a", lot_number: "0936", video_urls: [cameraClip] }, { lot_id: "b", lot_number: "0937" }] },
    });

    expect(result.added).toHaveLength(2);
    const [mp4Url, movUrl] = result.added.map((item) => item.url);
    expect(mp4Url).toMatch(/^https:\/\/assetinsight\.test\/uploads\/lot-listing\/preview-additions\/videos\/[0-9a-f]{24}\/[0-9a-f]{64}\.mp4$/);
    expect(movUrl).toMatch(/\.mov$/);
    expect(storage.uploadFilePathToR2.mock.calls.map((call) => call[1])).toEqual(["video/mp4", "video/quicktime"]);
    expect(result.previewData.lots[0].video_urls).toEqual([cameraClip, mp4Url, movUrl]);
    expect(result.previewData.lots[1].video_urls).toBeUndefined();
    expect(result.videoUrls).toEqual([cameraClip, mp4Url, movUrl]);
    expect(result.previewData.videoUrls).toEqual([cameraClip, mp4Url, movUrl]);
    // Temporary upload files never outlive the request.
    expect(await exists(mp4.path)).toBe(false);
    expect(await exists(mov.path)).toBe(false);
  });

  it("does not invent a preview copy of the list when the preview has none", async () => {
    const result = await appendVideosToPreviewLot({
      reportId, lotKey: "1", files: [await upload("clip.mp4", MP4)], rootVideoUrls: [],
      previewData: { lots: [{ lot_id: "1" }] },
    });
    expect(result.previewData).not.toHaveProperty("videoUrls");
    expect(result.videoUrls).toEqual([result.added[0].url]);
  });

  it("refuses a non-video named .mp4 before storing anything in the batch", async () => {
    const good = await upload("good.mp4", MP4);
    const fake = await upload("photo.mp4", JPEG);
    await expect(appendVideosToPreviewLot({
      reportId, lotKey: "1", files: [good, fake], rootVideoUrls: [], previewData: { lots: [{ lot_id: "1" }] },
    })).rejects.toMatchObject({ statusCode: 400, message: '"photo.mp4" is not an MP4 or MOV video.' });
    expect(storage.uploadFilePathToR2).not.toHaveBeenCalled();
    expect(await exists(good.path)).toBe(false);
    expect(await exists(fake.path)).toBe(false);
  });

  it("stores the same video once and skips one the lot already has", async () => {
    const first = await appendVideosToPreviewLot({
      reportId, lotKey: "1", files: [await upload("a.mp4", MP4), await upload("a-copy.mp4", MP4)],
      rootVideoUrls: [], previewData: { lots: [{ lot_id: "1" }] },
    });
    expect(first.added).toHaveLength(1);
    expect(first.duplicatesSkipped).toBe(1);
    const again = await appendVideosToPreviewLot({
      reportId, lotKey: "1", files: [await upload("a.mp4", MP4)],
      rootVideoUrls: first.videoUrls, previewData: first.previewData,
    });
    expect(again.added).toHaveLength(0);
    expect(again.duplicatesSkipped).toBe(1);
    expect(again.previewData.lots[0].video_urls).toEqual(first.previewData.lots[0].video_urls);
    expect(storage.uploadFilePathToR2).toHaveBeenCalledTimes(1);
  });

  it(`keeps a lot to ${PREVIEW_LOT_VIDEO_MAX_PER_LOT} videos`, async () => {
    const full = Array.from({ length: PREVIEW_LOT_VIDEO_MAX_PER_LOT }, (_, i) => `https://assetinsight.test/v${i}.mp4`);
    await expect(appendVideosToPreviewLot({
      reportId, lotKey: "1", files: [await upload("one-more.mp4", MP4)],
      rootVideoUrls: full, previewData: { lots: [{ lot_id: "1", video_urls: full }] },
    })).rejects.toMatchObject({ message: expect.stringContaining("can take 0 more video") });
    expect(storage.uploadFilePathToR2).not.toHaveBeenCalled();
  });

  it("answers an unknown lot with 404", async () => {
    await expect(appendVideosToPreviewLot({
      reportId, lotKey: "missing", files: [await upload("clip.mp4", MP4)], rootVideoUrls: [], previewData: { lots: [{ lot_id: "1" }] },
    })).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe("previewLotVideoUploadMiddleware", () => {
  const app = express();
  app.post("/videos", previewLotVideoUploadMiddleware, (req, res) => {
    res.json({ received: ((req as any).files?.videos || []).map((file: any) => file.originalname) });
  });

  it("accepts an MP4 or MOV, including a .mov the browser sent without a type", async () => {
    const response = await request(app).post("/videos")
      .attach("videos", MP4, { filename: "clip.mp4", contentType: "video/mp4" })
      .attach("videos", MOV, { filename: "clip.mov", contentType: "application/octet-stream" });
    expect(response.status).toBe(200);
    expect(response.body.received).toEqual(["clip.mp4", "clip.mov"]);
  });

  it("refuses other file types and oversized videos with a clear message", async () => {
    const wrongType = await request(app).post("/videos").attach("videos", JPEG, { filename: "photo.jpg", contentType: "image/jpeg" });
    expect(wrongType.status).toBe(400);
    expect(wrongType.body).toEqual({ code: "preview_video_invalid", message: "Only MP4 or MOV videos can be added to a lot." });

    const tooBig = await request(app).post("/videos")
      .attach("videos", Buffer.concat([MP4, Buffer.alloc(70 * 1024)]), { filename: "long.mp4", contentType: "video/mp4" });
    expect(tooBig.status).toBe(413);
    expect(tooBig.body.message).toBe("Each video must be 0 MB or smaller.");
  });
});

describe("removeVideoFromPreviewLot", () => {
  const added = "https://assetinsight.test/uploads/lot-listing/preview-additions/videos/abc/def.mp4";

  it("takes a video off the lot, the report's list and the preview's copy, leaving other videos", () => {
    const result = removeVideoFromPreviewLot({
      lotKey: "0936", url: added, rootVideoUrls: [cameraClip, added],
      previewData: { videoUrls: [cameraClip, added], lots: [
        { lot_id: "a", lot_number: "0936", video_urls: [cameraClip, added] },
        { lot_id: "b", lot_number: "0937", video_urls: [] },
      ] },
    });
    expect(result.removed).toBe(added);
    expect(result.previewData.lots[0].video_urls).toEqual([cameraClip]);
    expect(result.previewData.lots[1].video_urls).toEqual([]);
    // Left listed, the ZIP would still add it as an Unassigned-Video.
    expect(result.videoUrls).toEqual([cameraClip]);
    expect(result.previewData.videoUrls).toEqual([cameraClip]);
  });

  it("removes a camera clip too, but keeps it listed while another lot still shows it", () => {
    const result = removeVideoFromPreviewLot({
      lotKey: "1", url: cameraClip, rootVideoUrls: [cameraClip],
      previewData: { lots: [{ lot_id: "1", video_urls: [cameraClip] }, { lot_id: "2", video_urls: [cameraClip] }] },
    });
    expect(result.previewData.lots[0].video_urls).toEqual([]);
    expect(result.previewData.lots[1].video_urls).toEqual([cameraClip]);
    expect(result.videoUrls).toEqual([cameraClip]);
    expect(result.previewData).not.toHaveProperty("videoUrls");
  });

  it("answers 404 for a video the lot no longer has", () => {
    expect(() => removeVideoFromPreviewLot({
      lotKey: "1", url: added, rootVideoUrls: [added], previewData: { lots: [{ lot_id: "1", video_urls: [] }] },
    })).toThrow(expect.objectContaining({ statusCode: 404, code: "preview_video_not_found" }));
  });
});
