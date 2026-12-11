/**
 * A Proposal pushed to several people (owner, 2026-12-11, contract 826182):
 * "When its claimed by first person, it seems to lock it for other. We want
 * everyone to be able to claim it, another person can still be added later
 * and ... when everyone is done, they can send to the Originator. The
 * originator is the salesman that is name is on the proposal. The originator
 * can now merge together as 1 file."
 *
 * Owner's choices: the Originator is the salesperson when they are one of the
 * people it was pushed to; only the merged report goes back to Auctioneer 2.0;
 * only the merged report is approved; "Send to Originator" shows only when it
 * applies. See src/service/auctioneerSharedProposalService.ts.
 */
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const upstream = vi.hoisted(() => ({
  listIncomingContracts: vi.fn(),
  listIncomingTasks: vi.fn(),
  listReassignedAwayTasks: vi.fn(),
  getContractLots: vi.fn(),
  getContractScheduleAItems: vi.fn(),
  closeContractPartForUser: vi.fn(),
}));

vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/service/auctioneer2Client.js")>();
  return {
    ...actual,
    listIncomingContracts: upstream.listIncomingContracts,
    listIncomingTasks: upstream.listIncomingTasks,
    listReassignedAwayTasks: upstream.listReassignedAwayTasks,
    getContractLots: upstream.getContractLots,
    getContractScheduleAItems: upstream.getContractScheduleAItems,
    closeContractPartForUser: upstream.closeContractPartForUser,
    listSalvageAppraisals: async () => [],
  };
});

let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let AssetReport: typeof import("../src/models/asset.model.js")["default"];
let ReportJob: typeof import("../src/models/reportJob.model.js")["default"];
let AuctioneerWorkItem: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");
let shared: typeof import("../src/service/auctioneerSharedProposalService.js");

const originalEnv = {
  baseUrl: process.env.AUCTIONEER2_API_BASE_URL,
  apiKey: process.env.AUCTIONEER2_API_KEY,
  enabled: process.env.AUCTIONEER2_FEATURE_ENABLED,
  deviceApproval: process.env.DEVICE_APPROVAL_ENFORCEMENT,
  queue: process.env.REPORT_QUEUE_BACKEND,
};

const CONTRACT_ID = "contract-826182";

async function createUser(name: string) {
  return String((await User.create({
    email: `${name.toLowerCase().replace(/\s+/g, ".")}@example.test`,
    username: name,
    password: await bcrypt.hash("Password123!", 4),
    authProvider: "email",
    isVerified: true,
  }))._id);
}

const bearer = (id: string) => ({
  Authorization: `Bearer ${jwt.sign({ id, role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`,
});

/** Proposal 826182 as Auctioneer 2.0 lists it to each person: as their own. */
function proposal(assigneeId: string, salespersonName = "Riley McChesney") {
  return {
    id: CONTRACT_ID,
    contractNumber: "826182",
    customerName: "Riley & Erica McChesney",
    description: "Testing multiple assignees on proposal to asset insight",
    salespersonName,
    eventId: "event-9162",
    eventTitle: "RFP 9162 - Test Event",
    eventDate: "2026-12-20",
    hasScheduleA: false,
    hasUnknownLots: true,
    status: "ProposalInAssetInsight",
    assignedUserId: assigneeId,
    assetInsightTaskCompleted: false,
  };
}

/** Auctioneer 2.0 gives the Proposal to exactly these people. */
function pushedTo(people: string[], salespersonName?: string) {
  upstream.listIncomingContracts.mockImplementation(async (userId: string) =>
    people.includes(userId) ? [proposal(userId, salespersonName)] : []);
}

async function rowFor(userId: string): Promise<any> {
  const rows = await integration.listAuctioneerIncoming(true, userId);
  return rows.find((row: any) => row.contractId === CONTRACT_ID);
}

