/*
   A LOT DELETED IN AUCTIONEER (owner 2026-12-26, "Build all three"). The office
   deleted a lot whose report was already done: every send was refused with
   "Lot not found", Retry with it, and the contract stayed in Incoming for good.
*/
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Auctioneer2ClientError } from "../src/service/auctioneer2Client.js";

const upstream = vi.hoisted(() => ({
  listContracts: vi.fn(),
  listIncomingContracts: vi.fn(),
  listIncomingTasks: vi.fn(),
  listReassignedAwayTasks: vi.fn(),
  getContractLots: vi.fn(),
  getLot: vi.fn(),
  getContractScheduleAItems: vi.fn(),
  getContractCapturePermission: vi.fn(),
  patchLot: vi.fn(),
  uploadLotPhotos: vi.fn(),
  completeConditionReport: vi.fn(),
  submitLot: vi.fn(),
  uploadConditionReportPdf: vi.fn(),
}));
vi.mock("../src/service/auctioneer2ConditionReportDocument.js", () => ({ buildLotConditionReportPdf: async () => null }));
vi.mock("../src/service/auctioneer2PhotoService.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/service/auctioneer2PhotoService.js")>()),
  loadAuctioneerPhoto: async (sourceUrl: string) => ({ buffer: Buffer.from(sourceUrl), contentType: "image/jpeg", filename: "photo.jpg", sourceUrl }),
  trustedPhotoSource: () => "r2",
}));
vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/service/auctioneer2Client.js")>()),
  ...upstream,
  listSalvageAppraisals: async () => [],
}));

let mongo: MongoMemoryServer;
let User: typeof import("../src/models/user.model.js")["default"];
let LotListing: typeof import("../src/models/lotListing.model.js")["default"];
let AuctioneerWorkItem: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let AuctioneerContractClose: typeof import("../src/models/auctioneerContractClose.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");
let runDelivery: typeof import("../src/service/auctioneer2DeliveryService.js")["runAuctioneerDeliveryJob"];

const env = {
  AUCTIONEER2_API_BASE_URL: process.env.AUCTIONEER2_API_BASE_URL,
  AUCTIONEER2_API_KEY: process.env.AUCTIONEER2_API_KEY,
  AUCTIONEER2_FEATURE_ENABLED: process.env.AUCTIONEER2_FEATURE_ENABLED,
};

beforeAll(async () => {
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example.test";
  process.env.AUCTIONEER2_API_KEY = "test-key";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  User = (await import("../src/models/user.model.js")).default;
  LotListing = (await import("../src/models/lotListing.model.js")).default;
  AuctioneerWorkItem = (await import("../src/models/auctioneerWorkItem.model.js")).default;
  AuctioneerContractClose = (await import("../src/models/auctioneerContractClose.model.js")).default;
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  ({ runAuctioneerDeliveryJob: runDelivery } = await import("../src/service/auctioneer2DeliveryService.js"));
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

/** The lots Auctioneer has, by id; one not here is deleted. */
const lotsThere = new Map<string, Record<string, unknown>>();
const refusal = (status: number, reason: string) => new Auctioneer2ClientError(
  `Auctioneer 2.0 rejected the request with status ${status}: ${reason}.`,
  { statusCode: status, code: "auctioneer2_upstream_error", upstreamStatus: status, upstreamReason: reason });

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await AuctioneerWorkItem.createIndexes();
  vi.resetAllMocks();
  lotsThere.clear();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listContracts.mockResolvedValue([]);
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listIncomingTasks.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getContractLots.mockResolvedValue([]);
  upstream.getContractScheduleAItems.mockResolvedValue({ contractId: "contract-1", hasScheduleA: true, items: [] });
  const there = (lotId: string) => {
    const lot = lotsThere.get(lotId);
    if (!lot) throw refusal(404, "Lot not found");
    return lot;
  };
  upstream.getLot.mockImplementation(async (lotId: string) => there(lotId));
  upstream.patchLot.mockImplementation(async (lotId: string) => { there(lotId); return { success: true }; });
  upstream.uploadLotPhotos.mockImplementation(async (lotId: string) => { there(lotId); return { success: true, photos: [] }; });
  upstream.completeConditionReport.mockImplementation(async (lotId: string) => {
    lotsThere.set(lotId, { ...there(lotId), status: "Lotting", conditionReportDone: true, awaitingAssetInsightReinspection: false });
    return { success: true, newStatus: "Lotting" };
  });
});

