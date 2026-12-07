/**
 * An Auctioneer 2.0 lot reassigned from one Asset Insight user to another
 * (owner, 2026-12-03: "Auctioneer 2.0 gives a lot to someone else, Asset
 * Insight releases the first person's lock and closes their draft for that
 * lot. It tells them 'This lot was reassigned to …'. The draft's photos are
 * handed to the new person.").
 *
 * Ann opens a lot and starts a draft; the office gives the lot to Bob. Either
 * person's Incoming read hands Ann's claim, draft and saved photos to Bob,
 * tells both of them, and Ann's phone is refused from then on with the
 * owner's words. See src/service/auctioneerReassignmentService.ts.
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
    // Incoming also reads Salvage Appraisals (2026-12-03); none here.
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
let AuctioneerContractClose: typeof import("../src/models/auctioneerContractClose.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");
let reportLink: typeof import("../src/service/auctioneerReportLinkService.js");
let handOver: typeof import("../src/service/auctioneerReassignmentService.js");

const originalEnv = {
  baseUrl: process.env.AUCTIONEER2_API_BASE_URL,
  apiKey: process.env.AUCTIONEER2_API_KEY,
  enabled: process.env.AUCTIONEER2_FEATURE_ENABLED,
  deviceApproval: process.env.DEVICE_APPROVAL_ENFORCEMENT,
};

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

/** Auctioneer 2.0's Incoming task for lot-1, as given to `userId`, optionally from someone. */
const firstReassignment = "2026-12-03T15:00:00.000Z";
const nextReassignment = "2026-12-03T15:01:00.000Z";

function lotTask(userId: string, reassignedFrom?: string, at = firstReassignment) {
  return {
    id: "task-1",
    assignedTo: userId,
    contractNumber: "C-100",
    ...(reassignedFrom ? { reassignedFrom: { userId: reassignedFrom, at } } : { reassignedFrom: null }),
    lot: { id: "lot-1", contractId: "contract-1", eventId: "event-1", lotNumber: "0412", description: "Excavator", status: "OpToDo" },
    submission: { id: "submission-1" },
    services: [],
    photos: [],
  };
}

/** A photo whose upload was confirmed at full size, as the app's restore requires. */
const uploaded = (ann: string, clientFileId: string, index: number) => ({
  clientFileId, lotId: "lot-a", slot: "main", index, name: `${clientFileId}.jpg`, mimeType: "image/jpeg",
  size: 1000, verifiedSize: 1000, uploadedAt: new Date("2026-12-03T15:00:00Z"),
  r2Key: `report-drafts/${ann}/x/${clientFileId}.jpg`, r2Bucket: "asset-insight-test",
});

/**
 * Ann opens lot-1 and saves a draft with three photos: the first and third
 * online, the second still on her phone. Her cover is the third.
 */
async function annStartsTheLot(ann: string) {
  upstream.listIncomingTasks.mockResolvedValue([lotTask(ann)]);
  const [incoming] = await integration.listAuctioneerIncoming(true, ann);
  const claim = await integration.claimAuctioneerIncoming(incoming.cycleKey, ann, "asset");
  const draft = await ReportDraft.create({
    user: ann,
    clientDraftId: "ann-phone-draft-1",
    type: "asset",
    storageMode: "r2_media",
    contractNo: "C-100",
    formData: { contractNo: "C-100", auctioneerWorkItemId: claim.workItemId },
    lots: [{ id: "lot-a", coverIndex: 2 }],
    media: [
      uploaded(ann, "photo-1", 0),
      { clientFileId: "photo-2", lotId: "lot-a", slot: "main", index: 1, name: "side.jpg", mimeType: "image/jpeg", size: 1000 },
      uploaded(ann, "photo-3", 2),
    ],
    previewStatus: "ready",
    previewReportId: new mongoose.Types.ObjectId(),
    previewJobId: "ann-preview-job",
  });
  return { claim, draft, cycleKey: incoming.cycleKey };
}

