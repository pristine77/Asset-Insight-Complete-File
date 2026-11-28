/**
 * Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
 * Every server count that sits beside lots and images now carries a video count:
 * the owner preview queue (video_count), the Asset merge candidates (videoCount),
 * the admin Stats page (videoCount / videos / totalVideos), the admin Preview
 * Reports list (videoCount) and the released appraisal insights (videoCount).
 */
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The services under test import the email and AI clients, which need a key at
// import time. Placeholders only: nothing here sends email or calls the AI.
vi.hoisted(() => {
  process.env.RESEND_API_KEY ||= "re_video_counts_test_only";
  process.env.OPENAI_API_KEY ||= "sk-video-counts-test-only";
});

import { countLotVideos, countReportVideos } from "../src/utils/reportVideoCount.js";
import { previewQueueSummary } from "../src/utils/previewQueueSummary.js";
import { buildReleasedAppraisalFingerprint, buildReleasedRow } from "../src/service/releasedAppraisalService.js";

const clip = (name: string) => `https://assetinsight.test/videos/${name}.mp4`;

describe("report video count (pure)", () => {
  it("counts each clip once across the report list, the preview copy and the lots", () => {
    const report = {
      videoUrls: [clip("a"), clip("b"), "", "   ", null, 7],
      preview_data: { videoUrls: [clip("b"), ` ${clip("a")} `], lots: [
        { video_urls: [clip("a"), clip("c")] },
        { video_urls: null },
        {},
        null,
      ] },
    };
    expect(countReportVideos(report)).toBe(3);
    // The caller's lots decide which lots count; the report lists always count.
    expect(countReportVideos(report, [])).toBe(2);
    expect(countReportVideos(report, [{ video_urls: [clip("d")] }])).toBe(3);
  });

  it("is 0, never missing, when a report has no video fields at all", () => {
    expect(countReportVideos({})).toBe(0);
    expect(countReportVideos(null)).toBe(0);
    expect(countReportVideos({ lots: [{ title: "No clips" }], videoUrls: "not-a-list" })).toBe(0);
    expect(countLotVideos({ video_urls: [clip("a"), clip("a"), " "] })).toBe(1);
    expect(countLotVideos(undefined)).toBe(0);
  });

  it("adds video_count to the owner preview queue for the same lots as lot_count", () => {
    const lots = [{ title: "Truck", video_urls: [clip("a")] }, { title: "Trailer", video_urls: [clip("b"), clip("a")] }];
    for (const kind of ["asset", "lotListing", "realEstate"] as const) {
      const row = previewQueueSummary({ _id: `${kind}-1`, videoUrls: [clip("a"), clip("b")], preview_data: { lots, videoUrls: [clip("b")] } }, kind);
      expect(row).toMatchObject({ lot_count: 2, image_count: 0, video_count: 2 });
    }
    // An explicitly cleared preview keeps lot_count 0 and does not revive old root lots' clips.
    const cleared = previewQueueSummary({ preview_data: { lots: [] }, lots: [{ video_urls: [clip("old")] }] }, "lotListing");
    expect(cleared).toMatchObject({ lot_count: 0, video_count: 0 });
    expect(previewQueueSummary({ _id: "salvage-1" }, "salvage").video_count).toBe(0);
  });

  it("adds videoCount to released appraisal insights without changing the analysis fingerprint", () => {
    const lots = [
      { lot_id: "1", lot_number: "1", title: "Loader", fmv: 50_000, image_urls: ["https://assetinsight.test/1.jpg"], video_urls: [clip("loader"), clip("loader")] },
      { lot_id: "2", lot_number: "2", title: "Pickup", fmv: 20_000, image_urls: ["https://assetinsight.test/2.jpg"] },
    ];
    const report = { _id: new mongoose.Types.ObjectId(), contract_no: "93530", currency: "CAD", lots, videoUrls: [clip("loader"), clip("walkaround")] };
    const row = buildReleasedRow(report, []);
    expect(row.insights).toMatchObject({ lotCount: 2, imageCount: 2, videoCount: 2 });
    expect(row.insights.highestValueLots.map((lot: any) => [lot.lotNumber, lot.imageCount, lot.videoCount])).toEqual([["1", 1, 1], ["2", 1, 0]]);
    const withoutVideos = { ...report, videoUrls: [], lots: lots.map(({ video_urls, ...lot }) => lot) };
    expect(buildReleasedRow(withoutVideos, []).insights.videoCount).toBe(0);
    // Saved advisory analyses stay current: videos are not part of the fingerprint.
    const quality = { summary: {}, findings: [] };
    expect(buildReleasedAppraisalFingerprint(report, quality)).toBe(buildReleasedAppraisalFingerprint(withoutVideos, quality));
  });
});