/** The person claims the Proposal as Asset and creates their report (a preview). */
async function captures(userId: string, lotNumbers: string[]) {
  const row = await rowFor(userId);
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, userId, "asset");
  const lots = lotNumbers.map((number) => ({
    lot_id: `${userId}-${number}`,
    lot_number: number,
    title: `Asset ${number}`,
    description: `Captured ${number}`,
    estimated_value: "CA$1,000",
    image_indexes: [],
    image_urls: [],
  }));
  const report = await AssetReport.create({
    user: userId,
    grouping_mode: "mixed",
    imageUrls: [],
    lots,
    status: "preview",
    job_status: "done",
    contract_no: "826182",
    contract_key: "826182",
    preview_data: { contract_no: "826182", lots, currency: "CAD" },
  });
  await AuctioneerWorkItem.updateOne(
    { _id: claim.workItemId },
    { $set: { status: "report_created", linkedReportId: report._id, linkedReportModel: "AssetReport" } }
  );
  return { workItemId: String(claim.workItemId), reportId: String(report._id) };
}

const send = (workItemId: string, userId: string) =>
  integration.queueAuctioneerDelivery(workItemId, userId, { destination: "LottingBoard" })
    .then(() => ({ code: "queued" }), (error: any) => ({ code: error?.code, message: error?.message }));

