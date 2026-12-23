import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/*
   Owner 2026-10-28: a lot on a contract with a Schedule A is not sent to
   Auctioneer 2.0 until the appraiser has chosen which Schedule A item it
   belongs to. These cases cover the work item's choices, Send, the delivery
   and preview edits against a real (in-memory) database.
*/

vi.mock("dotenv", () => ({ config: () => ({ parsed: {} }), default: { config: () => ({ parsed: {} }) } }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: {} }));
// This suite's reports carry no condition-report PDF (see auctioneer2-delivery for that step).
vi.mock("../src/service/auctioneer2ConditionReportDocument.js", () => ({ buildLotConditionReportPdf: vi.fn(async () => null) }));

const upstream = vi.hoisted(() => ({
  getContractScheduleAItems: vi.fn(),
  getLot: vi.fn(),
  patchLot: vi.fn(),
  uploadLotPhotos: vi.fn(),
  setLotVideo: vi.fn(),
  completeConditionReport: vi.fn(),
  submitLot: vi.fn(),
  markArrived: vi.fn(),
  pushToAssetInsight: vi.fn(),
  completeContractTask: vi.fn(),
  closeContractPartForUser: vi.fn(),
}));
vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/auctioneer2Client.js")>(),
  ...upstream,
}));
vi.mock("../src/service/auctioneer2PhotoService.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/auctioneer2PhotoService.js")>(),
  trustedPhotoSource: vi.fn().mockReturnValue("r2"),
  loadAuctioneerPhoto: vi.fn(),
}));

let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let Work: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let Asset: typeof import("../src/models/asset.model.js")["default"];
let LotListing: typeof import("../src/models/lotListing.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");
let delivery: typeof import("../src/service/auctioneer2DeliveryService.js");
let client: typeof import("../src/service/auctioneer2Client.js");
let ownerId: mongoose.Types.ObjectId;
let sequence = 0;
const savedEnv = Object.fromEntries(["AUCTIONEER2_API_BASE_URL", "AUCTIONEER2_API_KEY", "AUCTIONEER2_FEATURE_ENABLED", "DEVICE_APPROVAL_ENFORCEMENT"].map((key) => [key, process.env[key]]));

const ITEMS = [
  { lineId: "line-ford", title: "2021 Ford F150", severalLots: false, parentLotId: "lot-ford", lotCount: 1, sortOrder: 1 },
  { lineId: "line-tools", title: "Misc Shop Tools", severalLots: true, parentLotId: "lot-tools", lotCount: 1, sortOrder: 2 },
];
const TOOLS = { lineId: "line-tools", title: "Misc Shop Tools", parentLotId: "lot-tools" };

function auth() {
  return { Authorization: `Bearer ${jwt.sign({ id: String(ownerId), role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" })}` };
}

async function workItem(extra: Record<string, any> = {}) {
  const n = ++sequence;
  return Work.create({
    source: "auctioneer2", cycleKey: `schedule-a-item-${n}`, activeContractKey: `schedule-a-item-active-${n}`,
    contract: { id: `contract-${n}`, contractNo: `C-${n}`, eventId: `event-${n}`, hasScheduleA: true },
    kind: "unknown", snapshot: { tasks: [], lots: [], capturedAt: new Date() },
    claimedBy: ownerId, selectedReportType: "asset", clientSubmissionId: `auctioneer2-schedule-a-item-${n}`,
    status: "claimed", delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [] },
    ...extra,
  });
}

async function linkedAsset(lots: any[], workExtra: Record<string, any> = {}) {
  const report = await Asset.create({
    user: ownerId, grouping_mode: "mixed", imageUrls: [], lots, contract_no: "C-SA",
    status: "approved", release_status: "released", job_status: "done",
    preview_data: { contract_no: "C-SA", lots },
    preview_files: { docx: "https://files.example/r.docx", excel: "https://files.example/r.xlsx", images: "https://files.example/r.zip" },
  });
  const work = await workItem({
    scheduleAChoices: [TOOLS], status: "report_created",
    linkedReportModel: "AssetReport", linkedReportId: report._id, ...workExtra,
  });
  await Asset.collection.updateOne({ _id: report._id }, { $set: { auctioneerWorkItem: work._id } });
  return { report, work };
}