describe("a lot reassigned in Auctioneer 2.0", () => {
  it("the new holder's Incoming read hands over the claim, the draft and its saved photos, and tells both", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim, draft, cycleKey } = await annStartsTheLot(ann);

    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    const rows = await integration.listAuctioneerIncoming(true, bob);

    // 1. The SAME work item is now Bob's, under Bob's active key.
    const workItem: any = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(String(workItem.claimedBy)).toBe(bob);
    expect(String(workItem.assignmentUserId)).toBe(bob);
    expect(workItem.activeContractKey).toBe(auctioneer2ActiveContractKey("contract-1", bob, cycleKey));
    expect(workItem.status).toBe("claimed");
    expect(rows.find((row: any) => row.cycleKey === cycleKey)).toBeTruthy();
    // ...and opening it gives Bob that work item, so the moved draft still names it.
    expect((await integration.claimAuctioneerIncoming(cycleKey, bob, "asset")).workItemId).toBe(claim.workItemId);

    // 2. The draft is Bob's with the photos that reached the cloud, closed up
    //    in order so his phone can open it; the cover is still the same photo.
    //    Ann's preview is not carried.
    const moved: any = await ReportDraft.findById(draft._id).select("+mediaRevision").lean();
    expect(String(moved.user)).toBe(bob);
    expect(moved.media.map((item: any) => [item.clientFileId, item.index])).toEqual([["photo-1", 0], ["photo-3", 1]]);
    expect(moved.media[1].r2Key).toBe(`report-drafts/${ann}/x/photo-3.jpg`);
    expect(moved.lots[0].coverIndex).toBe(1);
    expect(moved.mediaRevision).toBe(1);
    expect(moved.previewStatus).toBe("idle");
    expect(moved.previewReportId).toBeUndefined();

    // 3. One record, done, with what went and what stayed on Ann's phone.
    const records = await AuctioneerReassignment.find().lean();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ status: "done", trigger: "new_holder", mediaHandedOver: 2, mediaLeftOnDevice: 1, lotNumber: "0412" });

    // 4. Both told, once each, in the owner's words.
    expect(upstream.notify).toHaveBeenCalledTimes(2);
    expect(upstream.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: ann,
      type: "auctioneer_lot_reassigned",
      title: "Lot 0412 reassigned",
      body: "This lot (contract C-100) was reassigned to Bob. Your draft and its 2 photos went to them. 1 photo never uploaded from your phone stayed on it.",
    }));
    expect(upstream.notify).toHaveBeenCalledWith(expect.objectContaining({
      userId: bob,
      type: "auctioneer_lot_received",
      body: "This lot (contract C-100) was reassigned to you from Ann. Their draft and 2 photos came with it: open Drafts and tap Continue to carry on.",
    }));

    // Another read changes nothing and tells nobody again.
    await integration.listAuctioneerIncoming(true, bob);
    expect(upstream.notify).toHaveBeenCalledTimes(2);
    expect(await AuctioneerReassignment.countDocuments()).toBe(1);
  });

  it("an upload Ann's phone confirms just before the move goes to Bob too, never lost to a stale copy", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { draft } = await annStartsTheLot(ann);

    // Between the hand-over's read and its write, Ann's second photo finishes
    // uploading (the manifest changes and its mediaRevision advances).
    const original = ReportDraft.updateOne.bind(ReportDraft);
    const spy = vi.spyOn(ReportDraft, "updateOne").mockImplementationOnce(async (...args: any[]) => {
      await ReportDraft.collection.updateOne({ _id: draft._id }, {
        $set: { "media.1": uploaded(ann, "photo-2", 1) },
        $inc: { mediaRevision: 1 },
      });
      return (original as any)(...args);
    });
    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);
    spy.mockRestore();

    const moved: any = await ReportDraft.findById(draft._id).lean();
    expect(String(moved.user)).toBe(bob);
    expect(moved.media.map((item: any) => [item.clientFileId, item.index])).toEqual([["photo-1", 0], ["photo-2", 1], ["photo-3", 2]]);
    expect(moved.lots[0].coverIndex).toBe(2);
    expect(await AuctioneerReassignment.findOne().lean()).toMatchObject({ mediaHandedOver: 3, mediaLeftOnDevice: 0 });
  });

  it("refuses Ann's late autosave and send with 'This lot was reassigned to …'", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim } = await annStartsTheLot(ann);
    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);

    const save = await request(app).post("/api/report-drafts").set(bearer(ann)).send({
      clientDraftId: "ann-phone-draft-1",
      type: "asset",
      storageMode: "r2_media",
      revision: 3,
      formData: { contractNo: "C-100", auctioneerWorkItemId: claim.workItemId },
      lots: [],
    });
    expect(save.status).toBe(409);
    expect(save.body).toMatchObject({ code: "AUCTIONEER_LOT_REASSIGNED", toUserName: "Bob" });
    expect(save.body.message).toMatch(/^This lot was reassigned to Bob\./);
    // No second draft was quietly made for Ann.
    expect(await ReportDraft.countDocuments({ user: ann })).toBe(0);

    const setupUrl = `/api/auctioneer/work-items/${claim.workItemId}/setup`;
    const formerSetup = await request(app).get(setupUrl).set(bearer(ann));
    expect(formerSetup.status).toBe(409);
    expect(formerSetup.body).toMatchObject({ code: "AUCTIONEER_LOT_REASSIGNED" });
    expect(formerSetup.body.message).toMatch(/^This lot was reassigned to Bob\./);

    const unrelated = await createUser("Unrelated");
    const unrelatedSetup = await request(app).get(setupUrl).set(bearer(unrelated._id));
    expect(unrelatedSetup.status).toBe(404);
    expect(unrelatedSetup.body).toMatchObject({ code: "work_item_not_found" });

    await expect(reportLink.resolveAuctioneerReportContext({
      details: { auctioneer_work_item_id: claim.workItemId },
      userId: ann,
      reportType: "asset",
    })).rejects.toMatchObject({ statusCode: 409, code: "AUCTIONEER_LOT_REASSIGNED" });

    // Bob's own saves are untouched.
    const bobSave = await request(app).post("/api/report-drafts").set(bearer(bob)).send({
      clientDraftId: "bob-phone-draft-1",
      type: "asset",
      storageMode: "r2_media",
      revision: 0,
      formData: { contractNo: "C-100", auctioneerWorkItemId: claim.workItemId },
      lots: [],
    });
    expect(bobSave.status).toBe(200);
  });

  it("Ann's own read hands it over even before Bob looks, using the name Auctioneer gave", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim } = await annStartsTheLot(ann);

    upstream.listIncomingTasks.mockResolvedValue([]);
    upstream.listReassignedAwayTasks.mockResolvedValue([
      { lotId: "lot-1", contractId: "contract-1", lotNumber: "0412", reassignedAt: "2026-12-03T15:00:00.000Z", toUserId: bob, toUserName: "Bob Field", currentHolderId: bob },
    ]);
    const rows = await integration.listAuctioneerIncoming(true, ann);

    expect(upstream.listReassignedAwayTasks).toHaveBeenCalledWith(ann);
    expect(rows).toHaveLength(0);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean() as any).claimedBy)).toBe(bob);
    expect(await AuctioneerReassignment.findOne().lean()).toMatchObject({ trigger: "first_holder", toUserName: "Bob Field" });
    expect(upstream.notify).toHaveBeenCalledWith(expect.objectContaining({ userId: ann, body: expect.stringMatching(/^This lot \(contract C-100\) was reassigned to Bob Field\./) }));
  });

  it("refreshes a cached reassignment hint before allowing it to change ownership", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim, draft } = await annStartsTheLot(ann);
    await User.updateOne({ _id: bob }, { $set: { isBlocked: true } });
    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);
    await User.updateOne({ _id: bob }, { $set: { isBlocked: false } });

    upstream.listIncomingTasks.mockClear();
    upstream.listIncomingTasks.mockResolvedValue([]);
    await integration.listAuctioneerIncoming(false, bob);
    expect(upstream.listIncomingTasks).toHaveBeenCalledTimes(1);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())?.claimedBy)).toBe(ann);
    expect(String((await ReportDraft.findById(draft._id).lean())?.user)).toBe(ann);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
  });

  it("does not take a current holder's authority from an older recipient's event", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const carol = String((await createUser("Carol"))._id);
    const { claim } = await annStartsTheLot(ann);
    upstream.listIncomingTasks.mockResolvedValue([]);
    upstream.listReassignedAwayTasks.mockResolvedValue([
      { lotId: "lot-1", contractId: "contract-1", reassignedAt: firstReassignment, toUserId: bob, currentHolderId: carol },
    ]);
    await integration.listAuctioneerIncoming(true, ann);
    expect(upstream.listReassignedAwayTasks).toHaveBeenCalledWith(ann);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean())?.claimedBy)).toBe(ann);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
  });

  it("does not ask Auctioneer about a user who holds no draft claim, and survives an Auctioneer without the endpoint", async () => {
    const ann = String((await createUser("Ann"))._id);
    upstream.listIncomingTasks.mockResolvedValue([]);
    await integration.listAuctioneerIncoming(true, ann);
    expect(upstream.listReassignedAwayTasks).not.toHaveBeenCalled();

    await annStartsTheLot(ann);
    upstream.listReassignedAwayTasks.mockRejectedValue(new Auctioneer2ClientError("Not found", { statusCode: 502, code: "auctioneer2_not_found" }));
    const rows = await integration.listAuctioneerIncoming(true, ann);
    expect(rows).toHaveLength(1);
  });

  it("leaves a claim whose report was already created with its user", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim } = await annStartsTheLot(ann);
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { status: "report_created", linkedReportModel: "AssetReport", linkedReportId: new mongoose.Types.ObjectId() } });

    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean() as any).claimedBy)).toBe(ann);
    expect(await AuctioneerReassignment.countDocuments()).toBe(0);
    expect(upstream.notify).not.toHaveBeenCalled();
  });

  it("finishes a hand-over that was cut off after the claim moved", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim, draft, cycleKey } = await annStartsTheLot(ann);
    // As if the process stopped between step 1 and step 2.
    await AuctioneerReassignment.create({
      handOverKey: "cut-off", workItem: claim.workItemId, cycleKey, contractId: "contract-1", lotId: "lot-1", lotNumber: "0412",
      fromUser: ann, fromUserName: "Ann", toUser: bob, toUserName: "Bob", trigger: "new_holder", status: "moving",
      fromNoticeId: new mongoose.Types.ObjectId(), toNoticeId: new mongoose.Types.ObjectId(),
    });
    await AuctioneerWorkItem.updateOne({ _id: claim.workItemId }, { $set: { claimedBy: bob, assignmentUserId: bob } }, { overwriteImmutable: true });

    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);
    expect(String((await ReportDraft.findById(draft._id).lean() as any).user)).toBe(bob);
    expect(await AuctioneerReassignment.findOne({ handOverKey: "cut-off" }).lean()).toMatchObject({ status: "done" });
    expect(upstream.notify).toHaveBeenCalledTimes(2);
  });

  it("a lot handed back is Ann's again, and her saves are accepted", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { claim } = await annStartsTheLot(ann);
    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);

    upstream.listIncomingTasks.mockResolvedValue([lotTask(ann, bob, nextReassignment)]);
    await integration.listAuctioneerIncoming(true, ann);
    expect(String((await AuctioneerWorkItem.findById(claim.workItemId).lean() as any).claimedBy)).toBe(ann);
    expect(await handOver.findAuctioneerHandOverAwayFrom(ann, { workItemId: claim.workItemId })).toBeNull();
    expect(await handOver.findAuctioneerHandOverAwayFrom(bob, { workItemId: claim.workItemId })).toMatchObject({ toUserName: "Ann" });
  });

  it("finishes a pending draft before a second handoff and ignores an older provider event", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const carol = String((await createUser("Carol"))._id);
    const { claim, draft, cycleKey } = await annStartsTheLot(ann);
    const candidate = (toUserId: string, time: string) => ({
      cycleKey, contractId: "contract-1", lotId: "lot-1", toUserId,
      reassignedAt: new Date(time), trigger: "new_holder" as const,
    });

    // Simulate the draft changing on each bounded update attempt after the
    // work item's claim has already moved.
    const original = ReportDraft.updateOne.bind(ReportDraft);
    const conflicts = vi.spyOn(ReportDraft, "updateOne").mockImplementation(((filter: any, update: any, options: any) =>
      original({ ...filter, revision: -1 }, update, options)
    ) as any);
    try {
      await handOver.handOverReassignedAuctioneerLots([candidate(bob, firstReassignment)]);
    } finally {
      conflicts.mockRestore();
    }
    expect(await AuctioneerReassignment.findOne().lean()).toMatchObject({ status: "moving" });
    expect(String((await ReportDraft.findById(draft._id).lean())?.user)).toBe(ann);
    expect(upstream.notify).not.toHaveBeenCalled();

    await handOver.handOverReassignedAuctioneerLots([candidate(carol, nextReassignment)]);
    await handOver.handOverReassignedAuctioneerLots([candidate(bob, firstReassignment)]);
    const work = await AuctioneerWorkItem.findById(claim.workItemId).lean();
    expect(String(work?.claimedBy)).toBe(carol);
    expect(work?.auctioneerReassignedAt?.toISOString()).toBe(nextReassignment);
    const finalDraft = await ReportDraft.findById(draft._id).lean();
    expect(String(finalDraft?.user)).toBe(carol);
    expect(finalDraft?.media.map(({ clientFileId }) => clientFileId)).toEqual(["photo-1", "photo-3"]);
    expect(await AuctioneerReassignment.countDocuments({ status: "done" })).toBe(2);
    expect(await handOver.findAuctioneerHandOverAwayFrom(ann, { workItemId: claim.workItemId })).toMatchObject({ toUserName: "Carol" });
  });

  it("retains a promotion acquired between the handoff read and the draft write", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { draft } = await annStartsTheLot(ann);
    const original = ReportDraft.updateOne.bind(ReportDraft);
    const promote = vi.spyOn(ReportDraft, "updateOne").mockImplementationOnce((async (...args: any[]) => {
      await ReportDraft.collection.updateOne({ _id: draft._id }, { $set: { promotionToken: "promotion-in-progress" } });
      return original(...args as [any, any]);
    }) as any);
    try {
      upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
      await integration.listAuctioneerIncoming(true, bob);
    } finally {
      promote.mockRestore();
    }
    const retained = await ReportDraft.findById(draft._id).lean();
    expect(String(retained?.user)).toBe(ann);
    expect(retained?.promotionToken).toBe("promotion-in-progress");
    expect(retained?.media).toHaveLength(3);
  });

  it("recovers the exact notice counts after the draft moved but recording the result failed", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    const { draft } = await annStartsTheLot(ann);
    const original = AuctioneerReassignment.findOneAndUpdate.bind(AuctioneerReassignment);
    const failedAudit = vi.spyOn(AuctioneerReassignment, "findOneAndUpdate").mockImplementation(((filter: any, update: any, options: any) => {
      if (filter.status === "moving") throw new Error("Simulated audit interruption");
      return original(filter, update, options);
    }) as any);
    try {
      upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
      await integration.listAuctioneerIncoming(true, bob);
    } finally {
      failedAudit.mockRestore();
    }
    expect(String((await ReportDraft.findById(draft._id).lean())?.user)).toBe(bob);
    expect(await AuctioneerReassignment.findOne().lean()).toMatchObject({ status: "moving" });
    expect(upstream.notify).not.toHaveBeenCalled();

    await integration.listAuctioneerIncoming(true, bob);
    expect(await AuctioneerReassignment.findOne().lean()).toMatchObject({ status: "done", mediaHandedOver: 2, mediaLeftOnDevice: 1 });
    expect(await handOver.findAuctioneerHandOverAwayFrom(ann, { clientDraftId: "ann-phone-draft-1", draftType: "asset" })).toMatchObject({ toUserName: "Bob" });
    expect(await handOver.findAuctioneerHandOverAwayFrom(ann, { clientDraftId: "ann-phone-draft-1", draftType: "lotListing" })).toBeNull();
    expect(upstream.notify).toHaveBeenCalledTimes(2);
  });
});

