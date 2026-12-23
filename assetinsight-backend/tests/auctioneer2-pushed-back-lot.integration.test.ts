/*
   A LOT THE OFFICE PUSHES BACK IS OFFERED AGAIN (owner 2026-12-23, contract
   826178): "This contract has been pushed to Jeremys asset insight but is not
   coming through to his incoming board." The lot's report had been sent on
   December 17; the office then pushed it to Asset Insight again, and Incoming
   kept hiding it as sent, from everyone.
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
let AuctioneerWorkItem: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");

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
  AuctioneerWorkItem = (await import("../src/models/auctioneerWorkItem.model.js")).default;
  integration = await import("../src/service/auctioneer2IntegrationService.js");
}, 120_000);

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await AuctioneerWorkItem.createIndexes();
  vi.resetAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listContracts.mockResolvedValue([]);
  // A Schedule A contract assigned lot by lot is not in the contract listing.
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getContractLots.mockResolvedValue([]);
  upstream.getContractScheduleAItems.mockResolvedValue({ contractId: "contract-1", hasScheduleA: true, items: [] });
});

async function createUser(name: string) {
  const user = await User.create({ email: `${name}@example.test`, username: name, password: "x".repeat(60), authProvider: "email", isVerified: true });
  return String(user._id);
}

function task(userId: string, lotId = "lot-1", changes: Record<string, unknown> = {}) {
  return {
    id: lotId, assignedTo: userId, contractNumber: "826178", hasScheduleA: true, saleEventPending: false,
    assetInsightAssignedAt: "2026-12-23T15:00:00.000Z",
    lot: { id: lotId, contractId: "contract-1", eventId: "event-1", lotNumber: "1421", year: 2019, make: "GMC", model: "Sierra 1500", serialNumber: "VIN-1", status: "OpToDo" },
    submission: { id: `submission-${lotId}` }, services: [], photos: [], ...changes,
  };
}

/** The lot as GET /lots/:id gives it: pushed by the To-Do Board, and not finished since. */
function pushed(lotId = "lot-1", changes: Record<string, unknown> = {}) {
  return {
    id: lotId, contractId: "contract-1", eventId: "event-1", lotNumber: "1421", year: 2019, make: "GMC", model: "Sierra 1500",
    serialNumber: "VIN-1", status: "OpToDo", conditionReportDone: true, awaitingAssetInsightReinspection: true,
    lifecycle: [
      { toState: "OpToDo", notes: "Service complete — returned to Asset Insight for re-inspection. ", createdAt: "2026-12-23T15:00:00.000Z" },
      { toState: "Lotting", notes: "CR completed via API. Destination: LottingBoard", createdAt: "2026-12-17T23:22:00.000Z" },
    ],
    ...changes,
  };
}
const finished = (lotId = "lot-1") => pushed(lotId, { awaitingAssetInsightReinspection: false });

const list = (userId: string, force = true) => integration.listAuctioneerIncoming(force, userId);

async function markSent(workItemId: string) {
  await AuctioneerWorkItem.updateOne({ _id: workItemId }, {
    $set: { status: "sent", linkedReportModel: "LotListing", linkedReportId: new mongoose.Types.ObjectId(),
      "delivery.status": "sent", "delivery.completedAt": new Date("2026-12-17T23:22:03.000Z") },
    $unset: { activeContractKey: "" },
  });
}

/** Claims the user's one available row and marks its report sent. */
async function sendOnce(userId: string) {
  const row = (await list(userId)).find((entry) => entry.status === "available")!;
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");
  await markSent(claim.workItemId);
  return { cycleKey: row.cycleKey, workItemId: claim.workItemId };
}

async function jeremyWithSentLot(name = "jeremy") {
  const userId = await createUser(name);
  upstream.listIncomingTasks.mockResolvedValue([task(userId)]);
  upstream.getLot.mockResolvedValue(finished());
  const first = await sendOnce(userId);
  upstream.getLot.mockClear();
  return { userId, first };
}