type LotFields = Record<string, unknown>;
const lotFields = (id: string, changes: LotFields = {}): LotFields => ({
  id, contractId: "contract-1", eventId: "event-1", lotNumber: "92", year: 2019, make: "GMC", model: "Sierra 1500",
  serialNumber: "1GT12345678901234", scheduleALineId: "line-1", status: "OpToDo", conditionReportDone: false, ...changes,
});
/** The office pushes a lot to this user: Auctioneer has it, and lists it as theirs. */
function push(userId: string, id: string, changes: LotFields = {}) {
  const lot = lotFields(id, changes);
  lotsThere.set(id, lot);
  return { id, assignedTo: userId, contractNumber: "826154", hasScheduleA: true, saleEventPending: false,
    assetInsightAssignedAt: "2026-12-26T15:00:00.000Z", lot, submission: { id: `submission-${id}` }, services: [], photos: [] };
}
const deleteLots = (...ids: string[]) => {
  ids.forEach((id) => lotsThere.delete(id));
  upstream.listIncomingTasks.mockResolvedValue([]);
};

const list = (userId: string, force = true) => integration.listAuctioneerIncoming(force, userId);
const saved = (workItemId: string) => AuctioneerWorkItem.findById(workItemId).lean();
const summary = (workItemId: string, userId: string) => integration.getAuctioneerDeliverySummary(workItemId, userId);

async function createUser(name = "zac") {
  const user = await User.create({ email: `${name}@example.test`, username: name, password: "x".repeat(60), authProvider: "email", isVerified: true });
  return String(user._id);
}

/** A finished report for the user's assigned lot-1, ready to send. */
async function finishedReport(userId: string, reportLot: LotFields = {}, extraLots: LotFields[] = [], pushed: LotFields = {}) {
  upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-1", pushed)]);
  const [row] = await list(userId);
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");
  const source = (await saved(claim.workItemId))!.snapshot.lots[0];
  const lots = [
    { lot_id: "one", lot_number: "92", serial_number: "1GT12345678901234", auctioneer_source_key: source.sourceKey, title: "2019 GMC Sierra 1500",
      image_urls: ["https://images.sellsnap.store/one.jpg"], ...reportLot },
    ...extraLots.map((lot) => ({ ...lot, auctioneer_source_parent_key: source.sourceKey })),
  ];
  const report = await LotListing.create({ user: userId, contract_no: "826154", sales_date: new Date("2027-01-05"), location: "Emerald Park, SK",
    imageUrls: lots.flatMap((lot: any) => lot.image_urls), lots, status: "preview", job_status: "done", preview_data: { contract_no: "826154", lots },
    preview_files: { excel: "https://files.example/lots.xlsx", images: "https://files.example/images.zip" } });
  await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "report_created", linkedReportModel: "LotListing",
    linkedReportId: report._id, "delivery.status": "ready" } });
  return { workItemId: String(claim.workItemId), reportId: String(report._id), sourceKey: source.sourceKey, cycleKey: row.cycleKey };
}

const send = async (workItemId: string, userId: string) => {
  await integration.queueAuctioneerDelivery(workItemId, userId, { destination: "LottingBoard" });
  await runDelivery(workItemId);
};
const REMOVED = "This lot was removed in Auctioneer. Ask the office to push it again.";

/** Zac's report, sent after the office deleted its lot. */
async function sentToDeletedLot(...input: Parameters<typeof finishedReport> extends [string, ...infer Rest] ? Rest : never) {
  const userId = await createUser();
  const work = await finishedReport(userId, ...input);
  deleteLots("lot-1");
  await expect(send(work.workItemId, userId)).rejects.toThrow("removed in Auctioneer");
  return { userId, ...work };
}