describe("a Proposal pushed to several people", () => {
  it("lets everyone it was pushed to claim their own, and a person added later too", async () => {
    const argue = await createUser("Riley Argue");
    const femi = await createUser("Femi John");
    pushedTo([argue, femi]);

    const argueClaim = await integration.claimAuctioneerIncoming((await rowFor(argue)).cycleKey, argue, "asset");

    // Femi is not locked out by Riley Argue's claim.
    const femiRow = await rowFor(femi);
    expect(femiRow).toMatchObject({ status: "available", claimedByMe: false });
    expect(femiRow).not.toHaveProperty("heldBy");
    const femiClaim = await integration.claimAuctioneerIncoming(femiRow.cycleKey, femi, "asset");
    expect(femiClaim.workItemId).not.toBe(argueClaim.workItemId);

    // Someone added later simply finds it available.
    const late = await createUser("Kevin Andrews");
    pushedTo([argue, femi, late]);
    expect(await rowFor(late)).toMatchObject({ status: "available", claimedByMe: false });

    // Each keeps their own, under their own key.
    expect(await rowFor(argue)).toMatchObject({ claimedByMe: true, workItemId: String(argueClaim.workItemId) });
    const items = await AuctioneerWorkItem.find({ "contract.id": CONTRACT_ID }).lean();
    expect(items).toHaveLength(2);
    expect(items.every((item: any) => item.sharedProposal === true)).toBe(true);
    expect(new Set(items.map((item: any) => item.cycleKey)).size).toBe(2);
  });

  it("offers Send to the Originator only once the person's report exists, and lets them take it back", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);

    // Claimed but no report yet: the Originator is named, nothing to send.
    const femiRowBefore = await rowFor(femi);
    expect(femiRowBefore).not.toHaveProperty("sharedProposal.canSendToOriginator");
    const { workItemId } = await captures(femi, ["1", "2"]);

    const ready = await rowFor(femi);
    expect(ready.sharedProposal).toEqual({
      originator: { id: originator, name: "Riley McChesney", isMe: false },
      canSendToOriginator: true,
    });
    // Only the merged report goes back: Femi's own send is refused.
    expect(await send(workItemId, femi)).toMatchObject({ code: "auctioneer_proposal_send_to_originator" });

    const handed = await request(app).post(`/api/auctioneer/work-items/${workItemId}/send-to-originator`).set(bearer(femi));
    expect(handed.status).toBe(200);
    expect(handed.body.data.sentToOriginator.name).toBe("Riley McChesney");

    const sent = await rowFor(femi);
    expect(sent.sharedProposal).toMatchObject({ sentToOriginator: { at: expect.any(String) } });
    expect(sent.sharedProposal).not.toHaveProperty("canSendToOriginator");
    expect(await send(workItemId, femi)).toMatchObject({ code: "auctioneer_proposal_sent_to_originator" });

    // The Originator sees it, though they have not claimed anything yet.
    const originatorRow = await rowFor(originator);
    expect(originatorRow.sharedProposal).toMatchObject({
      originator: { id: originator, isMe: true },
      received: [{ workItemId, fromName: "Femi John", merged: false }],
    });

    const back = await request(app).post(`/api/auctioneer/work-items/${workItemId}/take-back-from-originator`).set(bearer(femi));
    expect(back.status).toBe(200);
    expect((await rowFor(femi)).sharedProposal).toMatchObject({ canSendToOriginator: true });
    expect((await rowFor(originator)).sharedProposal.received).toEqual([]);
  });

  it("has the Originator merge what was sent, and sends only the merged report", async () => {
    const originator = await createUser("Riley McChesney");
    const argue = await createUser("Riley Argue");
    const femi = await createUser("Femi John");
    pushedTo([originator, argue, femi]);

    const own = await captures(originator, ["1"]);
    const argueWork = await captures(argue, ["2", "3"]);
    const femiWork = await captures(femi, ["4"]);
    for (const [workItemId, userId] of [[argueWork.workItemId, argue], [femiWork.workItemId, femi]]) {
      expect((await request(app).post(`/api/auctioneer/work-items/${workItemId}/send-to-originator`).set(bearer(userId))).status).toBe(200);
    }
    // Never "Send to Originator" for the Originator.
    expect((await rowFor(originator)).sharedProposal).not.toHaveProperty("canSendToOriginator");
    // The Originator's own report cannot leave before everything sent to them is merged in.
    expect(await send(own.workItemId, originator)).toMatchObject({ code: "auctioneer_proposal_merge_first" });

    const merged = await request(app).post(`/api/auctioneer/work-items/${own.workItemId}/merge-received`).set(bearer(originator));
    expect(merged.status).toBe(201);
    expect(merged.body.data).toMatchObject({ sourceCount: 3, lotCount: 4 });
    expect(merged.body.data.mergedFrom.sort()).toEqual(["Femi John", "Riley Argue"]);

    const work: any = await AuctioneerWorkItem.findById(own.workItemId).lean();
    expect(String(work.linkedReportId)).toBe(merged.body.data.reportId);
    expect(String(work.proposalMerge.ownReportId)).toBe(own.reportId);
    expect(work.proposalMerge.sourceWorkItemIds.map(String).sort()).toEqual([argueWork.workItemId, femiWork.workItemId].sort());
    const report: any = await AssetReport.findById(merged.body.data.reportId).lean();
    expect(String(report.user)).toBe(originator);
    expect(report.is_merged_report).toBe(true);

    const row = await rowFor(originator);
    expect(row.sharedProposal).toMatchObject({
      merged: { reportId: merged.body.data.reportId },
      received: expect.arrayContaining([expect.objectContaining({ merged: true })]),
    });
    // Past the Originator's checks: what stops it now is only the approval.
    expect(await send(own.workItemId, originator)).toMatchObject({ code: "delivery_not_ready" });

    // Once merged, a report stays in: no Take back, and the row says so.
    expect((await rowFor(femi)).sharedProposal).toMatchObject({ sentToOriginator: { merged: true } });
    const back = await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/take-back-from-originator`).set(bearer(femi));
    expect(back.status).toBe(409);
    expect(back.body.code).toBe("auctioneer_proposal_already_merged");

    // Someone sending theirs after the merge: the Originator merges again first.
    const late = await createUser("Kevin Andrews");
    pushedTo([originator, argue, femi, late]);
    const lateWork = await captures(late, ["5"]);
    expect((await request(app).post(`/api/auctioneer/work-items/${lateWork.workItemId}/send-to-originator`).set(bearer(late))).status).toBe(200);
    expect(await send(own.workItemId, originator)).toMatchObject({ code: "auctioneer_proposal_merge_first" });
    const again = await request(app).post(`/api/auctioneer/work-items/${own.workItemId}/merge-received`).set(bearer(originator));
    expect(again.status).toBe(201);
    expect(again.body.data).toMatchObject({ sourceCount: 4, lotCount: 5 });
    expect(await send(own.workItemId, originator)).toMatchObject({ code: "delivery_not_ready" });
  });

  it("lets an Originator who captured nothing merge one report sent to them", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const femiWork = await captures(femi, ["1"]);
    await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));

    const claim = await integration.claimAuctioneerIncoming((await rowFor(originator)).cycleKey, originator, "asset");
    const merged = await request(app).post(`/api/auctioneer/work-items/${claim.workItemId}/merge-received`).set(bearer(originator));
    expect(merged.status).toBe(201);
    expect(merged.body.data).toMatchObject({ sourceCount: 1, lotCount: 1 });
    const work: any = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(work).toMatchObject({ status: "report_created" });
    expect(work.proposalMerge).not.toHaveProperty("ownReportId");
  });

  it("only the Originator merges, and only what was sent to them", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const femiWork = await captures(femi, ["1"]);
    const refused = await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/merge-received`).set(bearer(femi));
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe("auctioneer_proposal_not_originator");

    const own = await captures(originator, ["2"]);
    const nothing = await request(app).post(`/api/auctioneer/work-items/${own.workItemId}/merge-received`).set(bearer(originator));
    expect(nothing.status).toBe(409);
    expect(nothing.body.code).toBe("auctioneer_proposal_nothing_received");
  });

  it("closes each person's part once the merged report is delivered", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const own = await captures(originator, ["1"]);
    const femiWork = await captures(femi, ["2"]);
    await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));
    await request(app).post(`/api/auctioneer/work-items/${own.workItemId}/merge-received`).set(bearer(originator));
    upstream.closeContractPartForUser.mockResolvedValue({
      contractId: CONTRACT_ID, userId: femi, userStatus: "completed", taskCompleted: false, alreadyCompleted: false,
    });

    const delivered: any = await AuctioneerWorkItem.findById(own.workItemId);
    await shared.finishSharedProposalParts(delivered);
    await shared.finishSharedProposalParts(delivered); // a repeat closes nothing twice

    expect(upstream.closeContractPartForUser).toHaveBeenCalledTimes(1);
    expect(upstream.closeContractPartForUser).toHaveBeenCalledWith(CONTRACT_ID, { completedBy: "Femi John", completedByUserId: femi });
    const femiItem: any = await AuctioneerWorkItem.findById(femiWork.workItemId).lean();
    expect(femiItem).toMatchObject({ status: "sent", delivery: expect.objectContaining({ status: "sent" }) });
    expect(String(femiItem.proposalHandover.sentWithWorkItemId)).toBe(own.workItemId);
    expect(femiItem.proposalHandover.partClosedAt).toBeInstanceOf(Date);
    expect(femiItem.delivery.contractClose).toMatchObject({ userId: femi, via: "delivery", taskCompleted: false });
    expect(femiItem.activeContractKey).toBeUndefined();
  });

  it("keeps a failed close on the person's work item instead of failing the delivery", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const own = await captures(originator, ["1"]);
    const femiWork = await captures(femi, ["2"]);
    await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));
    await request(app).post(`/api/auctioneer/work-items/${own.workItemId}/merge-received`).set(bearer(originator));
    upstream.closeContractPartForUser.mockRejectedValue(new Error("Auctioneer 2.0 did not respond before the timeout"));

    await expect(shared.finishSharedProposalParts(await AuctioneerWorkItem.findById(own.workItemId))).resolves.toBeUndefined();
    const femiItem: any = await AuctioneerWorkItem.findById(femiWork.workItemId).lean();
    expect(femiItem.status).toBe("sent");
    expect(femiItem.proposalHandover.partCloseError).toMatch(/did not respond/);
    expect(femiItem.proposalHandover).not.toHaveProperty("partClosedAt");
  });

  it("works as before when the salesperson is not an Asset Insight user", async () => {
    const argue = await createUser("Riley Argue");
    const femi = await createUser("Femi John");
    pushedTo([argue, femi], "Breanna Office");
    const femiWork = await captures(femi, ["1"]);
    expect(await rowFor(femi)).not.toHaveProperty("sharedProposal");
    // Not refused for an Originator: only the usual approval stands in the way.
    expect(await send(femiWork.workItemId, femi)).toMatchObject({ code: "delivery_not_ready" });
    const refused = await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("auctioneer_proposal_no_originator");
  });

  it("works as before when the salesperson is not on this Proposal", async () => {
    await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([femi]);
    const femiWork = await captures(femi, ["1"]);
    expect(await rowFor(femi)).not.toHaveProperty("sharedProposal");
    expect(await send(femiWork.workItemId, femi)).toMatchObject({ code: "delivery_not_ready" });
    const refused = await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("auctioneer_proposal_originator_not_assigned");
  });

  it("does not offer Send to the Originator for a Lot Listing", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const claim = await integration.claimAuctioneerIncoming((await rowFor(femi)).cycleKey, femi, "lotListing");
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "report_created", linkedReportId: new mongoose.Types.ObjectId(), linkedReportModel: "LotListing" } });
    const row = await rowFor(femi);
    expect(row.sharedProposal).toMatchObject({ originator: { isMe: false } });
    expect(row.sharedProposal).not.toHaveProperty("canSendToOriginator");
  });

  it("lets someone finishing after the Originator sent send their own report", async () => {
    const originator = await createUser("Riley McChesney");
    const femi = await createUser("Femi John");
    pushedTo([originator, femi]);
    const own = await captures(originator, ["1"]);
    await AuctioneerWorkItem.updateOne({ _id: own.workItemId }, { $set: { status: "sent", "delivery.status": "sent" } });
    const femiWork = await captures(femi, ["2"]);

    const row = await rowFor(femi);
    expect(row).not.toHaveProperty("sharedProposal");
    expect(await send(femiWork.workItemId, femi)).toMatchObject({ code: "delivery_not_ready" });
    const refused = await request(app).post(`/api/auctioneer/work-items/${femiWork.workItemId}/send-to-originator`).set(bearer(femi));
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("auctioneer_proposal_originator_already_sent");
  });

  it("matches the salesperson by name exactly once, and never guesses between two accounts", async () => {
    await createUser("Riley McChesney");
    expect(await shared.resolveProposalOriginator("  riley   mcchesney ")).toMatchObject({ name: "Riley McChesney" });
    expect(await shared.resolveProposalOriginator("Riley")).toBeNull();
    await User.create({
      email: "second.riley@example.test", username: "Riley  McChesney", password: "Password123!", authProvider: "email", isVerified: true,
    });
    shared.clearSharedProposalCachesForTests();
    expect(await shared.resolveProposalOriginator("Riley McChesney")).toBeNull();
  });
});

