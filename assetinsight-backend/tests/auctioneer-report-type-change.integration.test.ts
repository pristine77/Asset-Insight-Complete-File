import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import AssetReport from "../src/models/asset.model.js";
import LotListing from "../src/models/lotListing.model.js";
import AuctioneerWorkItem from "../src/models/auctioneerWorkItem.model.js";
import ReportJob from "../src/models/reportJob.model.js";
import ReportUploadSession from "../src/models/reportUploadSession.model.js";
import { changeAuctioneerReportType } from "../src/service/auctioneerReportTypeChangeService.js";
import { findContractLotConflicts } from "../src/service/contractLotUniquenessService.js";
import { notReplacedByTypeChange } from "../src/utils/reportTypeChange.js";

/*
   CHANGE REPORT TYPE (owner, 2026-12-09): a claimed job's report moves between
   Asset report and Lot Listing until its user presses Send, keeping its lots,
   condition report, photos and lot numbers; the old report is set aside.
*/

let mongo: MongoMemoryServer;
const userId = new mongoose.Types.ObjectId();
const approverId = new mongoose.Types.ObjectId();
const CSID = `auctioneer2-${"a".repeat(40)}`;
const PHOTOS = ["https://cdn.test/p0.jpg", "https://cdn.test/p1.jpg", "https://cdn.test/p2.jpg"];
const VIDEO = "https://cdn.test/v0.mp4";

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([AssetReport.syncIndexes(), LotListing.syncIndexes(), AuctioneerWorkItem.syncIndexes()]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

function assetLot(overrides: Record<string, unknown> = {}) {
  return {
    lot_id: "lot-1",
    lot_number: "101",
    auctioneer_source_key: "source-1",
    title: "2019 Kubota L2501",
    description: "Compact tractor with loader",
    condition: "Runs and drives",
    serial_no_or_label: "KUB-778",
    estimated_value: "$12,000",
    condition_report_specs: { Engine: "Starts and runs", Hours: "812" },
    condition_report_specs_reviewed: true,
    condition_report_selections: { condition: "Good", completeness: "Complete", legal: "Clear title" },
    image_indexes: [0, 1],
    image_urls: [PHOTOS[0], PHOTOS[1]],
    image_url: PHOTOS[1],
    video_urls: [VIDEO],
    mixed_group_index: 0,
    ...overrides,
  };
}

async function insertJob(input: {
  reportId: mongoose.Types.ObjectId;
  type?: "asset" | "lotListing";
  delivery?: Record<string, unknown>;
  extra?: Record<string, unknown>;
}) {
  const workId = new mongoose.Types.ObjectId();
  const type = input.type ?? "asset";
  await AuctioneerWorkItem.collection.insertOne({
    _id: workId,
    source: "proposalContract",
    cycleKey: `cycle-${workId}`,
    assignmentUserId: userId,
    contract: {
      id: "contract-826105",
      contractNo: "826105",
      customerName: "Prairie Farms Ltd",
      eventDate: "2026-12-30T16:00:00.000Z",
      location: "Regina, SK",
    },
    kind: "scheduleA",
    claimedBy: userId,
    claimedAt: new Date(),
    selectedReportType: type,
    clientSubmissionId: CSID,
    linkedReportModel: type === "asset" ? "AssetReport" : "LotListing",
    linkedReportId: input.reportId,
    status: "report_created",
    delivery: {
      status: "not_ready",
      attempts: 0,
      completeContract: false,
      lots: [{ sourceKey: "source-1", status: "pending" }],
      reconciliation: { required: false },
      ...input.delivery,
    },
    ...input.extra,
  } as any);
  return workId;
}

async function insertAsset(workId: mongoose.Types.ObjectId | null, overrides: Record<string, unknown> = {}, reportId = new mongoose.Types.ObjectId()) {
  const lots = (overrides.lots as any[]) ?? [assetLot(), assetLot({
    lot_id: "lot-2", lot_number: "102", auctioneer_source_key: "source-2", title: "Pallet of tools",
    image_indexes: [2], image_urls: [PHOTOS[2]], image_url: undefined, video_urls: [], serial_no_or_label: undefined,
    condition_report_specs: { Contents: "Hand tools" },
  })];
  await AssetReport.collection.insertOne({
    _id: reportId,
    user: userId,
    client_submission_id: CSID,
    auctioneerWorkItem: workId,
    grouping_mode: "mixed",
    status: "preview",
    job_status: "done",
    imageUrls: PHOTOS,
    videoUrls: [VIDEO],
    lots,
    contract_no: "826105",
    currency: "USD",
    language: "en",
    preview_data: {
      lots,
      videoUrls: [VIDEO],
      contract_no: "826105",
      location: "Yard 4, Regina",
      currency: "USD",
      appraiser: "Sam Appraiser",
      valuation_methods: ["FML", "OLV"],
      market_overview: "A strong market for compact tractors.",
      cr_disclaimers_by_lot: { "lot-1": ["Sold as is"] },
    },
    adminArchivedAt: null,
    ...overrides,
  } as any);
  return reportId;
}

/** An Asset report linked to a claimed job, as created by a submission. */
async function assetJob(overrides: { report?: Record<string, unknown>; delivery?: Record<string, unknown>; extra?: Record<string, unknown> } = {}) {
  const reportId = new mongoose.Types.ObjectId();
  const workId = await insertJob({ reportId, delivery: overrides.delivery, extra: overrides.extra });
  await insertAsset(workId, overrides.report, reportId);
  return { workId, reportId };
}

function change(workId: unknown, reportType: string, reportId: unknown) {
  return changeAuctioneerReportType({
    workItemId: String(workId),
    userId: String(userId),
    reportType,
    reportId: String(reportId),
  });
}

describe.sequential("Change report type", () => {
  it("turns an Asset report into a Lot Listing with its lots, condition report and photos, and moves the job", async () => {
    const { workId, reportId } = await assetJob();

    const result = await change(workId, "lotListing", reportId);

    expect(result).toMatchObject({ workItemId: String(workId), reportType: "lotListing", previousReportType: "asset",
      previousReportId: String(reportId), alreadyChanged: false });
    const listing: any = await LotListing.findById(result.reportId).lean();
    expect(listing).toMatchObject({
      user: userId,
      client_submission_id: CSID,
      auctioneerWorkItem: workId,
      status: "preview",
      job_status: "done",
      contract_no: "826105",
      location: "Yard 4, Regina",
      currency: "USD",
      imageUrls: PHOTOS,
      videoUrls: [VIDEO],
      valuation_methods: ["FML", "OLV"],
      report_type_change: { replaces_type: "asset", replaces_report_id: String(reportId) },
    });
    expect(new Date(listing.sales_date).toISOString()).toBe("2026-12-30T16:00:00.000Z");
    expect(listing.preview_data).toMatchObject({ sales_date: "2026-12-30T16:00:00.000Z", inspector_name: "Sam Appraiser",
      cr_disclaimers_by_lot: { "lot-1": ["Sold as is"] }, total_value: 24000 });
    const [first, second] = listing.preview_data.lots;
    expect(first).toMatchObject({
      lot_id: "lot-1",
      lot_number: "101",
      auctioneer_source_key: "source-1",
      title: "2019 Kubota L2501",
      description: "Compact tractor with loader",
      details: "Runs and drives",
      item_condition: "Runs and drives",
      serial_number: "KUB-778",
      estimated_value: "$12,000",
      condition_report_specs: { Engine: "Starts and runs", Hours: "812" },
      condition_report_specs_reviewed: true,
      condition_report_selections: { condition: "Good", completeness: "Complete", legal: "Clear title" },
      image_indexes: [0, 1],
      image_urls: [PHOTOS[0], PHOTOS[1]],
      video_urls: [VIDEO],
      cover_index: 1,
    });
    expect(second).toMatchObject({ lot_number: "102", title: "Pallet of tools", image_urls: [PHOTOS[2]] });
    expect(listing.lots).toHaveLength(2);

    const work: any = await AuctioneerWorkItem.findById(workId).lean();
    expect(work).toMatchObject({ selectedReportType: "lotListing", linkedReportModel: "LotListing",
      clientSubmissionId: CSID, status: "report_created" });
    expect(String(work.linkedReportId)).toBe(result.reportId);
    expect(work.delivery.status).toBe("not_ready");

    const old: any = await AssetReport.findById(reportId).lean();
    expect(old.adminArchivedAt).toBeInstanceOf(Date);
    expect(old.report_type_change).toMatchObject({ replaced_by_type: "lotListing", replaced_by_report_id: result.reportId,
      status_before: "preview" });
    expect(old.client_submission_id).not.toBe(CSID);
    // Out of the user's list and the contract's duplicate lot number check.
    expect(await AssetReport.countDocuments({ user: userId, ...notReplacedByTypeChange() })).toBe(0);
    expect(await LotListing.countDocuments({ user: userId, ...notReplacedByTypeChange() })).toBe(1);
    const conflicts = await findContractLotConflicts({ contractNo: "826105", lots: [{ lot_number: "101" }],
      excludeReportId: result.reportId });
    expect(conflicts).toEqual([]);
  });

  it("takes an Asset report out of the approval queue when it is changed while awaiting approval", async () => {
    const { workId, reportId } = await assetJob({ report: {
      status: "pending_approval", approval_assigned_to: approverId, approval_assigned_at: new Date(),
      generation_target_status: "pending_approval",
    } });

    const result = await change(workId, "lotListing", reportId);

    const old: any = await AssetReport.findById(reportId).lean();
    expect(old.status).toBe("preview");
    expect(old.approval_assigned_to).toBeUndefined();
    expect(old.generation_target_status).toBeUndefined();
    expect(old.report_type_change).toMatchObject({ status_before: "pending_approval", replaced_by_report_id: result.reportId });
    expect(await AssetReport.countDocuments({ status: "pending_approval" })).toBe(0);
  });

  it("takes an approved Asset report out of the release queue", async () => {
    const { workId, reportId } = await assetJob({ report: {
      status: "approved", release_status: "pending_release", release_assigned_to: approverId,
    } });

    await change(workId, "lotListing", reportId);

    const old: any = await AssetReport.findById(reportId).lean();
    expect(old.status).toBe("approved");
    expect(old.release_status).toBe("pending_release");
    expect(old.release_assigned_to).toBeUndefined();
    expect(old.report_type_change).toMatchObject({ release_status_before: "pending_release" });
  });

  it("changes back from Lot Listing to Asset report, reusing the job's identity", async () => {
    const { workId, reportId } = await assetJob();
    const toListing = await change(workId, "lotListing", reportId);

    const back = await change(workId, "asset", toListing.reportId);

    expect(back).toMatchObject({ reportType: "asset", previousReportType: "lotListing", previousReportId: toListing.reportId });
    const asset: any = await AssetReport.findById(back.reportId).lean();
    expect(asset).toMatchObject({
      client_submission_id: CSID,
      auctioneerWorkItem: workId,
      status: "preview",
      grouping_mode: "mixed",
      client_name: "Prairie Farms Ltd",
      prepared_for: "Prairie Farms Ltd",
      currency: "USD",
      report_type_change: { replaces_type: "lotListing", replaces_report_id: toListing.reportId },
    });
    expect(new Date(asset.effective_date).toISOString()).toBe("2026-12-30T16:00:00.000Z");
    expect(asset.preview_data.lots[0]).toMatchObject({ title: "2019 Kubota L2501", lot_number: "101",
      serial_number: "KUB-778", condition_report_specs: { Engine: "Starts and runs", Hours: "812" }, image_url: PHOTOS[1] });
    const work: any = await AuctioneerWorkItem.findById(workId).lean();
    expect(work).toMatchObject({ selectedReportType: "asset", linkedReportModel: "AssetReport" });
    expect(String(work.linkedReportId)).toBe(back.reportId);
    const listing: any = await LotListing.findById(toListing.reportId).lean();
    expect(listing.report_type_change).toMatchObject({ replaces_report_id: String(reportId), replaced_by_report_id: back.reportId });
    expect(await AssetReport.countDocuments({ user: userId, ...notReplacedByTypeChange() })).toBe(1);
    expect(await LotListing.countDocuments({ user: userId, ...notReplacedByTypeChange() })).toBe(0);
  });

  it("gives a Lot Listing lot without a title one when it becomes an Asset report", async () => {
    const { workId, reportId } = await assetJob();
    const toListing = await change(workId, "lotListing", reportId);
    await LotListing.updateOne({ _id: toListing.reportId }, { $unset: { "preview_data.lots.1.title": 1 } });

    const back = await change(workId, "asset", toListing.reportId);

    const asset: any = await AssetReport.findById(back.reportId).lean();
    expect(asset.preview_data.lots[1].title).toBe("Compact tractor with loader");
  });

  it.each([
    ["Send was pressed", { status: "queued", queuedAt: new Date(), attempts: 1 }],
    ["the send failed", { status: "failed", failedAt: new Date(), attempts: 1 }],
    ["it was sent", { status: "sent", completedAt: new Date(), attempts: 1 }],
    ["a lot's photos went up", { lots: [{ sourceKey: "source-1", status: "pending", photosUploadedAt: new Date() }] }],
    ["a lot was created in Auctioneer", { lots: [{ sourceKey: "source-1", status: "pending", createdLotId: "lot-9" }] }],
    ["it awaits reconciliation", { status: "needs_reconciliation", reconciliation: { required: true } }],
  ])("refuses once anything may have reached Auctioneer: %s", async (_label, delivery) => {
    const { workId, reportId } = await assetJob({ delivery });

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ statusCode: 409, code: "report_type_change_sent" });

    expect(await LotListing.countDocuments({})).toBe(0);
    const work: any = await AuctioneerWorkItem.findById(workId).lean();
    expect(work.selectedReportType).toBe("asset");
    expect(String(work.linkedReportId)).toBe(String(reportId));
    expect((await AssetReport.findById(reportId).lean() as any).adminArchivedAt).toBeNull();
  });

  it("refuses while a delivery job exists for the job", async () => {
    const { workId, reportId } = await assetJob();
    await ReportJob.collection.insertOne({ type: "auctioneer-delivery", reportId: String(reportId),
      payload: { workItemId: String(workId) }, status: "queued" } as any);

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ code: "report_type_change_sent" });
  });

  it.each([
    ["an Appraisal", { extra: { kind: "salvageAppraisal" } }, "report_type_change_appraisal"],
    ["a report still being made", { report: { job_status: "processing" } }, "report_type_change_report_busy"],
    ["a report whose files are being made", { report: { files_generating: true } }, "report_type_change_report_busy"],
    ["a report that failed", { report: { status: "error" } }, "report_type_change_report_not_ready"],
    ["a catalogue Asset report", { report: { grouping_mode: "catalogue" } }, "report_type_change_catalogue"],
    ["a merged Asset report", { report: { is_merged_report: true } }, "report_type_change_merged"],
    ["a lot without a lot number", { report: { lots: [assetLot({ lot_number: "" })] } }, "report_type_change_lot_number_missing"],
    ["a continued job", { extra: { continuationOfWorkItemId: new mongoose.Types.ObjectId() } }, "report_type_change_continuation"],
  ] as const)("refuses %s", async (_label, overrides, code) => {
    const { workId, reportId } = await assetJob(overrides as any);

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ statusCode: 409, code });
    expect(await LotListing.countDocuments({})).toBe(0);
  });

  it("refuses while photos for the job are still uploading", async () => {
    const { workId, reportId } = await assetJob();
    await ReportUploadSession.collection.insertOne({ type: "asset", status: "uploading", user: userId, jobId: "job-1",
      details: { auctioneer_work_item_id: String(workId) } } as any);

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ code: "report_type_change_upload_active" });
  });

  it("refuses the same type, a stale report, a job with no report yet, and someone else's job", async () => {
    const { workId, reportId } = await assetJob();
    await expect(change(workId, "asset", reportId)).rejects.toMatchObject({ code: "report_type_change_same_type" });
    await expect(change(workId, "lotListing", new mongoose.Types.ObjectId())).rejects.toMatchObject({ code: "report_type_change_stale" });
    await expect(change(workId, "salvage", reportId)).rejects.toMatchObject({ statusCode: 400, code: "report_type_change_invalid_type" });

    const unclaimedReport = new mongoose.Types.ObjectId();
    const claimedOnly = await insertJob({ reportId: unclaimedReport, extra: { status: "claimed", linkedReportId: null,
      cycleKey: "cycle-claimed", clientSubmissionId: `auctioneer2-${"b".repeat(40)}` } });
    await expect(change(claimedOnly, "lotListing", unclaimedReport)).rejects.toMatchObject({ code: "report_type_change_no_report" });

    await expect(changeAuctioneerReportType({ workItemId: String(workId), userId: String(approverId),
      reportType: "lotListing", reportId: String(reportId) })).rejects.toMatchObject({ statusCode: 404 });
  });

  it("finishes setting the old report aside when retried after an interrupted change", async () => {
    const { workId, reportId } = await assetJob();
    const first = await change(workId, "lotListing", reportId);
    // As if the server stopped after moving the job, before setting the old report aside.
    await AssetReport.collection.updateOne({ _id: reportId }, {
      $set: { client_submission_id: CSID, adminArchivedAt: null },
      $unset: { report_type_change: 1, adminArchivedBy: 1, updatedAt: 1 },
    });

    const retry = await change(workId, "lotListing", reportId);

    expect(retry).toMatchObject({ reportId: first.reportId, alreadyChanged: true, previousReportId: String(reportId) });
    const old: any = await AssetReport.findById(reportId).lean();
    expect(old.report_type_change).toMatchObject({ replaced_by_report_id: first.reportId });
    expect(old.adminArchivedAt).toBeInstanceOf(Date);
    expect(await LotListing.countDocuments({})).toBe(1);
  });

  it("removes its copy and changes nothing when the job moves on during the change", async () => {
    const { workId, reportId } = await assetJob();
    vi.spyOn(AuctioneerWorkItem, "updateOne").mockResolvedValueOnce({ modifiedCount: 0, matchedCount: 0 } as any);

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ code: "report_type_change_conflict" });

    expect(await LotListing.countDocuments({})).toBe(0);
    const old: any = await AssetReport.findById(reportId).lean();
    expect(old.adminArchivedAt).toBeNull();
    expect(old.client_submission_id).toBe(CSID);
  });

  it("restores the original link and keeps edits saved as the job was moved", async () => {
    const { workId, reportId } = await assetJob({ delivery: { status: "ready" } });
    const updateWorkItem = AuctioneerWorkItem.updateOne.bind(AuctioneerWorkItem);
    vi.spyOn(AuctioneerWorkItem, "updateOne").mockImplementationOnce((filter, update, options) =>
      updateWorkItem(filter, update, options).then(async (moved) => {
        await AssetReport.updateOne({ _id: reportId }, { $set: { "preview_data.lots.0.title": "Edited after copy" } });
        return moved;
      }) as any);

    await expect(change(workId, "lotListing", reportId)).rejects.toMatchObject({ code: "report_type_change_source_changed" });
    expect(await LotListing.countDocuments({})).toBe(0);
    expect(await AuctioneerWorkItem.findById(workId).lean()).toMatchObject({
      selectedReportType: "asset", linkedReportId: reportId, linkedReportModel: "AssetReport", delivery: { status: "ready" },
    });
    const original: any = await AssetReport.findById(reportId).lean();
    expect(original.adminArchivedAt).toBeNull();
    expect(original.preview_data.lots[0].title).toBe("Edited after copy");
  });

  it("replaces a copy left by an earlier attempt that never moved the job", async () => {
    const { workId, reportId } = await assetJob();
    await LotListing.collection.insertOne({ user: userId, client_submission_id: CSID, contract_no: "826105",
      report_type_change: { replaces_report_id: String(reportId) } } as any);

    const result = await change(workId, "lotListing", reportId);

    expect(await LotListing.countDocuments({})).toBe(1);
    expect((await LotListing.findById(result.reportId).lean() as any).status).toBe("preview");
  });
});