let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let AssetReport: typeof import("../src/models/asset.model.js")["default"];
let LotListing: typeof import("../src/models/lotListing.model.js")["default"];
let RealEstateReport: typeof import("../src/models/realEstate.model.js")["default"];
let PdfReport: typeof import("../src/models/pdfReport.model.js")["default"];
let ReportUploadSession: typeof import("../src/models/reportUploadSession.model.js")["default"];
let merge: typeof import("../src/service/assetReportMergeService.js");

const headers = (user: any) => ({
  Authorization: `Bearer ${jwt.sign({ id: String(user._id), role: user.role }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`,
});

async function account(name: string, role: "user" | "admin" | "superadmin") {
  return User.create({ email: `${name}@example.test`, username: name, companyName: "Video count QA",
    password: "Fixture-Only-123!", authProvider: "email", isVerified: true, role });
}

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: app } = await import("../src/app.js"));
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: AssetReport } = await import("../src/models/asset.model.js"));
  ({ default: LotListing } = await import("../src/models/lotListing.model.js"));
  ({ default: RealEstateReport } = await import("../src/models/realEstate.model.js"));
  ({ default: PdfReport } = await import("../src/models/pdfReport.model.js"));
  ({ default: ReportUploadSession } = await import("../src/models/reportUploadSession.model.js"));
  merge = await import("../src/service/assetReportMergeService.js");
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