describe("what the new holder's phone receives", () => {
  const ok = (clientFileId: string, slot: string, index: number, lotId = "a") => ({
    clientFileId, lotId, slot, index, size: 10, verifiedSize: 10, uploadedAt: "2026-12-03T15:00:00Z", r2Key: `k/${clientFileId}`,
  });
  const onPhone = (clientFileId: string, slot: string, index: number, lotId = "a") => ({ clientFileId, lotId, slot, index, size: 10 });

  it("changes nothing when every photo reached the cloud", () => {
    const media = [ok("m0", "main", 0), ok("e0", "extra", 0), ok("v0", "video", 0)];
    const lots = [{ id: "a", coverIndex: 1 }];
    const result = handOver.handOverDraftManifest(media, lots);
    expect(result).toMatchObject({ handedOver: 3, leftOnDevice: 0, changed: false });
    expect(result.lots[0]).toBe(lots[0]);
  });

  it("drops what never uploaded, closes each slot's gaps and keeps the same cover photo", () => {
    const media = [
      ok("m0", "main", 0), onPhone("m1", "main", 1), ok("m2", "main", 2),
      onPhone("e0", "extra", 0), ok("e1", "extra", 1),
      ok("b0", "main", 0, "b"),
    ];
    // Lot a's cover is e1: photo 4 of main(3) + extra(2). Lot b is untouched.
    const result = handOver.handOverDraftManifest(media, [{ id: "a", coverIndex: 4 }, { id: "b", coverIndex: 0 }]);
    expect(result.media.map((item: any) => [item.clientFileId, item.slot, item.index]))
      .toEqual([["m0", "main", 0], ["m2", "main", 1], ["e1", "extra", 0], ["b0", "main", 0]]);
    expect(result.lots.map((lot: any) => lot.coverIndex)).toEqual([2, 0]);
    expect(result).toMatchObject({ handedOver: 4, leftOnDevice: 2, changed: true });
  });

  it("makes the first photo the cover when the cover stayed on the phone", () => {
    const result = handOver.handOverDraftManifest(
      [ok("m0", "main", 0), onPhone("m1", "main", 1)], [{ id: "a", coverIndex: 1 }]);
    expect(result.lots[0].coverIndex).toBe(0);
  });

  it("treats an upload that is short, unconfirmed or keyless as still on the phone", () => {
    expect(handOver.isHandOverReadyMedia(ok("x", "main", 0))).toBe(true);
    expect(handOver.isHandOverReadyMedia({ ...ok("x", "main", 0), verifiedSize: 7 })).toBe(false);
    expect(handOver.isHandOverReadyMedia({ ...ok("x", "main", 0), uploadedAt: undefined })).toBe(false);
    expect(handOver.isHandOverReadyMedia({ ...ok("x", "main", 0), r2Key: "" })).toBe(false);
    expect(handOver.isHandOverReadyMedia({ ...ok("x", "main", 0), uploadedAt: new Date("2026-12-03T15:00:00Z") })).toBe(true);
  });
});