beforeAll(async () => {
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
  process.env.AUCTIONEER2_API_KEY = "test-secret";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  process.env.REPORT_QUEUE_BACKEND = "mongo";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: AssetReport } = await import("../src/models/asset.model.js"));
  ({ default: ReportJob } = await import("../src/models/reportJob.model.js"));
  ({ default: AuctioneerWorkItem } = await import("../src/models/auctioneerWorkItem.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  shared = await import("../src/service/auctioneerSharedProposalService.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([AuctioneerWorkItem.createIndexes(), AssetReport.syncIndexes(), ReportJob.syncIndexes()]);
  vi.clearAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  shared.clearSharedProposalCachesForTests();
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listIncomingTasks.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getContractLots.mockResolvedValue([]);
  upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: false, items: [] }));
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  process.env.AUCTIONEER2_API_BASE_URL = originalEnv.baseUrl;
  process.env.AUCTIONEER2_API_KEY = originalEnv.apiKey;
  process.env.AUCTIONEER2_FEATURE_ENABLED = originalEnv.enabled;
  process.env.DEVICE_APPROVAL_ENFORCEMENT = originalEnv.deviceApproval;
  if (originalEnv.queue === undefined) delete process.env.REPORT_QUEUE_BACKEND;
  else process.env.REPORT_QUEUE_BACKEND = originalEnv.queue;
});