describe.sequential("A changed report goes through the normal Submit", () => {
  const originalQueue = process.env.REPORT_QUEUE_BACKEND;
  beforeAll(() => { process.env.REPORT_QUEUE_BACKEND = "mongo"; });
  afterAll(() => {
    if (originalQueue === undefined) delete process.env.REPORT_QUEUE_BACKEND;
    else process.env.REPORT_QUEUE_BACKEND = originalQueue;
  });

  function response() {
    const res: any = { statusCode: 200, body: undefined };
    res.status = (code: number) => { res.statusCode = code; return res; };
    res.json = (body: unknown) => { res.body = body; return res; };
    res.setHeader = () => res;
    return res;
  }

  beforeEach(async () => {
    await mongoose.connection.collection("users").insertOne({ _id: userId, email: "appraiser@example.test",
      username: "appraiser", role: "user", isVerified: true } as any);
  });

  it("refuses obsolete previews from both report types without queuing files", async () => {
    const { submitForApproval } = await import("../src/controller/asset.controller.js");
    const { submitLotListingForApproval } = await import("../src/controller/lotListing.controller.js");
    const { workId, reportId } = await assetJob();
    const listing = await change(workId, "lotListing", reportId);
    await change(workId, "asset", listing.reportId);

    const assetResponse = response();
    await submitForApproval({ params: { id: String(reportId) }, userId: String(userId), body: {} } as any, assetResponse);
    const lotResponse = response();
    await submitLotListingForApproval({ params: { id: listing.reportId }, userId: String(userId), body: {} } as any, lotResponse);

    expect(assetResponse.statusCode).toBe(404);
    expect(lotResponse.statusCode).toBe(404);
    expect(await ReportJob.countDocuments()).toBe(0);
  });

  it("submits a Lot Listing made from an Asset report and queues its files", async () => {
    const { submitLotListingForApproval } = await import("../src/controller/lotListing.controller.js");
    const { workId, reportId } = await assetJob();
    const changed = await change(workId, "lotListing", reportId);

    const res = response();
    await submitLotListingForApproval({ params: { id: changed.reportId }, userId: String(userId), user: { _id: userId },
      body: {}, headers: {}, get: () => undefined } as any, res);

    expect(res.statusCode, JSON.stringify(res.body)).toBeLessThan(300);
    const listing: any = await LotListing.findById(changed.reportId).lean();
    expect(listing.status).toBe("processing");
    expect(listing.generation_target_status).toBe("approved");
    expect(await ReportJob.countDocuments({ reportId: changed.reportId, type: "lot-listing-files" })).toBe(1);
  });

  it("submits an Asset report made from a Lot Listing for approval and queues its files", async () => {
    const { submitForApproval } = await import("../src/controller/asset.controller.js");
    const { workId, reportId } = await assetJob();
    const toListing = await change(workId, "lotListing", reportId);
    const back = await change(workId, "asset", toListing.reportId);

    const res = response();
    await submitForApproval({ params: { id: back.reportId }, userId: String(userId), user: { _id: userId },
      body: {}, headers: {}, get: () => undefined } as any, res);

    expect(res.statusCode, JSON.stringify(res.body)).toBeLessThan(300);
    const asset: any = await AssetReport.findById(back.reportId).lean();
    expect(asset.files_generating).toBe(true);
    expect(await ReportJob.countDocuments({ reportId: back.reportId, type: "asset-preview-files" })).toBe(1);
  });
});