describe("the notices", () => {
  it("say what went, and nothing about photos when there were none", () => {
    expect(handOver.auctioneerHandOverNotices({ lotNumber: "7", fromName: "Ann", toName: "Bob", draftCount: 0, mediaHandedOver: 0, mediaLeftOnDevice: 0 })).toEqual({
      first: { title: "Lot 7 reassigned", body: "This lot was reassigned to Bob." },
      next: { title: "Lot 7 reassigned to you", body: "This lot was reassigned to you from Ann. Nothing had been captured on it yet." },
    });
    expect(handOver.auctioneerHandOverNotices({ fromName: "Ann", toName: "Bob", draftCount: 1, mediaHandedOver: 3, mediaLeftOnDevice: 0 }).first.body)
      .toBe("This lot was reassigned to Bob. Your draft and its 3 photos went to them.");
  });

  it("keeps a claim that has gone past a draft", () => {
    expect(handOver.auctioneerClaimHandOverRefusal({ status: "claimed", activeContractKey: "k" })).toBeNull();
    expect(handOver.auctioneerClaimHandOverRefusal({ status: "report_created", activeContractKey: "k" })).toMatch(/already sent/);
    expect(handOver.auctioneerClaimHandOverRefusal({ status: "claimed", activeContractKey: "k", queuedContinuation: {} })).toMatch(/Continue/);
    expect(handOver.auctioneerClaimHandOverRefusal({ status: "claimed", activeContractKey: "k", contractAccessRevision: 2 })).toMatch(/Re-Open/);
    expect(handOver.auctioneerClaimHandOverRefusal({ status: "claimed", activeContractKey: "k", proposalList: { items: [] } })).toMatch(/Proposal/);
  });
});