describe.sequential("a lot deleted in Auctioneer after its report was done", () => {
  it("says so instead of offering a Retry that can never work", async () => {
    const { userId, workItemId, cycleKey } = await sentToDeletedLot();
    expect(await summary(workItemId, userId)).toMatchObject({ state: "failed", canSend: false, error: REMOVED, lotRemoved: { inIncoming: true } });
    expect(await list(userId)).toEqual([expect.objectContaining({ cycleKey, status: "report_created", claimedByMe: true, workItemId, lotRemoved: { message: REMOVED } })]);

    // A phone still showing Retry gets the same words, and nothing is sent.
    await expect(send(workItemId, userId)).rejects.toMatchObject({ statusCode: 409, code: "auctioneer_lot_removed", message: REMOVED });
    expect((await saved(workItemId))?.delivery).toMatchObject({ status: "failed", attempts: 1 });
    expect(upstream.uploadLotPhotos).not.toHaveBeenCalled();
  });

  it("recognises a send that was already stuck, when Incoming is read", async () => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    await AuctioneerWorkItem.updateOne({ _id: workItemId }, { $set: { "delivery.status": "failed", "delivery.attempts": 3,
      "delivery.lastError": "Auctioneer 2.0 rejected the request with status 404: Lot not found.",
      "delivery.manifest": { previewData: { lots: [{ lot_number: "92" }] } }, "delivery.lots.0.status": "failed" } });
    deleteLots("lot-1");
    expect(await list(userId)).toEqual([expect.objectContaining({ workItemId, lotRemoved: { message: REMOVED } })]);
    expect(await summary(workItemId, userId)).toMatchObject({ canSend: false, lotRemoved: { inIncoming: true } });
    // Known now: Auctioneer is not asked about it again.
    upstream.getLot.mockClear();
    await list(userId);
    expect(upstream.getLot).not.toHaveBeenCalled();
  });

  it("leaves Incoming only when its person says so, and keeps the report", async () => {
    const { userId, workItemId, reportId } = await sentToDeletedLot();
    const report = await LotListing.findById(reportId).lean();
    await expect(integration.removeDeletedLotFromIncoming(workItemId, await createUser("someone-else"))).rejects.toMatchObject({ statusCode: 404 });
    expect(await list(userId)).toHaveLength(1);

    const removed = await integration.removeDeletedLotFromIncoming(workItemId, userId);
    expect(removed).toMatchObject({ workItemId, reportId, canSend: false, error: REMOVED, lotRemoved: { inIncoming: false } });
    expect(await list(userId)).toEqual([]);
    expect(await LotListing.findById(reportId).lean()).toEqual(report);
    expect(await integration.listAuctioneerDeliveries(userId)).toEqual([expect.objectContaining({ reportId, lotRemoved: { inIncoming: false } })]);
    // Pressed twice: the same answer.
    await expect(integration.removeDeletedLotFromIncoming(workItemId, userId)).resolves.toEqual(removed);
  });

  it.each([
    ["one not sent yet", { "delivery.status": "ready" }],
    ["a send that failed for another reason", { "delivery.status": "failed", "delivery.lots.0.status": "failed", "delivery.lastError": "Estimated value is invalid." }],
    ["a sent one", { status: "sent", "delivery.status": "sent" }],
  ])("never takes %s out of Incoming", async (_name, changes) => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    await AuctioneerWorkItem.updateOne({ _id: workItemId }, { $set: changes });
    const before = await saved(workItemId);
    await expect(integration.removeDeletedLotFromIncoming(workItemId, userId)).rejects.toMatchObject({ statusCode: 409, code: "auctioneer_lot_not_removed" });
    expect(await saved(workItemId)).toEqual(before);
  });

  it("does not hold up closing the person's part with another report", async () => {
    const { userId, workItemId } = await sentToDeletedLot();
    const work = await saved(workItemId);
    const other = await AuctioneerWorkItem.create({ ...work, _id: undefined, cycleKey: "other", activeContractKey: "other", clientSubmissionId: "other",
      linkedReportId: new mongoose.Types.ObjectId(), delivery: { status: "ready", lots: [] } });
    expect(await summary(String(other._id), userId)).toMatchObject({ canCompleteContract: true });
  });

  it.each([
    [400, "Estimated value is invalid"],
    [404, "Submission not found"],
  ])("still offers Retry when the lot is there and Auctioneer refused something else (%s)", async (status, reason) => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    upstream.completeConditionReport.mockRejectedValueOnce(refusal(status, reason));
    await expect(send(workItemId, userId)).rejects.toThrow(reason);
    const failed = await summary(workItemId, userId);
    expect(failed).toMatchObject({ state: "failed", canSend: true });
    expect(failed).not.toHaveProperty("lotRemoved");
    await send(workItemId, userId);
    expect((await saved(workItemId))?.status).toBe("sent");
  });

  it("is not called deleted while Auctioneer cannot say", async () => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    const working = upstream.getLot.getMockImplementation()!;
    for (const answer of [refusal(404, "Cannot GET /api/external/lots/lot-1"), refusal(503, "Database unavailable")]) {
      upstream.getLot.mockRejectedValue(answer);
      await expect(send(workItemId, userId)).rejects.toThrow();
      expect((await saved(workItemId))?.delivery.lots[0].removedInAuctioneer).toBeUndefined();
    }
    upstream.getLot.mockImplementation(working);
  });
});