beforeAll(async () => {
  vi.stubEnv("RESEND_API_KEY", process.env.RESEND_API_KEY || "re_schedule_a_item_test_only");
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
  process.env.AUCTIONEER2_API_KEY = "test-schedule-a-item";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: Work } = await import("../src/models/auctioneerWorkItem.model.js"));
  ({ default: Asset } = await import("../src/models/asset.model.js"));
  ({ default: LotListing } = await import("../src/models/lotListing.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  delivery = await import("../src/service/auctioneer2DeliveryService.js");
  client = await import("../src/service/auctioneer2Client.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Work.createIndexes();
  integration.clearAuctioneer2IncomingCacheForTests();
  Object.values(upstream).forEach((mock) => mock.mockReset());
  upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: true, items: ITEMS }));
  upstream.submitLot.mockResolvedValue({ success: true, lotId: "created-lot", submissionId: "created-submission" });
  upstream.getLot.mockResolvedValue({ id: "created-lot", status: "AwaitingArrival", photos: [] });
  upstream.markArrived.mockResolvedValue({ success: true, newStatus: "Arrived" });
  upstream.pushToAssetInsight.mockResolvedValue({ success: true, newStatus: "OpToDo" });
  upstream.completeConditionReport.mockResolvedValue({ success: true, newStatus: "Lotting" });
  const user = await User.create({ email: "schedule-a-item@example.test", username: "Schedule A appraiser",
    password: await bcrypt.hash("Password123!", 4), authProvider: "email", isVerified: true });
  ownerId = user._id as mongoose.Types.ObjectId;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  vi.unstubAllEnvs();
});