/*
  Incoming took 8–15 s against Auctioneer 2.0's 15-second limit and users saw
  "Auctioneer 2.0 did not respond before the timeout" (2026-12-07). These pin
  the reads that no longer wait on each other or repeat.
*/
describe("how much an Incoming load asks Auctioneer 2.0", () => {
  it("asks for the contracts, the tasks and the lots taken away at the same time", async () => {
    const ann = String((await createUser("Ann"))._id);
    await annStartsTheLot(ann);
    let releaseContracts!: (value: unknown[]) => void;
    upstream.listIncomingContracts.mockImplementationOnce(() => new Promise((resolve) => { releaseContracts = resolve; }));
    upstream.listIncomingTasks.mockClear();
    upstream.listIncomingTasks.mockResolvedValue([lotTask(ann)]);

    const reading = integration.listAuctioneerIncoming(true, ann);
    // The contracts have not answered, and the other two were already asked.
    await vi.waitFor(() => {
      expect(upstream.listIncomingTasks).toHaveBeenCalledTimes(1);
      expect(upstream.listReassignedAwayTasks).toHaveBeenCalledWith(ann);
    });
    releaseContracts([]);
    expect(await reading).toHaveLength(1);
  });

  it("reads the tasks afresh only while a reassigned lot still has a hand-over to do", async () => {
    const ann = String((await createUser("Ann"))._id);
    const bob = String((await createUser("Bob"))._id);
    await annStartsTheLot(ann);
    upstream.listIncomingTasks.mockResolvedValue([lotTask(bob, ann)]);
    await integration.listAuctioneerIncoming(true, bob);
    expect(await AuctioneerReassignment.countDocuments()).toBe(1);

    // Auctioneer 2.0 keeps the reassignedFrom note on Bob's task; the hand-over
    // is done, so the cached tasks serve the next loads and the count.
    upstream.listIncomingTasks.mockClear();
    await integration.listAuctioneerIncoming(false, bob);
    await integration.getAuctioneerIncomingSummary(bob);
    expect(upstream.listIncomingTasks).not.toHaveBeenCalled();
    expect(await AuctioneerReassignment.countDocuments()).toBe(1);
  });

  it("builds the list once when the page asks for the list and its count together", async () => {
    const ann = String((await createUser("Ann"))._id);
    upstream.listIncomingTasks.mockResolvedValue([lotTask(ann)]);
    const builds = vi.spyOn(AuctioneerContractClose, "find");
    try {
      const alone = await integration.listAuctioneerIncoming(false, ann);
      const perList = builds.mock.calls.length;
      expect(perList).toBeGreaterThan(0);

      integration.clearAuctioneer2IncomingCacheForTests();
      builds.mockClear();
      const [rows, summary] = await Promise.all([
        integration.listAuctioneerIncoming(false, ann),
        integration.getAuctioneerIncomingSummary(ann),
      ]);
      expect(builds.mock.calls.length).toBe(perList);
      expect(rows).toEqual(alone);
      expect(summary.availableCount).toBe(1);

      // Refresh is never served from a list already being built.
      builds.mockClear();
      await Promise.all([integration.listAuctioneerIncoming(true, ann), integration.listAuctioneerIncoming(true, ann)]);
      expect(builds.mock.calls.length).toBe(perList * 2);
    } finally {
      builds.mockRestore();
    }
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
  ({ default: AuctioneerContractClose } = await import("../src/models/auctioneerContractClose.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  reportLink = await import("../src/service/auctioneerReportLinkService.js");
  handOver = await import("../src/service/auctioneerReassignmentService.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([AuctioneerWorkItem.createIndexes(), AuctioneerReassignment.createIndexes(), ReportDraft.createIndexes()]);
  vi.clearAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listReassignedAwayTasks.mockResolvedValue([]);
  upstream.getLot.mockResolvedValue({ rowGuid: "lot-1", contractId: "contract-1", lotNumber: "0412" });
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