describe.sequential("video counts from MongoDB", () => {
  it("Stats: per report, per employee, per day and in the summary, raised to an upload session's expected videos", async () => {
    const [superadmin, owner] = await Promise.all([account("stats-superadmin", "superadmin"), account("stats-owner", "user")]);
    const now = new Date();
    const asset = new mongoose.Types.ObjectId();
    const listing = new mongoose.Types.ObjectId();
    const uploading = new mongoose.Types.ObjectId();
    const realEstate = new mongoose.Types.ObjectId();
    await AssetReport.collection.insertOne({
      _id: asset, user: owner._id, status: "preview", contract_no: "VID-1", createdAt: now, updatedAt: now,
      imageUrls: ["https://assetinsight.test/1.jpg", "https://assetinsight.test/2.jpg"],
      videoUrls: [clip("a"), clip("b"), " "],
      preview_data: { contract_no: "VID-1", videoUrls: [clip("b")], lots: [
        { title: "Loader", video_urls: [clip("a"), clip("c")] },
        { title: "Pickup" },
        { title: "Trailer", video_urls: null },
      ] },
    } as any);
    // No video fields at all: counts 0, never fails the aggregation.
    await LotListing.collection.insertOne({ _id: listing, user: owner._id, status: "preview", contract_no: "VID-2", createdAt: now, updatedAt: now,
      imageUrls: ["https://assetinsight.test/3.jpg"], lots: [{ title: "Mower" }] } as any);
    await LotListing.collection.insertOne({ _id: uploading, user: owner._id, status: "processing", job_status: "queued", contract_no: "VID-3",
      createdAt: now, updatedAt: now, imageUrls: [], lots: [] } as any);
    await ReportUploadSession.collection.insertOne({ reportId: String(uploading), expectedImageCount: 5, expectedVideoCount: 4,
      uploadStartedAt: now, status: "uploading", createdAt: now } as any);
    await RealEstateReport.collection.insertOne({ _id: realEstate, user: owner._id, status: "preview", createdAt: now, updatedAt: now,
      imageUrls: [], videoUrls: [clip("house"), clip("house")], preview_data: {} } as any);
    await PdfReport.collection.insertOne({ user: owner._id, reportType: "Salvage", approvalStatus: "pending", contract_no: "VID-5",
      createdAt: now, updatedAt: now } as any);

    const stats = await request(app).get("/api/admin/stats/performance").set(headers(superadmin));
    expect(stats.status).toBe(200);
    // 3 (asset) + 0 (listing) + 4 (session) + 1 (real estate) + 0 (salvage)
    expect(stats.body.summary).toMatchObject({ totalReports: 5, totalLots: 4, totalVideos: 8 });
    expect(stats.body.employees).toHaveLength(1);
    expect(stats.body.employees[0]).toMatchObject({ lots: 4, videos: 8 });
    expect(stats.body.daily.reduce((sum: number, day: any) => sum + day.videos, 0)).toBe(8);
    expect(stats.body.daily.every((day: any) => typeof day.videos === "number")).toBe(true);

    const detail = await request(app).get(`/api/admin/stats/performance/users/${owner._id}`).set(headers(superadmin));
    expect(detail.status).toBe(200);
    expect(detail.body.employee).toMatchObject({ lots: 4, videos: 8 });
    expect(detail.body.daily.reduce((sum: number, day: any) => sum + day.videos, 0)).toBe(8);
    const byId = new Map(detail.body.reports.map((row: any) => [row.id, row]));
    expect(byId.get(String(asset))).toMatchObject({ lotCount: 3, imageCount: 2, videoCount: 3 });
    expect(byId.get(String(listing))).toMatchObject({ lotCount: 1, videoCount: 0 });
    expect(byId.get(String(uploading))).toMatchObject({ imageCount: 5, videoCount: 4 });
    expect(byId.get(String(realEstate))).toMatchObject({ lotCount: 0, videoCount: 1 });
    expect(detail.body.reports.find((row: any) => row.reportType === "Salvage")).toMatchObject({ videoCount: 0 });
  });

  it("Preview Reports: videoCount for the same lots as lotCount, 0 when a report has none", async () => {
    const [admin, owner] = await Promise.all([account("preview-admin", "admin"), account("preview-owner", "user")]);
    const now = new Date();
    const withVideos = new mongoose.Types.ObjectId();
    const withoutVideos = new mongoose.Types.ObjectId();
    await AssetReport.collection.insertOne({ _id: withVideos, user: owner._id, status: "preview", contract_no: "PRV-1", createdAt: now, updatedAt: now,
      imageUrls: ["https://assetinsight.test/a.jpg"], videoUrls: [clip("a")],
      preview_data: { contract_no: "PRV-1", lots: [{ lot_number: "1", title: "Loader", video_urls: [clip("a"), clip("b")] }] } } as any);
    await LotListing.collection.insertOne({ _id: withoutVideos, user: owner._id, status: "preview", contract_no: "PRV-2", createdAt: now, updatedAt: now,
      imageUrls: ["https://assetinsight.test/b.jpg"], preview_data: { contract_no: "PRV-2", lots: [{ lot_number: "2", title: "Mower" }] } } as any);

    const response = await request(app).get("/api/admin/preview-reports").set(headers(admin));
    expect(response.status).toBe(200);
    const byId = new Map(response.body.items.map((item: any) => [item.id, item]));
    expect(byId.get(String(withVideos))).toMatchObject({ lotCount: 1, imageCount: 1, videoCount: 2 });
    expect(byId.get(String(withoutVideos))).toMatchObject({ lotCount: 1, imageCount: 1, videoCount: 0 });
  });

  it("Asset merge candidates: videoCount beside lotCount and imageCount", async () => {
    const owner = await account("merge-owner", "user");
    const anchor = new mongoose.Types.ObjectId();
    const other = new mongoose.Types.ObjectId();
    const base = { user: owner._id, status: "preview", contract_no: "MRG-1", contract_key: merge.normalizeAssetContractKey("MRG-1"), createdAt: new Date() };
    await AssetReport.collection.insertMany([
      { ...base, _id: anchor, videoUrls: [clip("a"), clip("unassigned")],
        preview_data: { contract_no: "MRG-1", lots: [{ lot_number: "1", image_urls: ["https://assetinsight.test/m1.jpg"], video_urls: [clip("a")] }] } },
      { ...base, _id: other, preview_data: { contract_no: "MRG-1", lots: [{ lot_number: "2", image_urls: ["https://assetinsight.test/m2.jpg"] }] } },
    ] as any);
    const result = await merge.getAssetMergeCandidates(String(owner._id), String(anchor));
    const byId = new Map(result.candidates.map((candidate: any) => [candidate.id, candidate]));
    expect(byId.get(String(anchor))).toMatchObject({ lotCount: 1, imageCount: 1, videoCount: 2 });
    expect(byId.get(String(other))).toMatchObject({ lotCount: 1, imageCount: 1, videoCount: 0 });
  });
});
