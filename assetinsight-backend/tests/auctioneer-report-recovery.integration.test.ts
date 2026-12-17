import mongoose, { Types } from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Asset from "../src/models/asset.model.js";
import Listing from "../src/models/lotListing.model.js";
import User from "../src/models/user.model.js";
import Work from "../src/models/auctioneerWorkItem.model.js";
import Session from "../src/models/reportUploadSession.model.js";
import { ReportActivityDeletion } from "../src/models/reportActivity.model.js";
import { waitForActivityDispatch } from "../src/service/reportActivityService.js";
import { recoverAuctioneerReport, AuctioneerRecoveryError } from "../src/service/auctioneerReportRecovery.js";
import { getAuctioneerDeliverySummary, queueAuctioneerDelivery } from "../src/service/auctioneer2IntegrationService.js";
import { beginAuctioneerContractClose } from "../src/service/auctioneerContractCloseService.js";

// Exercise the real contract lease, report/activity storage and delivery queue.
// Stop at the provider and job-publishing boundaries.
const mocks = vi.hoisted(() => ({ lot: vi.fn(), tasks: vi.fn(), publish: vi.fn() }));
vi.mock("dotenv", () => ({ config: () => ({}), default: { config: () => ({}) } }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: {} }));
vi.mock("../src/utils/sendVerificationEmail.js", () => ({}));
vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/auctioneer2Client.js")>(),
  getLot: mocks.lot, listIncomingTasks: mocks.tasks,
}));
vi.mock("../src/utils/reportJobMongoQueue.js", () => ({ createMongoReportJob: mocks.publish }));

let mongo: MongoMemoryServer;
beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected network call"); }));
});
beforeEach(() => { for (const mock of Object.values(mocks)) mock.mockReset(); });
afterAll(async () => {
  await waitForActivityDispatch();
  await mongoose.disconnect();
  await mongo?.stop();
  vi.unstubAllGlobals();
});

const sourceKey = "original-source";
const serial = "TEST-001234";
const photos = ["front", "removed", "back"].map(name => `https://assetinsight.test/${name}.jpg`);
const oid = () => new Types.ObjectId();

async function fixture(reportType: "lotListing" | "asset" = "lotListing") {
  const model = reportType === "asset" ? Asset : Listing;
  const owner = oid(), previous = oid(), actor = String(oid());
  await User.collection.insertOne({ _id: owner, role: "user", email: `${owner}@example.test` });
  const contract = { id: `contract-${owner}`, contractNo: "C-100", eventId: "auction-event", hasScheduleA: true };
  const lot = {
    id: "remote-lot", contractId: contract.id, eventId: contract.eventId, scheduleALineId: "line-1",
    serialNumber: serial, lotNumber: "1411", status: "OpToDo", conditionReportDone: false,
  };
  const task = {
    id: lot.id, contractNumber: contract.contractNo, assignedTo: String(owner), lot,
    assetInsightAssignedAt: "2026-12-01T12:00:00.000Z", submission: { id: "submission-1" },
  };
  mocks.lot.mockResolvedValue(lot);
  mocks.tasks.mockResolvedValue([task]);
  const work = await new Work({
    activity_id: `old-activity-${previous}`, activity_stream_id: `old-stream-${previous}`,
    source: "auctioneer2", cycleKey: String(owner), activeContractKey: contract.id, contract, kind: "scheduleA",
    claimedBy: owner, assignmentUserId: owner, clientSubmissionId: `original-${owner}`,
    selectedReportType: reportType, linkedReportId: previous, linkedReportModel: model.modelName,
    status: "report_created",
    snapshot: { tasks: [task], lots: [{
      sourceKey, lotId: lot.id, serialNumber: serial, lotNumber: lot.lotNumber,
      submissionId: task.submission.id, scheduleALineId: lot.scheduleALineId, severalLots: false,
    }] },
    delivery: { status: "not_ready", lots: [{
      sourceKey, sourceLotId: lot.id, sourceSubmissionId: task.submission.id, status: "pending",
    }] },
  }).save();
  await ReportActivityDeletion.create({ _id: String(previous), target: previous, model: model.modelName, state: "completed" });
  const row = {
    lot_id: "local-row", title: "Inspected vehicle", lot_number: "82", serial_number: serial,
    image_indexes: [2, 0],
  };
  const report = await new model({
    activity_id: `new-activity-${owner}`, activity_stream_id: `new-stream-${owner}`,
    user: owner, contract_no: contract.contractNo, sales_date: new Date(), location: "Regina", grouping_mode: "mixed",
    imageUrls: photos, lots: [row], status: "approved", release_status: "released", job_status: "done",
    preview_data: { contract_no: contract.contractNo, lots: [row], deleted_image_indexes: [1] },
    preview_files: {
      docx: "https://assetinsight.test/report.docx", excel: "https://assetinsight.test/report.xlsx",
      images: "https://assetinsight.test/images.zip",
    },
  }).save();
  await waitForActivityDispatch();
  const target = { actor, reportId: String(report._id), reportType };
  const check = () => recoverAuctioneerReport({ ...target, action: "check" });
  const reconnect = (revision: string) => recoverAuctioneerReport({ ...target, action: "reconnect", revision });
  const send = (revision: string) => recoverAuctioneerReport({ ...target, action: "send", revision,
    ...(reportType === "asset" ? { destination: "OpToDoBoard", opTaskDescription: "Review lot" } : { destination: "LottingBoard" }),
  });
  const reportFilter = { _id: report._id }, workFilter = { _id: work._id };
  const readReport = () => model.collection.findOne(reportFilter);
  const readWork = () => Work.collection.findOne(workFilter);
  const edit = (fields: Record<string, unknown>) => model.collection.updateOne(reportFilter, { $set: fields });
  const editWork = (fields: Record<string, unknown>) => Work.collection.updateOne(workFilter, { $set: fields });
  const summary = () => getAuctioneerDeliverySummary(String(work._id), String(owner));
  return { check, reconnect, send, readReport, readWork, edit, editWork, summary, target, work, lot, task, previous, model, owner };
}