describe.sequential("the office pushes a deleted lot again", () => {
  const PUSHED_AGAIN = "The office pushed this lot again. Press Send to finish.";

  it("moves the finished report to the new lot, and Send delivers it there", async () => {
    const { userId, workItemId, reportId, sourceKey, cycleKey } = await sentToDeletedLot();
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2", { lotNumber: "105" })]);

    const rows = await list(userId);
    expect(rows).toEqual([expect.objectContaining({ status: "report_created", claimedByMe: true, workItemId, lotCount: 1, lotPushedAgain: true })]);
    expect(rows[0]).not.toHaveProperty("lotRemoved");
    expect(rows[0].cycleKey).not.toBe(cycleKey);
    expect(await summary(workItemId, userId)).toMatchObject({ reportId, state: "failed", canSend: true, lotPushedAgain: true, error: PUSHED_AGAIN });
    expect(await saved(workItemId)).toMatchObject({
      cycleKey: rows[0].cycleKey, snapshot: { tasks: [{ id: "lot-2" }], lots: [{ sourceKey, lotId: "lot-2", submissionId: "submission-lot-2", lotNumber: "105" }] },
      delivery: { lots: [{ sourceKey, sourceLotId: "lot-2", sourceSubmissionId: "submission-lot-2", status: "pending", pushedAgain: { previousLotId: "lot-1" } }] },
    });
    // Nothing goes by itself.
    expect(upstream.uploadLotPhotos).not.toHaveBeenCalled();

    await send(workItemId, userId);
    expect(upstream.uploadLotPhotos).toHaveBeenCalledExactlyOnceWith("lot-2", [expect.objectContaining({ contentType: "image/jpeg" })]);
    expect(upstream.completeConditionReport).toHaveBeenCalledExactlyOnceWith("lot-2", expect.objectContaining({ submissionGuid: "submission-lot-2" }));
    expect(upstream.submitLot).not.toHaveBeenCalled();
    expect(await saved(workItemId)).toMatchObject({ status: "sent", delivery: { status: "sent" } });
    expect(await summary(workItemId, userId)).not.toHaveProperty("lotPushedAgain");
    expect(await list(userId)).toEqual([]);
  });

  it("brings back one its person had removed from Incoming", async () => {
    const { userId, workItemId } = await sentToDeletedLot();
    await integration.removeDeletedLotFromIncoming(workItemId, userId);
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    expect(await list(userId)).toEqual([expect.objectContaining({ workItemId, status: "report_created", lotPushedAgain: true })]);
    await send(workItemId, userId);
    expect((await saved(workItemId))?.status).toBe("sent");
  });

  it.each([["still in Incoming", false], ["removed from Incoming", true]])("comes back as a new lot when its report was deleted (%s)", async (_name, removedFirst) => {
    const { userId, workItemId, reportId } = await sentToDeletedLot();
    await LotListing.deleteOne({ _id: reportId });
    if (removedFirst) await integration.removeDeletedLotFromIncoming(workItemId, userId);
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    const rows = await list(userId);
    expect(rows.some((row) => "lotPushedAgain" in row)).toBe(false);
    const fresh = rows.filter((row) => row.status === "available");
    expect(fresh).toHaveLength(1);
    // And it can be started from the beginning.
    const claim = await integration.claimAuctioneerIncoming(fresh[0].cycleKey, userId, "lotListing");
    expect(claim.workItemId).not.toBe(workItemId);
    expect((await saved(claim.workItemId))?.snapshot.lots[0].lotId).toBe("lot-2");
    // The old one can still be cleared.
    if (!removedFirst) await integration.removeDeletedLotFromIncoming(workItemId, userId);
    expect(await list(userId)).toEqual([expect.objectContaining({ workItemId: claim.workItemId, status: "claimed" })]);
  });

  it("sends all the photos again when the old lot had some of them", async () => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    // Deleted while the send was on its way: the photos went, the condition report was refused.
    upstream.completeConditionReport.mockImplementationOnce(async () => { deleteLots("lot-1"); throw refusal(404, "Lot not found"); });
    await expect(send(workItemId, userId)).rejects.toThrow(REMOVED);
    expect((await saved(workItemId))?.delivery.lots[0].photosUploadedAt).toBeInstanceOf(Date);
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    await list(userId);
    await send(workItemId, userId);
    expect(upstream.uploadLotPhotos.mock.calls.map(([lotId]) => lotId)).toEqual(["lot-1", "lot-2"]);
  });

  it.each<[string, LotFields, LotFields, LotFields]>([
    ["a new Schedule A item with the same VIN", {}, {}, { scheduleALineId: "line-9", serialNumber: "1gt12345678901234" }],
    ["the VIN the report found, when the office had none", { serialNumber: null }, { serial_number: "VIN-FROM-PHOTO" }, { scheduleALineId: "line-9", serialNumber: "VIN-FROM-PHOTO" }],
    ["the same Schedule A item, with no VIN anywhere", { serialNumber: null }, { serial_number: "N/A" }, { serialNumber: null }],
  ])("knows it by %s", async (_name, before, reportLot, now) => {
    const { userId, workItemId } = await sentToDeletedLot(reportLot, [], before);
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2", now)]);
    expect(await list(userId)).toEqual([expect.objectContaining({ workItemId, lotPushedAgain: true })]);
  });

  it.each<[string, (userId: string) => unknown[]]>([
    ["another VIN on the same item", (userId) => [push(userId, "lot-2", { serialNumber: "3GCANOTHERTRUCK99" })]],
    ["another contract", (userId) => [push(userId, "lot-2", { contractId: "contract-2" })]],
    ["two lots that could be it", (userId) => [push(userId, "lot-2"), push(userId, "lot-3")]],
    ["neither the item nor a VIN", (userId) => [push(userId, "lot-2", { scheduleALineId: "line-9", serialNumber: "UNKNOWN" })]],
  ])("does not take %s for it", async (_name, pushedAgain) => {
    const { userId, workItemId } = await sentToDeletedLot();
    const before = await saved(workItemId);
    const tasks = pushedAgain(userId);
    upstream.listIncomingTasks.mockResolvedValue(tasks);
    const rows = await list(userId);
    expect(rows).toHaveLength(tasks.length + 1);
    expect(rows.filter((row) => row.status === "available")).toHaveLength(tasks.length);
    expect(rows).toContainEqual(expect.objectContaining({ workItemId, lotRemoved: { message: REMOVED } }));
    expect(await saved(workItemId)).toEqual(before);
  });

  it("leaves the new lot to work already started on it", async () => {
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId);
    deleteLots("lot-1");
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    const row = (await list(userId)).find((entry) => entry.status === "available")!;
    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");
    await expect(send(workItemId, userId)).rejects.toThrow(REMOVED);
    const rows = await list(userId);
    expect(rows).toContainEqual(expect.objectContaining({ workItemId: claim.workItemId, status: "claimed" }));
    expect(rows).toContainEqual(expect.objectContaining({ workItemId, lotRemoved: { message: REMOVED } }));
  });

  it("takes the contract's current opening, as a new lot does", async () => {
    const { userId, workItemId } = await sentToDeletedLot();
    const { auctioneerContractStateId } = await import("../src/service/auctioneerContractCloseService.js");
    await AuctioneerContractClose.create({ _id: auctioneerContractStateId("contract-1", userId), user: userId, contractId: "contract-1", status: "confirmed", accessRevision: 1, closedAt: new Date() } as any);
    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    // Closed, and Auctioneer says it still is: nothing moves.
    upstream.getContractCapturePermission.mockResolvedValue({ canCreateReports: false, accessRevision: 1 });
    await list(userId);
    expect((await saved(workItemId))?.delivery.lots[0].sourceLotId).toBe("lot-1");
    // Opened again by the office's push.
    upstream.getContractCapturePermission.mockResolvedValue({ canCreateReports: true, accessRevision: 2 });
    await list(userId);
    expect(await saved(workItemId)).toMatchObject({ contractAccessRevision: 2, delivery: { lots: [{ sourceLotId: "lot-2" }] } });
    await send(workItemId, userId);
    expect((await saved(workItemId))?.status).toBe("sent");
  });
});

