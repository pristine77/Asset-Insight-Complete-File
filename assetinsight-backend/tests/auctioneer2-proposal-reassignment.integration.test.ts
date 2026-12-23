/**
 * A Proposal the office moves from one person to another (owner, 2026-12-08,
 * contract 826105): Breanna pushed the Proposal to Shane, Shane opened it, and
 * she then took Shane off and gave it to Tanner. Tanner saw "Capture in
 * progress … not available to open" because the claim stayed Shane's.
 *
 * The office ADDING someone (shared) and REPLACING someone (moved) look alike
 * from the new person's side, so the difference is Auctioneer 2.0's own list
 * for the person holding the claim: still listed, they keep it; no longer
 * listed, the claim, the draft and its saved photos move to the new person.
 * See settleMovedProposals in src/service/auctioneer2IntegrationService.ts.
 *
 * Since 2026-12-11 (contract 826182) everyone a Proposal is pushed to claims
 * their own, so a person added while another is still on it is no longer
 * locked out: they find it available (auctioneer2-shared-proposal tests).
 */
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Auctioneer2ClientError } from "../src/service/auctioneer2Client.js";
import { auctioneer2ActiveContractKey } from "../src/utils/auctioneer2WorkItemKeys.js";

const upstream = vi.hoisted(() => ({
  listIncomingContracts: vi.fn(),
  listIncomingTasks: vi.fn(),
  listReassignedAwayTasks: vi.fn(),
  getContractLots: vi.fn(),
  getLot: vi.fn(),
  getContractScheduleAItems: vi.fn(),
  notify: vi.fn(async () => undefined),
}));

vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/service/auctioneer2Client.js")>();
  return {
    ...actual,
    listIncomingContracts: upstream.listIncomingContracts,
    listIncomingTasks: upstream.listIncomingTasks,
    listReassignedAwayTasks: upstream.listReassignedAwayTasks,
    getContractLots: upstream.getContractLots,
    getLot: upstream.getLot,
    getContractScheduleAItems: upstream.getContractScheduleAItems,
    listSalvageAppraisals: async () => [],
  };
});
vi.mock("../src/service/notificationService.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/service/notificationService.js")>()),
  notifyUser: upstream.notify,
}));

let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let AuctioneerWorkItem: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let AuctioneerReassignment: typeof import("../src/models/auctioneerReassignment.model.js")["default"];
let ReportDraft: typeof import("../src/models/reportDraft.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");

const originalEnv = {
  baseUrl: process.env.AUCTIONEER2_API_BASE_URL,
  apiKey: process.env.AUCTIONEER2_API_KEY,
  enabled: process.env.AUCTIONEER2_FEATURE_ENABLED,
  deviceApproval: process.env.DEVICE_APPROVAL_ENFORCEMENT,
};

const CONTRACT_ID = "contract-826105";

async function createUser(name: string) {
  return User.create({
    email: `${name.toLowerCase()}@example.test`,
    username: name,
    password: await bcrypt.hash("Password123!", 4),
    authProvider: "email",
    isVerified: true,
  });
}

const bearer = (id: unknown) => ({
  Authorization: `Bearer ${jwt.sign({ id: String(id), role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`,
});

/** Proposal 826105 as Auctioneer 2.0 lists it for its one Asset Insight user. */
function proposal(assigneeId: string, assigneeName: string) {
  return {
    id: CONTRACT_ID,
    contractNumber: "826105",
    customerName: "Ernst & Young Llp - Calgary",
    description: "Waiward Industrial",
    eventId: "event-826105",
    eventTitle: "Special Event - Unapplied Deductions Ontario",
    eventDate: "2026-12-15",
    hasScheduleA: false,
    hasUnknownLots: true,
    status: "ProposalInAssetInsight",
    assignedUserId: assigneeId,
    assignedUserName: assigneeName,
    assetInsightTaskCompleted: false,
  };
}

/** Who Auctioneer 2.0 gives the Proposal to now: each person's own list. */
function auctioneerLists(lists: Record<string, unknown[]>) {
  upstream.listIncomingContracts.mockImplementation(async (userId: string) => lists[userId] ?? []);
}

const readsFor = (userId: string) =>
  upstream.listIncomingContracts.mock.calls.filter(([asked]) => asked === userId).length;