describe("Schedule A report recovery", () => {
  it.each(["lotListing", "asset"] as const)("reconnects %s without sending, then queues the confirmed report exactly once", async type => {
    const f = await fixture(type);
    const before = await f.readReport();
    const available = await f.check();
    expect(available).toMatchObject({ state: "available", reportLot: "82", auctioneerLot: "1411", serial, photoCount: 2 });
    expect(await f.readReport()).toEqual(before);
    await expect(f.send(available.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    const connected = await f.reconnect(available.revision);
    expect(connected.state).toBe("connected");
    expect(connected.revision).not.toBe(available.revision);
    expect(await f.summary()).toMatchObject({ reportId: f.target.reportId, state: "ready", canSend: true, attempts: 0 });
    expect(await f.readWork()).toMatchObject({
      linkedReportId: before!._id, activity_stream_id: before!.activity_stream_id, claimedBy: f.owner,
      reportRecovery: { previousReportId: f.previous, actor: f.target.actor, sourceKey, lotNumber: "1411" },
    });
    expect(mocks.publish).not.toHaveBeenCalled();
    await expect(f.send(available.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await expect(f.send(connected.revision)).resolves.toMatchObject({ state: "queued" });
    expect(mocks.tasks).toHaveBeenCalledTimes(3);
    expect(mocks.tasks).toHaveBeenLastCalledWith(String(f.owner), f.work.contract.id);
    expect(mocks.lot).toHaveBeenLastCalledWith(f.lot.id);
    expect(await f.summary()).toMatchObject({ state: "queued", canSend: false, attempts: 1, completeContract: false });
    const destination = type === "asset" ? "OpToDoBoard" : "LottingBoard";
    expect(await f.readWork()).toMatchObject({
      reportRecovery: { sendRequestedBy: f.target.actor, sendRequestedAt: expect.any(Date) },
      snapshot: { lots: [{ lotNumber: "1411", sourceKey }] },
      delivery: { destination, manifest: {
        reportId: f.target.reportId, reportType: type, destination, completeContract: false,
        opTaskDescription: type === "asset" ? "Review lot" : "", photoUrlsByLot: [[photos[2], photos[0]]],
        previewData: { lots: [{ lot_number: "82", serial_number: serial, auctioneer_source_key: sourceKey }] },
      } },
    });
    const after = await f.readReport();
    expect(after).toEqual({
      ...before, updatedAt: expect.any(Date), __v: before!.__v + 1, auctioneerWorkItem: f.work._id,
      lots: [{ ...before!.lots[0], auctioneer_source_key: sourceKey }],
      preview_data: { ...before!.preview_data, lots: [{ ...before!.preview_data.lots[0], auctioneer_source_key: sourceKey }] },
    });
    await expect(f.send(connected.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect((await f.check()).state).toBe("queued");
    expect(mocks.publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "auctioneer-delivery", reportId: f.target.reportId, payload: { workItemId: String(f.work._id) },
    }));
  });

  it("resumes an interrupted reconnect only for the exact tagged report and original assignment", async () => {
    const f = await fixture();
    const { revision } = await f.check();
    const link = vi.spyOn(Work.collection, "updateOne").mockRejectedValueOnce(new Error("interrupted second write"));
    try {
      await expect(f.reconnect(revision)).rejects.toThrow("interrupted second write");
    } finally {
      link.mockRestore();
    }
    const tagged = await f.readReport();
    expect(tagged?.auctioneerWorkItem).toEqual(f.work._id);
    expect(await f.summary()).toMatchObject({ reportId: String(f.previous), state: "not_ready", canSend: false });
    await expect(f.reconnect(revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await f.edit({ "lots.0.auctioneer_source_key": "different" });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await f.edit({ "lots.0.auctioneer_source_key": sourceKey });
    const resumed = await f.check();
    await expect(f.reconnect(resumed.revision)).resolves.toMatchObject({ state: "connected" });
    expect(await f.readReport()).toEqual(tagged);
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("requires a matching completed deletion receipt, a missing old report and a later replacement", async () => {
    const f = await fixture();
    const receipt = { target: f.previous };
    await ReportActivityDeletion.updateOne(receipt, { state: "claimed" });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await ReportActivityDeletion.updateOne(receipt, { state: "completed", model: "AssetReport" });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await ReportActivityDeletion.updateOne(receipt, { model: "LotListing", createdAt: new Date(Date.now() + 60_000) });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await ReportActivityDeletion.updateOne(receipt, { createdAt: new Date(0) });
    await f.model.collection.insertOne({ _id: f.previous, user: f.owner });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect(mocks.lot).not.toHaveBeenCalled();
  });

  it("requires a processed receipt for this exact work item before recovering a reserved continuation", async () => {
    const f = await fixture();
    const sessionId = oid();
    await f.editWork({ queuedContinuation: { state: "reserved", sessionId } });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    const receipt = {
      _id: sessionId, user: f.owner, type: f.target.reportType, status: "uploading",
      reportId: String(f.previous), details: { auctioneer_work_item_id: String(f.work._id) },
    };
    await Session.collection.insertOne(receipt);
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await Session.collection.updateOne({ _id: sessionId }, { $set: { status: "processed", "details.auctioneer_work_item_id": "other" } });
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await Session.collection.updateOne({ _id: sessionId }, { $set: { details: receipt.details } });
    await expect(f.reconnect((await f.check()).revision)).resolves.toMatchObject({ state: "connected" });
    expect(await Session.collection.findOne({ _id: sessionId })).toEqual({ ...receipt, status: "processed" });
    expect(mocks.publish).not.toHaveBeenCalled();
  });

  it("refuses ambiguous assignments even if only one has a matching deletion receipt", async () => {
    const f = await fixture();
    await Work.collection.insertOne({
      ...await f.readWork(), _id: oid(), cycleKey: "other-cycle", activeContractKey: "other-key", linkedReportId: oid(),
    });
    await expect(f.check()).rejects.toThrow(/more than one/i);
    expect(mocks.tasks).not.toHaveBeenCalled();
  });

  it.each([
    { user: oid() }, { contract_no: "different" }, { release_status: "pending_release" }, { status: "pending_approval" },
    { adminArchivedAt: new Date() }, { files_regenerating: true }, { preview_files: {} }, { activity_delete_token: "pending" },
    { "lots.0.serial_number": "OTHER-001" }, { "preview_data.lots.0.serial_number": "NOT FOUND" },
    { "preview_data.lots.0.lot_number": "83" }, { "lots.0.schedule_a_parent_lot_id": "other" },
    { "preview_data.lots.1": { lot_number: "83" } }, { auctioneerWorkItem: oid() },
  ])("rejects a mismatched or ineligible released report %j", async changes => {
    const f = await fixture();
    await f.edit(changes);
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect(mocks.lot).not.toHaveBeenCalled();
  });

  it.each([
    { claimedBy: oid() }, { assignmentUserId: oid() }, { "snapshot.lots.0.severalLots": true },
    { "delivery.attempts": 1 }, { "delivery.status": "failed" }, { "delivery.lots.0.patchedAt": new Date() },
    { "delivery.lots.0.sourceLotId": "different" }, { "delivery.manifest": { reportId: "prior" } },
    { "delivery.reconciliation.required": true }, { activity_delete_token: "pending" },
  ])("does not reuse changed claims or prior delivery checkpoints %j", async changes => {
    const f = await fixture();
    await f.editWork(changes);
    await expect(f.check()).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect(mocks.lot).not.toHaveBeenCalled();
  });

  it("checks the live lot, task timestamp, assignment and open contract again at reconnect", async () => {
    const f = await fixture();
    const { revision } = await f.check();
    mocks.lot.mockResolvedValueOnce({ ...f.lot, serialNumber: "DIFFERENT" });
    await expect(f.reconnect(revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    for (const tasks of [[], [f.task, f.task], [{ ...f.task, assignedTo: String(oid()) }],
      [{ ...f.task, assetInsightAssignedAt: "2026-12-02T12:00:00.000Z" }]]) {
      mocks.tasks.mockResolvedValueOnce(tasks);
      await expect(f.reconnect(revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    }
    await beginAuctioneerContractClose(f.work.contract.id, String(f.owner));
    await expect(f.reconnect(revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect((await f.readReport())?.auctioneerWorkItem).toBeNull();
    expect((await f.readWork())?.linkedReportId).toEqual(f.previous);
  });

  it("invalidates confirmation if the reviewed data changes during either provider lookup", async () => {
    const f = await fixture("asset");
    function editDuringLookup(title: string) {
      mocks.lot.mockImplementationOnce(async () => {
        await f.edit({ "preview_data.lots.0.title": title, updatedAt: new Date() });
        return f.lot;
      });
    }
    const available = await f.check();
    editDuringLookup("Edited before reconnect");
    await expect(f.reconnect(available.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect((await f.readWork())?.linkedReportId).toEqual(f.previous);
    const connected = await f.reconnect((await f.check()).revision);
    editDuringLookup("Edited before send");
    await expect(f.send(connected.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await expect(f.send(connected.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect(mocks.publish).not.toHaveBeenCalled();
    expect(await f.summary()).toMatchObject({ state: "ready", attempts: 0 });
  });

  it("guards both My Reports and the admin queue after a live reassignment", async () => {
    const f = await fixture();
    const { revision } = await f.reconnect((await f.check()).revision);
    mocks.tasks.mockResolvedValue([{ ...f.task, assignedTo: String(oid()) }]);
    await expect(f.send(revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    await expect(queueAuctioneerDelivery(String(f.work._id), String(f.owner), { destination: "LottingBoard" }))
      .rejects.toMatchObject({ code: "auctioneer_recovery_changed" });
    expect(mocks.publish).not.toHaveBeenCalled();
    expect((await f.readWork())?.delivery.manifest).toBeUndefined();
  });

  it("serializes concurrent confirmations and queues just one delivery", async () => {
    const f = await fixture();
    const available = await f.check();
    const links = await Promise.allSettled([f.reconnect(available.revision), f.reconnect(available.revision)]);
    expect(links.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(mocks.publish).not.toHaveBeenCalled();
    const connected = await f.check();
    const sends = await Promise.allSettled([f.send(connected.revision), f.send(connected.revision)]);
    expect(sends.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(await f.summary()).toMatchObject({ state: "queued", attempts: 1 });
    expect(mocks.publish).toHaveBeenCalledTimes(1);
  });

  it("never silently retries an unsuccessful job publication on an admin refresh or repeated send", async () => {
    const f = await fixture();
    const { revision } = await f.reconnect((await f.check()).revision);
    mocks.publish.mockRejectedValueOnce(new Error("job publication failed"));
    await expect(f.send(revision)).rejects.toThrow();
    const blocked = await f.check();
    expect(blocked.state).toBe("blocked");
    await expect(f.send(blocked.revision)).rejects.toBeInstanceOf(AuctioneerRecoveryError);
    expect(mocks.publish).toHaveBeenCalledTimes(1);
    expect(await f.summary()).toMatchObject({ state: "failed", attempts: 1 });
  });
});