describe.sequential("one lot of a bigger report was deleted", () => {
  /** A report of lots 92 and 93, each its own Schedule A item. */
  async function twoLots() {
    const userId = await createUser();
    const work = await finishedReport(userId);
    const second = push(userId, "lot-b", { lotNumber: "93", scheduleALineId: "line-2", serialNumber: "SERIAL-B-93" });
    const lots = [
      { lot_id: "one", lot_number: "92", serial_number: "1GT12345678901234", auctioneer_source_key: work.sourceKey, title: "Truck", image_urls: ["https://images.sellsnap.store/one.jpg"] },
      { lot_id: "two", lot_number: "93", serial_number: "SERIAL-B-93", auctioneer_source_key: "source-b", title: "Trailer", image_urls: ["https://images.sellsnap.store/two.jpg"] },
    ];
    await LotListing.updateOne({ _id: work.reportId }, { $set: { lots, imageUrls: lots.flatMap((lot) => lot.image_urls), "preview_data.lots": lots } });
    await AuctioneerWorkItem.collection.updateOne({ _id: new mongoose.Types.ObjectId(work.workItemId) }, { $push: {
      "snapshot.tasks": second, "snapshot.lots": { sourceKey: "source-b", lotId: "lot-b", submissionId: "submission-lot-b", lotNumber: "93", scheduleALineId: "line-2", serialNumber: "SERIAL-B-93" },
      "delivery.lots": { sourceKey: "source-b", sourceLotId: "lot-b", sourceSubmissionId: "submission-lot-b", status: "pending" },
    } } as any);
    return { userId, ...work };
  }

  it("sends the others, names the deleted one, and later sends only that one", async () => {
    const { userId, workItemId, cycleKey } = await twoLots();
    deleteLots("lot-1");
    const message = "Lot 92 was removed in Auctioneer. Ask the office to push it again. The rest of this report was sent.";
    await expect(send(workItemId, userId)).rejects.toThrow(message);
    expect(upstream.completeConditionReport.mock.calls.map(([lotId]) => lotId)).toEqual(["lot-b"]);
    expect(await summary(workItemId, userId)).toMatchObject({ canSend: false, error: message, lotRemoved: { inIncoming: true } });
    expect((await saved(workItemId))?.delivery.lots.map((lot) => lot.status)).toEqual(["failed", "sent"]);

    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    expect(await list(userId)).toEqual([expect.objectContaining({ workItemId, lotPushedAgain: true })]);
    expect((await saved(workItemId))?.cycleKey).toBe(cycleKey);
    await send(workItemId, userId);
    expect(upstream.completeConditionReport.mock.calls.map(([lotId]) => lotId)).toEqual(["lot-b", "lot-2"]);
    expect((await saved(workItemId))?.status).toBe("sent");
    expect(await list(userId)).toEqual([]);
  });

  it("names them all when every lot was deleted", async () => {
    const { userId, workItemId } = await twoLots();
    deleteLots("lot-1", "lot-b");
    await expect(send(workItemId, userId)).rejects.toThrow("Lots 92 and 93 were removed in Auctioneer. Ask the office to push them again.");
  });

  it("still stops at another lot's own problem, and Retry stays", async () => {
    const { userId, workItemId } = await twoLots();
    deleteLots("lot-1");
    upstream.completeConditionReport.mockRejectedValueOnce(refusal(400, "Estimated value is invalid"));
    await expect(send(workItemId, userId)).rejects.toThrow("Estimated value is invalid");
    expect(await summary(workItemId, userId)).toMatchObject({ state: "failed", canSend: true });
  });

  it("keeps extra lots of the deleted one with it, and makes them from the new lot", async () => {
    const extra = { lot_id: "extra", lot_number: "94", auctioneer_source_key: "extra-key", title: "Attachment", image_urls: ["https://images.sellsnap.store/extra.jpg"] };
    const userId = await createUser();
    const { workItemId } = await finishedReport(userId, {}, [extra]);
    deleteLots("lot-1");
    upstream.submitLot.mockRejectedValueOnce(refusal(400, "scheduleAParentRef does not name a lot"));
    await expect(send(workItemId, userId)).rejects.toThrow("Lots 92 and 94 were removed in Auctioneer.");

    upstream.listIncomingTasks.mockResolvedValue([push(userId, "lot-2")]);
    await list(userId);
    upstream.submitLot.mockImplementation(async () => {
      lotsThere.set("lot-made", lotFields("lot-made", { lotNumber: "94", status: "Lotting", conditionReportDone: true }));
      return { success: true, lotId: "lot-made" };
    });
    await send(workItemId, userId);
    expect(upstream.submitLot).toHaveBeenLastCalledWith(expect.objectContaining({ scheduleAParentRef: "lot-2" }));
    expect((await saved(workItemId))?.delivery.lots.map((lot) => lot.status)).toEqual(["sent", "sent"]);
  });
});