describe.sequential("a lot the office pushes back after its report was sent", () => {
  it("shows in Incoming again as new work, opens, and leaves the first report alone", async () => {
    const { userId, first } = await jeremyWithSentLot();
    const before = await AuctioneerWorkItem.findById(first.workItemId).lean();
    upstream.getLot.mockResolvedValue(pushed());

    const [row, ...others] = await list(userId);
    expect(others).toEqual([]);
    expect(row).toMatchObject({ contractNo: "826178", status: "available", claimedByMe: false, lotCount: 1, assignedToCurrentUser: true });
    expect(row.cycleKey).not.toBe(first.cycleKey);
    expect(row).not.toHaveProperty("workItemId");
    expect(row).not.toHaveProperty("selectedReportType");
    expect(row.description).toBe("Lot 1421 – 2019 GMC Sierra 1500 (S/N VIN-1) · Sent back by the office to do again");
    await expect(integration.getAuctioneerIncomingSummary(userId)).resolves.toEqual({ availableCount: 1 });

    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "asset");
    expect(claim).toMatchObject({ cycleKey: row.cycleKey, kind: "scheduleA", reportType: "asset", status: "claimed" });
    expect(claim.workItemId).not.toBe(first.workItemId);
    const second = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(second).toMatchObject({ status: "claimed", snapshot: { lots: [{ lotId: "lot-1", lotNumber: "1421" }] },
      delivery: { status: "not_ready", lots: [{ sourceLotId: "lot-1", sourceSubmissionId: "submission-lot-1", status: "pending" }] } });
    expect(second!.clientSubmissionId).not.toBe(before!.clientSubmissionId);
    expect(await AuctioneerWorkItem.findById(first.workItemId).lean()).toEqual(before);

    // Opened, it is the user's own work, and opening it again resumes it.
    expect(await list(userId)).toEqual([expect.objectContaining({ cycleKey: row.cycleKey, status: "claimed", claimedByMe: true, workItemId: claim.workItemId })]);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, userId, "asset")).resolves.toMatchObject({ workItemId: claim.workItemId });
    await expect(integration.getAuctioneerWorkItemSetup(claim.workItemId, userId)).resolves.toMatchObject({ kind: "scheduleA", lots: [{ lotId: "lot-1", lotNumber: "1421" }] });
  });

  it("can be pushed back more than once", async () => {
    const { userId, first } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(pushed());
    const second = await sendOnce(userId);
    upstream.getLot.mockResolvedValue(finished());
    expect(await list(userId)).toEqual([]);
    upstream.getLot.mockResolvedValue(pushed());
    const third = await sendOnce(userId);
    expect(new Set([first.cycleKey, second.cycleKey, third.cycleKey]).size).toBe(3);
    expect(await AuctioneerWorkItem.countDocuments({ status: "sent" })).toBe(3);
  });

  it("is sent to the same lot, and then leaves Incoming again", async () => {
    const { userId, first } = await jeremyWithSentLot();
    const before = await AuctioneerWorkItem.findById(first.workItemId).lean();
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(userId);
    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");
    const source = (await AuctioneerWorkItem.findById(claim.workItemId).lean())!.snapshot.lots[0];

    const { default: LotListing } = await import("../src/models/lotListing.model.js");
    const { runAuctioneerDeliveryJob } = await import("../src/service/auctioneer2DeliveryService.js");
    const lots = [{ lot_id: "again", lot_number: "1421", auctioneer_source_key: source.sourceKey, title: "2019 GMC Sierra 1500", image_urls: ["https://images.sellsnap.store/again.jpg"] }];
    const report = await LotListing.create({ user: userId, contract_no: "826178", sales_date: new Date("2027-01-05"), location: "Emerald Park, SK",
      imageUrls: lots[0].image_urls, lots, status: "preview", job_status: "done", preview_data: { contract_no: "826178", lots },
      preview_files: { excel: "https://files.example/lots.xlsx", images: "https://files.example/images.zip" } });
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "report_created", linkedReportModel: "LotListing", linkedReportId: report._id, "delivery.status": "ready" } });
    await integration.queueAuctioneerDelivery(claim.workItemId, userId, { destination: "LottingBoard" });

    upstream.patchLot.mockResolvedValue({ success: true });
    upstream.uploadLotPhotos.mockResolvedValue({ success: true, photos: [] });
    upstream.completeConditionReport.mockImplementation(async () => {
      upstream.getLot.mockResolvedValue(finished());
      return { success: true, newStatus: "Lotting" };
    });
    await runAuctioneerDeliveryJob(claim.workItemId);

    expect(upstream.uploadLotPhotos).toHaveBeenCalledExactlyOnceWith("lot-1", [expect.objectContaining({ contentType: "image/jpeg" })]);
    expect(upstream.completeConditionReport).toHaveBeenCalledExactlyOnceWith("lot-1", expect.objectContaining({
      lotNumber: "1421", destination: "LottingBoard", submissionGuid: "submission-lot-1" }));
    expect(upstream.submitLot).not.toHaveBeenCalled();
    expect(await AuctioneerWorkItem.findById(claim.workItemId).lean()).toMatchObject({ status: "sent", delivery: { status: "sent", lots: [{ status: "sent" }] } });
    expect(await AuctioneerWorkItem.findById(first.workItemId).lean()).toEqual(before);
    expect(await list(userId)).toEqual([]);
  });

  it.each([
    ["is finished and only waits on the To-Do Board", finished()],
    ["is on the Lotting Board", pushed("lot-1", { status: "Lotting" })],
    ["is already online", pushed("lot-1", { status: "Live" })],
    ["comes from an Auctioneer that does not say", pushed("lot-1", { awaitingAssetInsightReinspection: undefined })],
    ["has an old job left open, with nothing since its report", pushed("lot-1", { lifecycle: pushed().lifecycle.slice(1) })],
  ])("stays hidden while the lot %s", async (_case, lot) => {
    const { userId, first } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(lot);
    expect(await list(userId)).toEqual([]);
    await expect(integration.getAuctioneerIncomingSummary(userId)).resolves.toEqual({ availableCount: 0 });
    await expect(integration.claimAuctioneerIncoming(first.cycleKey, userId, "lotListing"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_work_item_closed" });
  });

  it("is offered to the person it was pushed to, when that is someone else", async () => {
    const { first } = await jeremyWithSentLot();
    const other = await createUser("colin");
    upstream.listIncomingTasks.mockResolvedValue([task(other)]);
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(other);
    expect(row).toMatchObject({ status: "available", assignedToCurrentUser: true });
    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, other, "lotListing");
    expect(claim.workItemId).not.toBe(first.workItemId);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(other);
  });

  it("follows the office when the reopened draft is given to someone else", async () => {
    const { userId, first } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(userId);
    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");

    const other = await createUser("colin");
    upstream.listIncomingTasks.mockResolvedValue([task(other, "lot-1", { reassignedFrom: { userId, at: new Date().toISOString() } })]);
    expect(await list(other)).toEqual([expect.objectContaining({ cycleKey: row.cycleKey, status: "claimed", claimedByMe: true, workItemId: claim.workItemId })]);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(other);
    expect(String((await AuctioneerWorkItem.findById(first.workItemId).lean())!.claimedBy)).toBe(userId);
  });

  it("shows who has it open when it is given to someone else without being taken away", async () => {
    const { userId } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(userId);
    await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing");
    const other = await createUser("colin");
    upstream.listIncomingTasks.mockResolvedValue([task(other)]);
    expect(await list(other)).toEqual([expect.objectContaining({ status: "claimed", claimedByMe: false, heldBy: { name: "jeremy" } })]);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, other, "lotListing")).rejects.toMatchObject({ statusCode: 409 });
  });

  it("works for a lot the first report created in Auctioneer", async () => {
    const { userId, first } = await jeremyWithSentLot();
    await AuctioneerWorkItem.updateOne({ _id: first.workItemId }, { $set: { "delivery.lots.1": { sourceKey: "extra", createdLotId: "lot-9", status: "sent" } } });
    upstream.listIncomingTasks.mockResolvedValue([task(userId, "lot-9")]);
    upstream.getLot.mockImplementation(async (lotId: string) => pushed(lotId));
    const [row] = await list(userId);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing")).resolves.toMatchObject({ status: "claimed" });
  });

  it("is not offered while other unfinished work already holds the lot", async () => {
    const { userId, first } = await jeremyWithSentLot();
    const sent = await AuctioneerWorkItem.findById(first.workItemId).lean();
    const other = await createUser("legacy");
    await AuctioneerWorkItem.create({ ...sent, _id: undefined, cycleKey: "old-batch", activeContractKey: "old-batch", claimedBy: other, assignmentUserId: other,
      clientSubmissionId: "old-batch", linkedReportId: undefined, linkedReportModel: undefined, status: "claimed", delivery: { status: "not_ready", lots: [] } });
    upstream.getLot.mockResolvedValue(pushed());
    expect(await list(userId)).toEqual([]);
  });

  it("asks at most every two minutes unless Incoming is refreshed", async () => {
    const { userId } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(finished());
    expect(await list(userId, false)).toEqual([]);
    upstream.getLot.mockResolvedValue(pushed());
    expect(await list(userId, false)).toEqual([]);
    expect(upstream.getLot).toHaveBeenCalledTimes(1);
    expect(await list(userId)).toHaveLength(1);
    expect(await list(userId, false)).toHaveLength(1);
    expect(upstream.getLot).toHaveBeenCalledTimes(2);
  });

  it("never fails the list when Auctioneer cannot say, and keeps what it said last", async () => {
    const { userId } = await jeremyWithSentLot();
    const slow = new Auctioneer2ClientError("Auctioneer 2.0 did not respond before the timeout.", { statusCode: 504, code: "auctioneer2_timeout" });
    upstream.getLot.mockRejectedValue(slow);
    expect(await list(userId)).toEqual([]);
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(userId);
    upstream.getLot.mockRejectedValue(slow);
    expect(await list(userId)).toEqual([expect.objectContaining({ cycleKey: row.cycleKey, status: "available" })]);
    // Opening it needs a fresh answer.
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing")).rejects.toMatchObject({ code: "auctioneer2_timeout" });
    expect(await AuctioneerWorkItem.countDocuments()).toBe(1);
  });

  it("says why when the office finished it before it was opened", async () => {
    const { userId } = await jeremyWithSentLot();
    upstream.getLot.mockResolvedValue(pushed());
    const [row] = await list(userId);
    upstream.getLot.mockResolvedValue(finished());
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_lot_not_pushed_back", message: expect.stringContaining("no longer waiting") });
  });

  it("asks first about lots assigned since their report, at most ten a read", async () => {
    const userId = await createUser("busy");
    const old = Array.from({ length: 14 }, (_, index) => `old-${index}`);
    upstream.getLot.mockImplementation(async (lotId: string) => finished(lotId));
    upstream.listIncomingTasks.mockResolvedValue([...old, "lot-new"].map((lotId) => task(userId, lotId, { assetInsightAssignedAt: "2026-12-01T00:00:00.000Z" })));
    for (const row of await list(userId)) await markSent((await integration.claimAuctioneerIncoming(row.cycleKey, userId, "lotListing")).workItemId);
    upstream.listIncomingTasks.mockResolvedValue([
      ...old.map((lotId) => task(userId, lotId, { assetInsightAssignedAt: "2026-12-01T00:00:00.000Z" })), task(userId, "lot-new")]);
    upstream.getLot.mockClear();
    upstream.getLot.mockImplementation(async (lotId: string) => (lotId === "lot-new" ? pushed(lotId) : finished(lotId)));
    expect(await list(userId)).toHaveLength(1);
    expect(upstream.getLot).toHaveBeenCalledTimes(10);
    // The rest take their turn.
    await list(userId);
    expect(new Set(upstream.getLot.mock.calls.map(([lotId]) => lotId)).size).toBe(15);
  });
});