describe.sequential("Schedule A item on a Schedule A contract's extra lots", () => {
  it("offers only Several lots items in setup and picks up an item the office ticks later", async () => {
    const work = await workItem();
    const first = await integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId));
    expect(first).toMatchObject({ kind: "unknown", requiresScheduleAItem: true, scheduleAChoices: [TOOLS] });
    expect((await Work.findById(work._id).lean())?.scheduleAChoices).toEqual([TOOLS]);

    // A second open inside the short cache window costs no provider read.
    await integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId));
    expect(upstream.getContractScheduleAItems).toHaveBeenCalledTimes(1);

    upstream.getContractScheduleAItems.mockResolvedValue({ contractId: work.contract.id, hasScheduleA: true,
      items: ITEMS.map((item) => ({ ...item, severalLots: true })) });
    integration.clearAuctioneer2IncomingCacheForTests();
    const ticked = await integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId));
    expect(ticked.scheduleAChoices).toEqual([
      { lineId: "line-ford", title: "2021 Ford F150", parentLotId: "lot-ford" }, TOOLS,
    ]);
    expect((await Work.findById(work._id).lean())?.scheduleAChoices).toHaveLength(2);
  });

  it("keeps the saved items when Auctioneer cannot answer, and leaves sent work alone", async () => {
    const work = await workItem({ scheduleAChoices: [TOOLS] });
    upstream.getContractScheduleAItems.mockRejectedValue(new client.Auctioneer2ClientError("Auctioneer 2.0 rejected the request with status 404.",
      { statusCode: 502, code: "auctioneer2_upstream_error", upstreamStatus: 404 }));
    expect((await integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId))).scheduleAChoices).toEqual([TOOLS]);
    expect((await Work.findById(work._id).lean())?.scheduleAChoices).toEqual([TOOLS]);

    upstream.getContractScheduleAItems.mockClear();
    const sent = await workItem({ scheduleAChoices: [TOOLS], status: "sent", activeContractKey: undefined,
      delivery: { status: "sent", completeContract: false, attempts: 1, lots: [] } });
    expect((await integration.getAuctioneerWorkItemSetup(String(sent._id), String(ownerId))).scheduleAChoices).toEqual([TOOLS]);
    expect(upstream.getContractScheduleAItems).not.toHaveBeenCalled();
  });

  it("asks nothing of Schedule A work and contracts without a Schedule A, and flags Several lots lines", async () => {
    const lines = await workItem({ kind: "scheduleA", snapshot: { tasks: [], capturedAt: new Date(), lots: [
      { sourceKey: "line-1", lotId: "lot-tools", scheduleALineId: "line-tools", severalLots: true, scheduleAItemTitle: "Misc Shop Tools" },
      { sourceKey: "line-2", lotId: "lot-older" },
    ] } });
    const setup = await integration.getAuctioneerWorkItemSetup(String(lines._id), String(ownerId));
    expect(setup).toMatchObject({ requiresScheduleAItem: false, scheduleAChoices: [] });
    expect(setup.lots).toEqual([
      { sourceKey: "line-1", lotId: "lot-tools", scheduleALineId: "line-tools", severalLots: true, scheduleAItemTitle: "Misc Shop Tools" },
      { sourceKey: "line-2", lotId: "lot-older", severalLots: false },
    ]);
    const plain = await workItem({ contract: { id: "contract-plain", contractNo: "C-PLAIN", eventId: "event-plain", hasScheduleA: false } });
    expect(await integration.getAuctioneerWorkItemSetup(String(plain._id), String(ownerId))).toMatchObject({ requiresScheduleAItem: false, scheduleAChoices: [] });
    expect(upstream.getContractScheduleAItems).not.toHaveBeenCalled();
  });

  /*
     Owner 2026-12-23, contract 826131: "Unknown Number of Lots" in Auctioneer
     2.0. A lot assigned on its own is still sent back to that lot; the field
     worker adds the other lots they find beside it.
  */
  describe("an unknown number of lots", () => {
    const parts = { sourceKey: "parts", lotId: "lot-parts", submissionId: "submission-parts", scheduleALineId: "parts-line" };
    const contract = (n: number) => ({ id: `contract-u${n}`, contractNo: `U-${n}`, eventId: "event-u" });
    const snapshot = (hasScheduleA?: boolean) => ({ capturedAt: new Date(), lots: [parts],
      tasks: [{ id: "task", hasUnknownLots: !hasScheduleA, ...(hasScheduleA === undefined ? {} : { hasScheduleA }) }] });

    it("opens the assigned lot for more lots, and only on a contract without a Schedule A", async () => {
      const open = async (extra: Record<string, any>) =>
        integration.getAuctioneerWorkItemSetup(String((await workItem({ kind: "scheduleA", ...extra }))._id), String(ownerId));
      const uncounted = await open({ contract: contract(1), snapshot: snapshot(false) });
      expect(uncounted).toMatchObject({ kind: "scheduleA", unknownNumberOfLots: true, requiresScheduleAItem: false });
      expect(uncounted.lots).toEqual([expect.objectContaining({ sourceKey: "parts", severalLots: true })]);
      for (const extra of [
        { contract: contract(2), snapshot: snapshot(true) },
        { contract: contract(3), snapshot: snapshot() },
        { contract: { ...contract(4), hasScheduleA: true }, snapshot: snapshot(false) },
      ]) {
        const fixed = await open(extra);
        expect(fixed).not.toHaveProperty("unknownNumberOfLots");
        expect(fixed.lots[0].severalLots).toBe(false);
      }
      // The saved lot keeps what Auctioneer said about its own item.
      expect((await Work.findById(uncounted.workItemId).lean())?.snapshot.lots[0]).not.toHaveProperty("severalLots");
    });

    it("sends the assigned lot where it lives and creates the added ones, leaving out an added lot without photos", async () => {
      const { resolveAuctioneerReportContext } = await import("../src/service/auctioneerReportLinkService.js");
      const extra = { kind: "scheduleA", contract: contract(5), snapshot: snapshot(false), scheduleAChoices: undefined };
      const claimed = await workItem(extra);
      // As the phone sends it: an added lot names its own key and the assigned lot's.
      const details: any = { auctioneer_work_item_id: String(claimed._id), mixed_lots: [
        { mode: "single_lot", count: 1, extra_count: 0, video_count: 0, source_key: "parts", source_lot_id: "lot-parts" },
        { mode: "single_lot", count: 0, extra_count: 0, video_count: 0, source_key: "parts:split:empty", source_parent_key: "parts" },
        { mode: "single_lot", count: 2, extra_count: 0, video_count: 0, source_key: "parts:split:axle", source_parent_key: "parts" },
      ] };
      await resolveAuctioneerReportContext({ details, userId: String(ownerId), reportType: "asset" });
      expect(details.mixed_lots).toEqual([
        expect.objectContaining({ count: 1, source_key: "parts", source_lot_id: "lot-parts" }),
        expect.objectContaining({ count: 2, source_key: "parts:split:axle", source_parent_key: "parts" }),
      ]);
      // The assigned lot is never left out, photographed or not.
      const empty: any = { ...details, mixed_lots: [{ mode: "single_lot", count: 0, extra_count: 0, video_count: 0, source_key: "parts" }] };
      await resolveAuctioneerReportContext({ details: empty, userId: String(ownerId), reportType: "asset" }).catch(() => undefined);
      expect(empty.mixed_lots).toHaveLength(1);
      await Work.deleteOne({ _id: claimed._id });

      const lots = details.mixed_lots.map((lot: any, index: number) => ({ lot_id: `lot-00${index + 1}`, title: index ? "Axle" : "Truck parts",
        image_indexes: [], auctioneer_source_key: lot.source_key, ...(lot.source_parent_key ? { auctioneer_source_parent_key: lot.source_parent_key } : {}) }));
      upstream.patchLot.mockResolvedValue({ success: true });
      const { work } = await linkedAsset(lots, extra);
      await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
      await delivery.runAuctioneerDeliveryJob(String(work._id));
      expect(upstream.patchLot.mock.calls.map(([lotId]) => lotId)).toEqual(expect.arrayContaining(["lot-parts"]));
      expect(upstream.submitLot).toHaveBeenCalledTimes(1);
      expect(upstream.submitLot.mock.calls[0][0]).toMatchObject({ contractId: "contract-u5", scheduleAParentRef: "lot-parts" });
      expect((await Work.findById(work._id).lean())?.delivery.status).toBe("sent");
    });

    it("frees a next form saved asking for an item the contract does not have, and asks again if the office adds one", async () => {
      upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: false, items: [] }));
      const lots = [{ lot_id: "lot-001", auctioneer_source_key: "k1", title: "Axle", image_indexes: [] }];
      const { work } = await linkedAsset(lots, { contract: { ...contract(6), hasScheduleA: true }, scheduleAChoices: [] });
      const setup = () => integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId));
      expect(await setup()).toMatchObject({ requiresScheduleAItem: false, scheduleAChoices: [] });
      expect(await Work.findById(work._id).lean()).toMatchObject({ scheduleAConfirmed: false, contract: { hasScheduleA: true } });

      upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: true, items: ITEMS }));
      integration.clearAuctioneer2IncomingCacheForTests();
      expect(await setup()).toMatchObject({ requiresScheduleAItem: true, scheduleAChoices: [TOOLS] });

      // An outage changes nothing.
      upstream.getContractScheduleAItems.mockRejectedValue(new Error("offline"));
      integration.clearAuctioneer2IncomingCacheForTests();
      expect(await setup()).toMatchObject({ requiresScheduleAItem: true, scheduleAChoices: [TOOLS] });

      upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: false, items: [] }));
      integration.clearAuctioneer2IncomingCacheForTests();
      await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
      await delivery.runAuctioneerDeliveryJob(String(work._id));
      expect(upstream.submitLot).toHaveBeenCalledTimes(1);
      expect(upstream.submitLot.mock.calls[0][0]).not.toHaveProperty("scheduleAParentRef");
    });
  });

  it("refuses Send at once for a lot without its Schedule A item, then sends it under the chosen item", async () => {
    const lots = [
      { lot_id: "lot-001", auctioneer_source_key: "k1", title: "Air compressor", image_indexes: [], schedule_a_parent_lot_id: "lot-tools" },
      { lot_id: "lot-002", auctioneer_source_key: "k2", title: "Bench grinder", image_indexes: [] },
    ];
    const { report, work } = await linkedAsset(lots);
    await expect(integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" }))
      .rejects.toMatchObject({ statusCode: 409, code: "AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED", message: "Choose which Schedule A item this lot belongs to." });
    expect((await Work.findById(work._id).lean())?.delivery).toMatchObject({ status: "not_ready", attempts: 0 });
    expect(upstream.submitLot).not.toHaveBeenCalled();

    const linked = lots.map((lot) => ({ ...lot, schedule_a_parent_lot_id: "lot-tools" }));
    await Asset.collection.updateOne({ _id: report._id }, { $set: { "preview_data.lots": linked, lots: linked } });
    await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
    await delivery.runAuctioneerDeliveryJob(String(work._id));
    expect(upstream.submitLot).toHaveBeenCalledTimes(2);
    for (const [body] of upstream.submitLot.mock.calls) expect(body).toMatchObject({ scheduleAParentRef: "lot-tools" });
    expect((await Work.findById(work._id).lean())?.delivery.status).toBe("sent");
  });

  it("blocks a saved legacy retry before creating an extra lot on a single-lot Schedule A line", async () => {
    const contract = { id: "legacy-tractor", contractNo: "legacy", eventId: "event-1" };
    const parent = await workItem({ kind: "scheduleA", contract, snapshot: { capturedAt: new Date(),
      lots: [{ sourceKey: "tractor", lotId: "lot-tractor", scheduleALineId: "tractor-line" }] } });
    const lots = [{ lot_id: "lot-001", auctioneer_source_key: "truck", title: "Truck", image_indexes: [] }];
    const { work, report } = await linkedAsset(lots, { contract, continuationOfWorkItemId: parent._id,
      scheduleAChoices: undefined, delivery: { status: "failed", attempts: 1, completeContract: false,
        destination: "LottingBoard", manifest: { previewData: { lots }, destination: "LottingBoard" },
        lots: [{ sourceKey: "truck", step: "pending", status: "failed", lastError: "Auctioneer 2.0 rejected the request with status 409." }] } });
    upstream.getContractScheduleAItems.mockResolvedValue({ contractId: contract.id, hasScheduleA: true,
      items: [{ lineId: "tractor-line", parentLotId: "lot-tractor", severalLots: false }] });
    await expect(integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" }))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("no Schedule A item that accepts additional lots") });
    expect((await Work.findById(work._id).lean())?.delivery).toMatchObject({ attempts: 1, status: "failed", manifest: { previewData: { lots } } });
    expect(upstream.submitLot).not.toHaveBeenCalled();
    expect(await integration.getAuctioneerWorkItemSetup(String(work._id), String(ownerId)))
      .toMatchObject({ requiresScheduleAItem: true, scheduleAChoices: [] });

    // The approved lot must explicitly identify an eligible line. An edit
    // elsewhere in the report does not replace its original delivery content.
    const edited = { ...lots[0], title: "Changed after Send", schedule_a_parent_lot_id: "truck-parent" };
    await Asset.collection.updateOne({ _id: report._id }, { $set: { "preview_data.lots": [edited] } });
    await expect(integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" }))
      .rejects.toMatchObject({ code: "AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED" });
    upstream.getContractScheduleAItems.mockResolvedValue({ contractId: contract.id, hasScheduleA: true,
      items: [{ lineId: "truck-line", parentLotId: "truck-parent", severalLots: true }] });
    await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
    const queued = await Work.findById(work._id).lean();
    expect((queued?.delivery.manifest?.previewData as any).lots).toEqual([{ ...lots[0], schedule_a_parent_lot_id: "truck-parent" }]);
    await delivery.runAuctioneerDeliveryJob(String(work._id));
    expect(upstream.submitLot).toHaveBeenCalledTimes(1);
    expect(upstream.submitLot.mock.calls[0][0].scheduleAParentRef).toBe("truck-parent");
  });

  it("does not add a parent to an Unknown Lot on a contract without a Schedule A", async () => {
    const lots = [{ lot_id: "lot-001", auctioneer_source_key: "k1", title: "Trailer", image_indexes: [], schedule_a_parent_lot_id: "lot-tools" }];
    const { work } = await linkedAsset(lots, { contract: { id: "contract-plain", contractNo: "C-PLAIN", eventId: "event-plain", hasScheduleA: false } });
    await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
    await delivery.runAuctioneerDeliveryJob(String(work._id));
    // A link on a plain Unknown Lot is never accepted at submission, and even
    // a stored one is not sent: the contract has no Schedule A to link to.
    expect(upstream.submitLot).toHaveBeenCalledTimes(1);
    expect(upstream.submitLot.mock.calls[0][0]).not.toHaveProperty("scheduleAParentRef");
  });

  it("records Auctioneer's Several lots refusal as the delivery error, word for word", async () => {
    const lots = [{ lot_id: "lot-001", auctioneer_source_key: "k1", title: "Air compressor", image_indexes: [], schedule_a_parent_lot_id: "lot-tools" }];
    const { work } = await linkedAsset(lots);
    const message = "SCHEDULE_A_ITEM_NOT_SEVERAL_LOTS: The Schedule A item chosen for this lot is not marked Several lots in Auctioneer 2.0. Ask the office to tick Several lots on that item, then retry sending.";
    upstream.submitLot.mockRejectedValue(new client.Auctioneer2ClientError(message,
      { statusCode: 409, code: "SCHEDULE_A_ITEM_NOT_SEVERAL_LOTS", upstreamStatus: 409 }));
    await integration.queueAuctioneerDelivery(String(work._id), String(ownerId), { destination: "LottingBoard" });
    await expect(delivery.runAuctioneerDeliveryJob(String(work._id))).rejects.toThrow(message);
    const failed = await Work.findById(work._id).lean();
    expect(failed?.delivery).toMatchObject({ status: "failed", lastError: message, lots: [{ status: "failed", step: "pending" }] });
    const summary = await integration.getAuctioneerDeliverySummary(String(work._id), String(ownerId));
    expect(summary.error).toBe(message);
  });

  it("restores a link a preview edit left out and refuses a lot left without one", async () => {
    const lots = [{ lot_id: "lot-001", lot_number: "1", title: "Air compressor", description: "Works", image_indexes: [], schedule_a_parent_lot_id: "lot-tools" }];
    const { report } = await linkedAsset(lots, { status: "report_created" });
    await Asset.collection.updateOne({ _id: report._id }, { $set: { status: "preview" } });

    const edited = await request(app).put(`/api/asset/${report._id}/preview`).set(auth())
      .send({ preview_data: { contract_no: "C-SA", lots: [{ lot_id: "lot-001", lot_number: "1", title: "Air compressor (edited)", description: "Works", image_indexes: [] }] } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(edited.body.data.lots[0]).toMatchObject({ title: "Air compressor (edited)", schedule_a_parent_lot_id: "lot-tools" });

    const foreign = await request(app).put(`/api/asset/${report._id}/preview`).set(auth())
      .send({ preview_data: { contract_no: "C-SA", lots: [{ lot_id: "lot-001", lot_number: "1", title: "Air compressor", image_indexes: [], schedule_a_parent_lot_id: "lot-ford" }] } });
    expect(foreign.status).toBe(409);
    expect(foreign.body).toMatchObject({ code: "AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED", message: "Choose which Schedule A item this lot belongs to." });
    expect((await Asset.findById(report._id).lean())?.preview_data?.lots?.[0]).toMatchObject({ title: "Air compressor (edited)", schedule_a_parent_lot_id: "lot-tools" });
  });

  it("refuses a Lot Listing preview edit on a report saved without links until the lot names its item", async () => {
    const lots = [{ lot_id: "lot-001", lot_number: "1", title: "Bench grinder", image_indexes: [] }];
    const listing = await LotListing.create({
      user: ownerId, contract_no: "C-LL", sales_date: new Date("2026-11-05T00:00:00.000Z"), location: "Regina, SK",
      imageUrls: [], lots, status: "preview", job_status: "done", preview_data: { contract_no: "C-LL", lots },
    });
    const work = await workItem({ selectedReportType: "lotListing", scheduleAChoices: [TOOLS], status: "report_created",
      linkedReportModel: "LotListing", linkedReportId: listing._id });
    await LotListing.collection.updateOne({ _id: listing._id }, { $set: { auctioneerWorkItem: work._id } });

    const refused = await request(app).put(`/api/lot-listing/${listing._id}/preview`).set(auth())
      .send({ preview_data: { lots: [{ ...lots[0], title: "Bench grinder (edited)" }] } });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED");

    const accepted = await request(app).put(`/api/lot-listing/${listing._id}/preview`).set(auth())
      .send({ preview_data: { lots: [{ ...lots[0], title: "Bench grinder (edited)", schedule_a_parent_lot_id: "lot-tools" }] } });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const saved = await LotListing.findById(listing._id).lean();
    expect(saved?.preview_data?.lots?.[0]).toMatchObject({ title: "Bench grinder (edited)", schedule_a_parent_lot_id: "lot-tools" });
    expect(saved?.lots?.[0]).toMatchObject({ schedule_a_parent_lot_id: "lot-tools" });

    // Once the work is sent nothing more is created in Auctioneer; edits are not refused.
    await Work.updateOne({ _id: work._id }, { $set: { status: "sent", "delivery.status": "sent" }, $unset: { activeContractKey: 1 } });
    const afterSend = await request(app).put(`/api/lot-listing/${listing._id}/preview`).set(auth())
      .send({ preview_data: { lots: [{ lot_id: "lot-002", lot_number: "2", title: "Late lot", image_indexes: [] }] } });
    expect(afterSend.status, JSON.stringify(afterSend.body)).toBe(200);
  });
});