/** Shane opens the Proposal from Incoming and starts a draft for it. */
async function shaneOpensTheProposal(shane: string) {
  auctioneerLists({ [shane]: [proposal(shane, "Shane Mooyman")] });
  const [incoming] = await integration.listAuctioneerIncoming(true, shane);
  const claim = await integration.claimAuctioneerIncoming(incoming.cycleKey, shane, "asset");
  const draft = await ReportDraft.create({
    user: shane,
    clientDraftId: "shane-phone-draft-1",
    type: "asset",
    storageMode: "r2_media",
    contractNo: "826105",
    formData: { contractNo: "826105", auctioneerWorkItemId: claim.workItemId },
    lots: [],
    media: [],
  });
  return { claim, draft, cycleKey: incoming.cycleKey };
}

describe("a Proposal moved to someone else in Auctioneer 2.0", () => {
  it("REPLACED: Tanner's Incoming read moves Shane's claim and draft to Tanner, and tells both", async () => {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const { claim, draft, cycleKey } = await shaneOpensTheProposal(shane);

    // Breanna takes Shane off and gives the Proposal to Tanner.
    auctioneerLists({ [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    const rows = await integration.listAuctioneerIncoming(true, tanner);

    // Tanner opens it as his own work: the SAME work item, under his key.
    const row: any = rows.find((item: any) => item.contractId === CONTRACT_ID);
    expect(row).toMatchObject({ status: "claimed", claimedByMe: true, workItemId: claim.workItemId });
    expect(row).not.toHaveProperty("heldBy");
    const workItem: any = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(String(workItem.claimedBy)).toBe(tanner);
    expect(String(workItem.assignmentUserId)).toBe(tanner);
    expect(workItem.activeContractKey).toBe(auctioneer2ActiveContractKey(CONTRACT_ID, tanner, cycleKey));
    expect((await integration.claimAuctioneerIncoming(cycleKey, tanner, "asset")).workItemId).toBe(claim.workItemId);

    // Shane's draft went with it.
    expect(String((await ReportDraft.findById(draft._id).lean())!.user)).toBe(tanner);

    // One record, for the whole contract.
    const records = await AuctioneerReassignment.find().lean();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: "done", subject: "contract", lotId: "", contractNo: "826105", toUserName: "Tanner Pitolay" });

    // Both told, once each, about the contract (not "a lot").
    expect(upstream.notify).toHaveBeenCalledTimes(2);
    expect(upstream.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: shane,
      title: "Contract 826105 reassigned",
      body: "Contract 826105 was reassigned to Tanner Pitolay. Your draft went to them.",
      data: expect.objectContaining({ subject: "contract", contractId: CONTRACT_ID }),
    }));
    expect(upstream.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: tanner,
      title: "Contract 826105 reassigned to you",
      body: "Contract 826105 was reassigned to you from Shane. Their draft came with it: open Drafts and tap Continue to carry on.",
    }));

    // Shane's phone, still saving the old draft, is told where it went.
    const save = await request(app).post("/api/report-drafts").set(bearer(shane)).send({
      clientDraftId: "shane-phone-draft-1",
      type: "asset",
      storageMode: "r2_media",
      revision: 3,
      formData: { contractNo: "826105", auctioneerWorkItemId: claim.workItemId },
      lots: [],
    });
    expect(save.status).toBe(409);
    expect(save.body).toMatchObject({ code: "AUCTIONEER_LOT_REASSIGNED", toUserName: "Tanner Pitolay" });
    expect(save.body.message).toMatch(/^This contract was reassigned to Tanner Pitolay\./);

    // Another read changes nothing and tells nobody again.
    await integration.listAuctioneerIncoming(true, tanner);
    expect(upstream.notify).toHaveBeenCalledTimes(2);
    expect(await AuctioneerReassignment.countDocuments()).toBe(1);
  });

  it("ADDED: while Shane is still on the Proposal he keeps his, and Tanner may claim his own", async () => {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const { claim } = await shaneOpensTheProposal(shane);

    // Breanna adds Tanner; Shane stays on it.
    auctioneerLists({
      [shane]: [proposal(shane, "Shane Mooyman")],
      [tanner]: [proposal(tanner, "Tanner Pitolay")],
    });
    const shaneReadsBefore = readsFor(shane);
    const [row] = await integration.listAuctioneerIncoming(true, tanner);

    expect(row).toMatchObject({ contractId: CONTRACT_ID, status: "available", claimedByMe: false });
    expect(row).not.toHaveProperty("heldBy");
    expect(row).not.toHaveProperty("claimedBy");
    expect(row).not.toHaveProperty("workItemId");
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(shane);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
    expect(upstream.notify).not.toHaveBeenCalled();

    // Auctioneer was asked once about Shane, and not again on every load while it is shared.
    const asked = readsFor(shane);
    expect(asked).toBe(shaneReadsBefore + 1);
    await integration.listAuctioneerIncoming(true, tanner);
    expect(readsFor(shane)).toBe(asked);

    // Shane's own Incoming is unchanged: still his to continue.
    const [shaneRow] = await integration.listAuctioneerIncoming(true, shane);
    expect(shaneRow).toMatchObject({ claimedByMe: true, workItemId: claim.workItemId });
    expect(shaneRow).not.toHaveProperty("heldBy");

    // Tanner claims his own; nothing of Shane's moves, now or on a later read.
    const tannerClaim = await integration.claimAuctioneerIncoming(row.cycleKey, tanner, "asset");
    expect(tannerClaim.workItemId).not.toBe(claim.workItemId);
    auctioneerLists({ [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    await integration.listAuctioneerIncoming(true, tanner);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(shane);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
  });

  /** The office replaced Shane with Tanner, so Shane's claim is now Tanner's. */
  async function movedFromShaneToTanner() {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const { claim, cycleKey } = await shaneOpensTheProposal(shane);
    auctioneerLists({ [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    await integration.listAuctioneerIncoming(true, tanner);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(tanner);
    return { shane, tanner, claim, cycleKey };
  }

  // Owner 2026-12-23: "I am unable to access this task assigned to multiple users".
  it("PUT BACK ON: Shane claims his own afresh, and Tanner keeps what moved to him", async () => {
    const { shane, tanner, claim, cycleKey } = await movedFromShaneToTanner();
    const both = {
      [shane]: [proposal(shane, "Shane Mooyman")],
      [tanner]: [proposal(tanner, "Tanner Pitolay")],
    };
    auctioneerLists(both);

    const [row]: any[] = await integration.listAuctioneerIncoming(true, shane);
    expect(row).toMatchObject({ contractId: CONTRACT_ID, status: "available", claimedByMe: false });
    expect(row).not.toHaveProperty("heldBy");
    expect(row.cycleKey).not.toBe(cycleKey);

    const again = await integration.claimAuctioneerIncoming(row.cycleKey, shane, "asset");
    expect(again.workItemId).not.toBe(claim.workItemId);
    expect(again.clientSubmissionId).not.toBe(claim.clientSubmissionId);
    // Opening it twice reaches the same work.
    expect((await integration.claimAuctioneerIncoming(row.cycleKey, shane, "asset")).workItemId).toBe(again.workItemId);

    // Each sees only their own, and nothing else moved.
    const [shaneRow] = await integration.listAuctioneerIncoming(true, shane);
    const [tannerRow] = await integration.listAuctioneerIncoming(true, tanner);
    expect(shaneRow).toMatchObject({ claimedByMe: true, workItemId: again.workItemId, cycleKey: row.cycleKey });
    expect(tannerRow).toMatchObject({ claimedByMe: true, workItemId: claim.workItemId });
    expect(await AuctioneerReassignment.countDocuments()).toBe(1);

    // His new draft saves; the draft that moved to Tanner is still Tanner's.
    const save = (clientDraftId: string, workItemId: string) =>
      request(app).post("/api/report-drafts").set(bearer(shane)).send({
        clientDraftId,
        type: "asset",
        storageMode: "r2_media",
        revision: 1,
        formData: { contractNo: "826105", auctioneerWorkItemId: workItemId },
        lots: [],
      });
    expect((await save("shane-phone-draft-2", again.workItemId)).status).toBeLessThan(300);
    expect((await save("shane-phone-draft-1", claim.workItemId)).status).toBe(409);
  });

  it("PUT BACK ON twice: each time he claims afresh", async () => {
    const { shane, tanner, cycleKey } = await movedFromShaneToTanner();
    const mike = String((await createUser("Mike"))._id);
    const tannerOn = { [tanner]: [proposal(tanner, "Tanner Pitolay")] };
    auctioneerLists({ ...tannerOn, [shane]: [proposal(shane, "Shane Mooyman")] });
    const [second] = await integration.listAuctioneerIncoming(true, shane);
    const secondClaim = await integration.claimAuctioneerIncoming(second.cycleKey, shane, "asset");

    // Taken off again, for Mike this time.
    auctioneerLists({ ...tannerOn, [mike]: [proposal(mike, "Mike Henry")] });
    await integration.listAuctioneerIncoming(true, mike);
    expect(String((await AuctioneerWorkItem.findById(secondClaim.workItemId).lean())!.claimedBy)).toBe(mike);

    auctioneerLists({ ...tannerOn, [mike]: [proposal(mike, "Mike Henry")], [shane]: [proposal(shane, "Shane Mooyman")] });
    const [third] = await integration.listAuctioneerIncoming(true, shane);
    expect(third).toMatchObject({ status: "available", claimedByMe: false });
    expect(new Set([cycleKey, second.cycleKey, third.cycleKey]).size).toBe(3);
    await expect(integration.claimAuctioneerIncoming(third.cycleKey, shane, "asset")).resolves.toMatchObject({ status: "claimed" });
  });

  it("PUT BACK ON after Tanner sent his report: Shane may still claim", async () => {
    const { shane, tanner, claim } = await movedFromShaneToTanner();
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "sent", "delivery.status": "sent" } });
    auctioneerLists({ [shane]: [proposal(shane, "Shane Mooyman")], [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    const [row] = await integration.listAuctioneerIncoming(true, shane);
    expect(row).toMatchObject({ status: "available", claimedByMe: false });
    const own = await integration.claimAuctioneerIncoming(row.cycleKey, shane, "asset");
    expect(own.workItemId).not.toBe(claim.workItemId);
  });

  it("a claim past the draft stage stays with Shane, without asking Auctioneer about him", async () => {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const { claim } = await shaneOpensTheProposal(shane);
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "report_created" } });

    auctioneerLists({ [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    const shaneReadsBefore = readsFor(shane);
    const [row] = await integration.listAuctioneerIncoming(true, tanner);

    expect(row).toMatchObject({ status: "available", claimedByMe: false });
    expect(row).not.toHaveProperty("heldBy");
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(shane);
    expect(readsFor(shane)).toBe(shaneReadsBefore);
    expect(upstream.notify).not.toHaveBeenCalled();
  });

  it("moves nothing when Auctioneer cannot say whether Shane is still on it, and moves it once it can", async () => {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const { claim } = await shaneOpensTheProposal(shane);

    upstream.listIncomingContracts.mockImplementation(async (userId: string) => {
      if (userId === shane) {
        throw new Auctioneer2ClientError("Auctioneer 2.0 timed out.", { statusCode: 504, code: "auctioneer2_timeout" });
      }
      return userId === tanner ? [proposal(tanner, "Tanner Pitolay")] : [];
    });
    const [notMoved] = await integration.listAuctioneerIncoming(true, tanner);
    expect(notMoved).toMatchObject({ status: "available", claimedByMe: false });
    expect(notMoved).not.toHaveProperty("heldBy");
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(shane);

    // The failure is not remembered: the next load asks again and moves it.
    auctioneerLists({ [tanner]: [proposal(tanner, "Tanner Pitolay")] });
    const [moved] = await integration.listAuctioneerIncoming(true, tanner);
    expect(moved).toMatchObject({ claimedByMe: true, workItemId: claim.workItemId });
  });

  it("moves nothing when Auctioneer's fresh list no longer gives the Proposal to Tanner", async () => {
    const shane = String((await createUser("Shane"))._id);
    const tanner = String((await createUser("Tanner"))._id);
    const mike = String((await createUser("Mike"))._id);
    const { claim } = await shaneOpensTheProposal(shane);

    // Tanner's list shows it as his, but by the confirming read it is Mike's.
    let tannerReads = 0;
    upstream.listIncomingContracts.mockImplementation(async (userId: string) => {
      if (userId === tanner) {
        tannerReads += 1;
        return tannerReads === 1 ? [proposal(tanner, "Tanner Pitolay")] : [proposal(mike, "Mike Henry")];
      }
      return userId === mike ? [proposal(mike, "Mike Henry")] : [];
    });
    await integration.listAuctioneerIncoming(true, tanner);

    expect(tannerReads).toBe(2);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())!.claimedBy)).toBe(shane);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
  });
});

beforeAll(async () => {
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
  process.env.AUCTIONEER2_API_KEY = "test-secret";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: AuctioneerWorkItem } = await import("../src/models/auctioneerWorkItem.model.js"));
  ({ default: AuctioneerReassignment } = await import("../src/models/auctioneerReassignment.model.js"));
  ({ default: ReportDraft } = await import("../src/models/reportDraft.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([AuctioneerWorkItem.createIndexes(), AuctioneerReassignment.createIndexes(), ReportDraft.createIndexes()]);
  vi.clearAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listIncomingTasks.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getLot.mockResolvedValue({ rowGuid: "lot-1", contractId: CONTRACT_ID });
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
});
