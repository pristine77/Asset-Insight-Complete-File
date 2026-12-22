/**
 * Hand an Auctioneer 2.0 lot's work from one Asset Insight user to another
 * when the office reassigns it (owner, 2026-12-03, for a user off sick:
 * "Auctioneer 2.0 gives a lot to someone else, Asset Insight releases the
 * first person's lock and closes their draft for that lot. It tells them
 * 'This lot was reassigned to …'. The draft's photos are handed to the new
 * person.").
 *
 * WHAT HAD GONE WRONG WITHOUT IT. Whoever opens a lot claims it: an
 * AuctioneerWorkItem with claimedBy = them, one per lot (its cycleKey is
 * unique). Auctioneer 2.0 could move the lot to someone else, but the claim
 * stayed with the first person, so the new holder saw it as "claimed" and
 * could not open it, while the first person's phone kept the lot and its
 * draft. Only the claimer could release a claim, and only by deleting it,
 * which would have lost the draft's link to the lot.
 *
 * WHAT THIS DOES. Auctioneer 2.0 now records each change of hands and says so
 * on both sides (its server/assetInsightReassignment.ts): the new holder's
 * Incoming names who the lot came from, and GET /tasks/reassigned lists the
 * lots taken from a user. The Incoming read turns either into a candidate
 * (auctioneer2IntegrationService.settleAuctioneerReassignments) and this
 * service, for each:
 *   1. moves the claim itself to the new holder — the SAME work item, so the
 *      draft's formData.auctioneerWorkItemId still names it and the report
 *      the new holder sends is the lot's one report (clientSubmissionId is
 *      per lot, not per user);
 *   2. moves the first person's server drafts for it to the new holder, with
 *      every photo already saved online (the media stay where they are in R2;
 *      only the owner changes);
 *   3. tells both of them, once each.
 * The first person's phone then finds the draft gone: its next save is refused
 * with "This lot was reassigned to …" (findAuctioneerHandOverAwayFrom).
 *
 * A WHOLE PROPOSAL (owner, 2026-12-08, contract 826105). A Proposal pushed to
 * one person is claimed as one work item for the whole contract. When the
 * office takes that person off and gives the Proposal to someone else, the
 * same hand-over moves it (subject "contract"): auctioneer2IntegrationService
 * (settleMovedProposals) makes the candidate only once Auctioneer 2.0 no
 * longer lists the Proposal for the first person, so a Proposal the office
 * shared by ADDING someone is never taken from whoever is working it.
 *
 * WHAT IT LEAVES ALONE. A claim that has gone further than a draft — a report
 * created or being sent, a "Create Lot & Continue" in flight, a Re-Open
 * capture, a Proposal list — is kept by its user: that work reaches Auctioneer
 * 2.0 as it is. Photos that never left the first phone (offline captures) cannot
 * be handed over; the notices count them.
 *
 * Every step is safe to repeat. The record (models/auctioneerReassignment.model.ts)
 * is created before the claim moves and finished after the notices, so a
 * hand-over cut off half way is completed by the next read.
 */
import { Types } from "mongoose";

import AuctioneerReassignment, {
  type AuctioneerReassignmentSubject,
  type IAuctioneerReassignment,
} from "../models/auctioneerReassignment.model.js";
import AuctioneerWorkItem from "../models/auctioneerWorkItem.model.js";
import ReportDraft from "../models/reportDraft.model.js";
import User from "../models/user.model.js";
import { auctioneer2ActiveContractKey } from "../utils/auctioneer2WorkItemKeys.js";
import { isAssignedLotCapture } from "./auctioneerContractCloseService.js";
import { notifyUser } from "./notificationService.js";

/** One lot (or Proposal) Auctioneer 2.0 says has changed hands, as an Incoming read saw it. */
export type AuctioneerHandOverCandidate = {
  cycleKey: string;
  contractId: string;
  contractNo?: string;
  /** "contract" for a whole Proposal; a lot when omitted. */
  subject?: AuctioneerReassignmentSubject;
  /** The lot's id; blank for a Proposal contract. */
  lotId: string;
  lotNumber?: string;
  /** Who holds the lot in Auctioneer 2.0 now. */
  toUserId: string;
  /** Their name as Auctioneer 2.0 gave it, when it did. */
  toUserName?: string;
  /**
   * Only hand over THIS user's claim (the first holder's own read). Omitted on
   * the new holder's read: whoever's claim it is, Auctioneer 2.0 has moved the
   * lot on from them, possibly through more than one person.
   */
  fromUserId?: string;
  reassignedAt?: Date;
  trigger: "new_holder" | "first_holder";
};

export type AuctioneerHandOverOutcome = {
  cycleKey: string;
  outcome: "handed_over" | "resumed" | "nothing" | "kept" | "unavailable";
  fromUserId?: string;
  reason?: string;
};

/** The draft-preview fields reset on a moved draft (see moveDraftsForHandOver). */
const DRAFT_PREVIEW_FIELDS = [
  "previewReportId",
  "previewJobId",
  "previewRequestedRevision",
  "previewProcessedRevision",
  "previewError",
  "previewRequestedAt",
  "previewReadyAt",
] as const;

const isObjectId = (value: unknown): value is string =>
  typeof value === "string" && Types.ObjectId.isValid(value) && /^[a-f0-9]{24}$/i.test(value);

const sameId = (left: unknown, right: unknown) =>
  String(left ?? "").trim().toLowerCase() === String(right ?? "").trim().toLowerCase();

/**
 * Why a claim cannot be handed over, or null when it can. Only a claim that
 * is still a draft moves: anything further is real work under way from the
 * first person's account and reaches Auctioneer 2.0 as it is.
 */
export function auctioneerClaimHandOverRefusal(workItem: {
  status?: string;
  linkedReportId?: unknown;
  queuedContinuation?: unknown;
  contractAccessRevision?: unknown;
  snapshot?: { tasks?: unknown[] } | null;
  sharedProposal?: unknown;
  proposalList?: unknown;
  activeContractKey?: unknown;
  delivery?: { status?: string } | null;
}): string | null {
  if (workItem.status !== "claimed" || workItem.linkedReportId) return "its report was already sent from their phone";
  if (workItem.delivery?.status && workItem.delivery.status !== "not_ready") return "its report is on its way to Auctioneer";
  if (workItem.queuedContinuation) return "a Create Lot & Continue is still uploading from their phone";
  // A lot the office assigned names its opening too since 2026-12-22, and still moves.
  if (workItem.contractAccessRevision !== undefined && workItem.contractAccessRevision !== null && !isAssignedLotCapture(workItem)) return "it is a Re-Open capture";
  if (workItem.proposalList) return "it is a Proposal list";
  if (typeof workItem.activeContractKey !== "string" || !workItem.activeContractKey) return "it is already closed";
  return null;
}

/** "1 photo" / "3 photos". */
export function photoCount(count: number): string {
  return `${count} photo${count === 1 ? "" : "s"}`;
}

/**
 * A manifest entry the new holder's phone can restore: its bytes are in R2 and
 * the upload was confirmed at its full size. This mirrors the app's
 * isVerifiedDraftMedia (assetinsight-app/src/services/cloudDraftRestore.ts);
 * the app derives the photo's URL from r2Key + uploadedAt, as
 * draftMediaClientValue does here.
 */
export function isHandOverReadyMedia(item: any): boolean {
  if (!item || typeof item.r2Key !== "string" || !item.r2Key.trim()) return false;
  const uploadedAt = item.uploadedAt instanceof Date ? item.uploadedAt.getTime() : Date.parse(String(item.uploadedAt ?? ""));
  const verifiedSize = Number(item.verifiedSize);
  return Number.isFinite(uploadedAt) &&
    Number.isFinite(verifiedSize) && verifiedSize > 0 &&
    !(Number(item.size) > 0 && verifiedSize !== Number(item.size));
}

const finiteOr = (value: unknown, fallback: number) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};

/**
 * The draft as the new holder receives it: only the photos and videos that
 * reached R2. The app refuses to open a cloud draft if ANY entry lacks a
 * verified upload, or if a lot's photos have a gap in their positions, so the
 * entries that never left the first phone are taken out and each lot's
 * remaining photos close up in their saved order. The cover photo stays the
 * same photo; if it is one that was left behind, the lot's first photo
 * becomes the cover (coverIndex counts main photos, then extra photos).
 *
 * Pure, so the rules are pinned without a database.
 */
export function handOverDraftManifest(media: unknown, lots: unknown): {
  media: any[];
  lots: any[];
  handedOver: number;
  leftOnDevice: number;
  /** True when media or lots differ from what was stored. */
  changed: boolean;
} {
  const entries = Array.isArray(media) ? media : [];
  const savedLots = Array.isArray(lots) ? lots : [];
  const groupKey = (item: any) => JSON.stringify([String(item?.lotId ?? ""), String(item?.slot ?? "")]);
  const byPosition = (a: any, b: any) =>
    finiteOr(a?.index, 0) - finiteOr(b?.index, 0) ||
    finiteOr(a?.originalOrder, Number.MAX_SAFE_INTEGER) - finiteOr(b?.originalOrder, Number.MAX_SAFE_INTEGER);

  // Each lot slot's entries in saved position order, before and after the trim.
  const groups = new Map<string, any[]>();
  for (const item of entries) {
    const key = groupKey(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const newIndex = new Map<any, number>();
  let changed = false;
  for (const group of groups.values()) {
    group.sort(byPosition);
    let next = 0;
    for (const item of group) {
      if (!isHandOverReadyMedia(item)) continue;
      if (finiteOr(item.index, -1) !== next) changed = true;
      newIndex.set(item, next);
      next += 1;
    }
  }
  const kept = entries.filter((item) => newIndex.has(item));
  const leftOnDevice = entries.length - kept.length;
  if (leftOnDevice > 0) changed = true;
  const nextMedia = kept.map((item) => ({ ...item, index: newIndex.get(item)! }));

  const photosOf = (lotId: string, keptOnly: boolean) =>
    (["main", "extra"] as const).flatMap((slot) =>
      (groups.get(JSON.stringify([lotId, slot])) ?? []).filter((item) => !keptOnly || newIndex.has(item))
    );
  const nextLots = savedLots.map((lot: any) => {
    if (!lot || typeof lot !== "object" || !Number.isInteger(lot.coverIndex) || lot.coverIndex < 0) return lot;
    const lotId = String(lot.id ?? "");
    const cover = photosOf(lotId, false)[lot.coverIndex];
    const keptPhotos = photosOf(lotId, true);
    const position = cover ? keptPhotos.indexOf(cover) : -1;
    const coverIndex = position >= 0 ? position : 0;
    if (coverIndex === lot.coverIndex) return lot;
    changed = true;
    return { ...lot, coverIndex };
  });

  return { media: nextMedia, lots: nextLots, handedOver: kept.length, leftOnDevice, changed };
}

/**
 * The two notices. The first person's reads "This lot was reassigned to …",
 * the owner's own words; the new holder's says where the work is. A whole
 * Proposal (subject "contract") is named by its contract number instead.
 */
export function auctioneerHandOverNotices(input: {
  subject?: AuctioneerReassignmentSubject;
  lotNumber?: string;
  contractNo?: string;
  fromName: string;
  toName: string;
  draftCount: number;
  mediaHandedOver: number;
  mediaLeftOnDevice: number;
}): { first: { title: string; body: string }; next: { title: string; body: string } } {
  const wholeContract = input.subject === "contract";
  const lot = wholeContract
    ? input.contractNo ? `Contract ${input.contractNo}` : "A contract"
    : input.lotNumber ? `Lot ${input.lotNumber}` : "A lot";
  const contract = wholeContract ? "" : input.contractNo ? ` (contract ${input.contractNo})` : "";
  const thisWork = wholeContract
    ? input.contractNo ? `Contract ${input.contractNo}` : "This contract"
    : `This lot${contract}`;
  const handed = input.draftCount === 0
    ? ""
    : input.mediaHandedOver > 0
      ? ` Your draft and its ${photoCount(input.mediaHandedOver)} went to them.`
      : " Your draft went to them.";
  const left = input.mediaLeftOnDevice > 0
    ? ` ${photoCount(input.mediaLeftOnDevice)} never uploaded from your phone stayed on it.`
    : "";
  // The app carries on a started capture from Drafts (Continue); opening the
  // lot from Incoming starts a fresh one, for the new holder as for anyone.
  const received = input.draftCount === 0
    ? " Nothing had been captured on it yet."
    : input.mediaHandedOver > 0
      ? ` Their draft and ${photoCount(input.mediaHandedOver)} came with it: open Drafts and tap Continue to carry on.`
      : " Their draft came with it: open Drafts and tap Continue to carry on.";
  return {
    first: { title: `${lot} reassigned`, body: `${thisWork} was reassigned to ${input.toName}.${handed}${left}` },
    next: { title: `${lot} reassigned to you`, body: `${thisWork} was reassigned to you from ${input.fromName}.${received}` },
  };
}

async function userNames(ids: string[]): Promise<Map<string, string>> {
  const users = await User.find({ _id: { $in: ids.filter(isObjectId) } }).select("username email").lean();
  return new Map(users.map((user: any) => [String(user._id).toLowerCase(), String(user.username || user.email || "").trim()]));
}

/** Matches a stored counter that is still `value`; 0 also matches a draft saved before the field existed. */
const sameCounter = (field: "revision" | "mediaRevision", value: unknown) =>
  Number(value) > 0 ? { [field]: Number(value) } : { [field]: { $in: [0, null] } };

/** A save from the first phone between our read and our write: read again and redo the trim. */
const DRAFT_MOVE_ATTEMPTS = 5;

/**
 * Step 2: the first person's drafts for this work item become the new
 * holder's, trimmed to what the new holder's phone can open
 * (handOverDraftManifest). Photos saved online keep their R2 keys (which name
 * the first person only as a path, never checked against the owner); photos
 * that never uploaded are counted as left behind.
 *
 * The write only lands on the version it was worked out from (revision and
 * mediaRevision both unchanged), so an autosave or upload confirmation from
 * the first phone just before the move is never overwritten; mediaRevision
 * then advances, like any other change to the manifest.
 *
 * A draft preview is the first person's report (promotion checks the report's
 * owner), so a moved draft's preview is reset: the new holder makes their own.
 * Left with the first person: a Smart Upload draft (its upload session is a web
 * upload of theirs, not a phone capture) and an old local-only draft (its
 * photos exist only on the phone that made it; the app no longer makes these).
 */
async function moveDraftsForHandOver(record: IAuctioneerReassignment) {
  const fields = "_id type clientDraftId storageMode media lots revision mediaRevision";
  const movable = {
    user: record.fromUser,
    "formData.auctioneerWorkItemId": String(record.workItem),
    promotedAt: null,
    promotionToken: null,
    submissionStatus: { $ne: "processing" },
    storageMode: { $nin: ["smart_upload", "local_media"] },
  };
  const drafts = await ReportDraft.find(movable).select(fields).lean();
  let pending = false;
  for (const listed of drafts as any[]) {
    let draft: any = listed;
    for (let attempt = 0; draft && attempt < DRAFT_MOVE_ATTEMPTS; attempt += 1) {
      const handOver = handOverDraftManifest(draft.media, draft.lots);
      let matched = false;
      try {
        const result = await ReportDraft.updateOne(
          {
            ...movable,
            _id: draft._id,
            ...sameCounter("revision", draft.revision),
            ...sameCounter("mediaRevision", draft.mediaRevision),
          },
          {
            $set: {
              user: record.toUser,
              previewStatus: "idle",
              auctioneerHandOver: {
                reassignmentId: record._id,
                mediaHandedOver: handOver.handedOver,
                mediaLeftOnDevice: handOver.leftOnDevice,
              },
              ...(handOver.changed ? { media: handOver.media, lots: handOver.lots } : {}),
            },
            $unset: Object.fromEntries(DRAFT_PREVIEW_FIELDS.map((field) => [field, 1])),
            ...(handOver.changed ? { $inc: { mediaRevision: 1 } } : {}),
          }
        );
        matched = result.matchedCount === 1;
      } catch (error: any) {
        // Keep the original and leave this handoff pending if the recipient
        // already has a draft with the same client identity.
        if (error?.code === 11000) {
          console.warn("[AuctioneerReassignment] draft not moved: the new holder has the same draft id", { draftId: String(draft._id) });
          pending = true;
          break;
        }
        throw error;
      }
      if (matched) break;
      // Changed under us, already moved, or promoted: read it again (null ends it).
      draft = await ReportDraft.findOne({ ...movable, _id: draft._id }).select(fields).lean();
      if (draft && attempt === DRAFT_MOVE_ATTEMPTS - 1) {
        pending = true;
        console.warn("[AuctioneerReassignment] draft kept changing; the next Incoming read moves it", { draftId: String(draft._id) });
      }
    }
  }
  return !pending;
}

/**
 * Steps 2 and 3, for a record whose claim has moved. Repeatable: drafts
 * already moved are not found again, and the notices have fixed ids.
 */
async function completeHandOver(record: IAuctioneerReassignment): Promise<boolean> {
  if (!await moveDraftsForHandOver(record)) return false;
  const moved = await ReportDraft.find({ user: record.toUser, "auctioneerHandOver.reassignmentId": record._id })
    .select("_id type clientDraftId +auctioneerHandOver").lean();
  // Recover results persisted with the ownership write, including writes
  // from an interrupted or concurrent request for this same handoff.
  const audited = await AuctioneerReassignment.findOneAndUpdate(
    { _id: record._id, status: "moving" },
    {
      $addToSet: {
        draftIds: { $each: moved.map((draft) => draft._id) },
        clientDrafts: { $each: moved.map(({ type, clientDraftId }) => ({ type, clientDraftId })) },
      },
      $max: {
        mediaHandedOver: moved.reduce((count, draft) => count + (draft.auctioneerHandOver?.mediaHandedOver ?? 0), 0),
        mediaLeftOnDevice: moved.reduce((count, draft) => count + (draft.auctioneerHandOver?.mediaLeftOnDevice ?? 0), 0),
      },
    },
    { returnDocument: "after" },
  );
  if (!audited) return true;

  const notices = auctioneerHandOverNotices({
    subject: record.subject,
    lotNumber: record.lotNumber,
    contractNo: record.contractNo,
    fromName: record.fromUserName || "another user",
    toName: record.toUserName || "another user",
    draftCount: audited.draftIds.length,
    mediaHandedOver: audited.mediaHandedOver,
    mediaLeftOnDevice: audited.mediaLeftOnDevice,
  });
  const data = {
    workItemId: String(record.workItem),
    cycleKey: record.cycleKey,
    contractId: record.contractId,
    lotId: record.lotId || "",
    lotNumber: record.lotNumber || "",
    subject: record.subject || "lot",
  };
  await notifyUser({
    userId: String(record.fromUser),
    category: "report",
    type: "auctioneer_lot_reassigned",
    ...notices.first,
    data,
    notificationId: String(record.fromNoticeId),
  });
  await notifyUser({
    userId: String(record.toUser),
    category: "report",
    type: "auctioneer_lot_received",
    ...notices.next,
    data,
    notificationId: String(record.toNoticeId),
  });
  await AuctioneerReassignment.updateOne({ _id: record._id, status: "moving" }, { $set: { status: "done", completedAt: new Date() } });
  return true;
}

/** Finish any hand-over to this holder that a cut-off run left at "moving". */
async function resumeHandOversTo(workItem: { _id: Types.ObjectId; auctioneerReassignedAt?: Date }, toUserId: string) {
  const pending = await AuctioneerReassignment.find({
    workItem: workItem._id,
    toUser: toUserId,
    status: "moving",
    reassignedAt: workItem.auctioneerReassignedAt ?? null,
  });
  const completed = [];
  for (const record of pending) {
    if (!await completeHandOver(record)) return { done: false, completed };
    completed.push(String(record.fromUser));
  }
  return { done: true, completed };
}

async function handOverOne(candidate: AuctioneerHandOverCandidate): Promise<AuctioneerHandOverOutcome> {
  const base = { cycleKey: candidate.cycleKey };
  if (!isObjectId(candidate.toUserId) || (candidate.fromUserId && !isObjectId(candidate.fromUserId))) {
    return { ...base, outcome: "nothing", reason: "not an Asset Insight user id" };
  }
  const workItem: any = await AuctioneerWorkItem.findOne({ cycleKey: candidate.cycleKey })
    .select("+queuedContinuation")
    .lean();
  if (!workItem || !sameId(workItem.contract?.id, candidate.contractId)) return { ...base, outcome: "nothing" };
  const holderId = String(workItem.claimedBy);
  const reassignedAt = candidate.reassignedAt;
  const eventTime = reassignedAt?.getTime();
  const previousReassignment = workItem.auctioneerReassignedAt as Date | undefined;
  const claimIdentity = {
    _id: workItem._id,
    claimedBy: holderId,
    claimedAt: new Date(workItem.claimedAt),
    auctioneerReassignedAt: previousReassignment ?? null,
  };
  const isNewEvent = eventTime !== undefined && Number.isFinite(eventTime) &&
    (!previousReassignment || eventTime > previousReassignment.getTime());

  if (sameId(holderId, candidate.toUserId)) {
    const resumed = await resumeHandOversTo(workItem, holderId);
    if (resumed.done && isNewEvent) {
      // A lot can leave this holder and return between reads. Record the
      // newer authority even if Asset Insight never saw the intermediate owner.
      await AuctioneerWorkItem.updateOne(claimIdentity, { $set: { auctioneerReassignedAt: reassignedAt } });
    }
    return { ...base, outcome: resumed.completed.length ? "resumed" : "nothing", fromUserId: resumed.completed[0] };
  }
  if (candidate.fromUserId && !sameId(holderId, candidate.fromUserId)) return { ...base, outcome: "nothing" };
  if (!isNewEvent) return { ...base, outcome: "nothing" };

  const refusal = auctioneerClaimHandOverRefusal(workItem);
  if (refusal) return { ...base, outcome: "kept", fromUserId: holderId, reason: refusal };

  const assignable = await User.exists({ _id: candidate.toUserId, role: "user", isVerified: true, isBlocked: { $ne: true } });
  if (!assignable) return { ...base, outcome: "unavailable", fromUserId: holderId, reason: "the new holder cannot use Asset Insight" };

  // Finish bringing the draft to the current holder before giving the lot to
  // a third person; a pending A-to-B draft would otherwise be missed by B-to-C.
  const prior = await resumeHandOversTo(workItem, holderId);
  if (!prior.done) return { ...base, outcome: "nothing", fromUserId: holderId, reason: "previous hand-off has a pending draft" };

  const names = await userNames([holderId, candidate.toUserId]);
  const handOverKey = `${String(workItem._id)}:${holderId.toLowerCase()}:${candidate.toUserId.toLowerCase()}:${claimIdentity.claimedAt.getTime()}:${eventTime}`;
  await AuctioneerReassignment.init();
  let record = await AuctioneerReassignment.findOneAndUpdate(
    { handOverKey },
    {
      $setOnInsert: {
        handOverKey,
        workItem: workItem._id,
        cycleKey: candidate.cycleKey,
        contractId: candidate.contractId,
        contractNo: candidate.contractNo || workItem.contract?.contractNo,
        ...(candidate.subject === "contract" ? { subject: "contract" } : {}),
        lotId: candidate.lotId,
        lotNumber: candidate.lotNumber,
        fromUser: new Types.ObjectId(holderId),
        fromUserName: names.get(holderId.toLowerCase()) || undefined,
        toUser: new Types.ObjectId(candidate.toUserId),
        toUserName: candidate.toUserName?.trim() || names.get(candidate.toUserId.toLowerCase()) || undefined,
        reassignedAt,
        trigger: candidate.trigger,
        status: "moving",
        fromNoticeId: new Types.ObjectId(),
        toNoticeId: new Types.ObjectId(),
      },
    },
    { upsert: true, returnDocument: "after" }
  );
  if (!record || record.status === "done") return { ...base, outcome: "nothing" };
  if (record.status === "raced") {
    // A temporary active-key conflict can clear without changing the source
    // claim. Reuse the original receipt and notice IDs on a later attempt.
    const restarted = await AuctioneerReassignment.findOneAndUpdate(
      { _id: record._id, status: { $in: ["moving", "raced"] } },
      { $set: { status: "moving" } },
      { returnDocument: "after" },
    );
    if (!restarted) return { ...base, outcome: "nothing" };
    record = restarted;
  }

  // Step 1: the claim. Compare-and-set on exactly the state read above, so a
  // report created on the first phone a moment ago is never taken from them.
  // claimedBy, assignmentUserId and claimedAt are immutable to ordinary
  // writes; this is the one deliberate move (overwriteImmutable).
  try {
    const moved = await AuctioneerWorkItem.updateOne(
      {
        ...claimIdentity,
        status: "claimed",
        linkedReportId: null,
        queuedContinuation: null,
        contractAccessRevision: workItem.contractAccessRevision ?? null,
        proposalList: null,
        activeContractKey: workItem.activeContractKey,
        "delivery.status": { $in: ["not_ready", null] },
      },
      {
        $set: {
          claimedBy: new Types.ObjectId(candidate.toUserId),
          assignmentUserId: new Types.ObjectId(candidate.toUserId),
          activeContractKey: auctioneer2ActiveContractKey(candidate.contractId, candidate.toUserId, candidate.cycleKey),
          claimedAt: new Date(),
          auctioneerReassignedAt: reassignedAt,
        },
        // An opening belongs to one person; the new holder's is found when they send.
        $unset: { contractAccessRevision: 1 },
      },
      { overwriteImmutable: true }
    );
    if (moved.modifiedCount !== 1) {
      const now = await AuctioneerWorkItem.findById(workItem._id).select("claimedBy auctioneerReassignedAt").lean();
      if (!now || !sameId(now.claimedBy, candidate.toUserId) || now.auctioneerReassignedAt?.getTime() !== eventTime) {
        await AuctioneerReassignment.updateOne({ _id: record._id, status: "moving" }, { $set: { status: "raced" } });
        return { ...base, outcome: "nothing", fromUserId: holderId, reason: "the claim changed while it was being handed over" };
      }
    }
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    await AuctioneerReassignment.updateOne({ _id: record._id, status: "moving" }, { $set: { status: "raced" } });
    return { ...base, outcome: "kept", fromUserId: holderId, reason: "the new holder already has this lot open as other work" };
  }

  await completeHandOver(record);
  return { ...base, outcome: "handed_over", fromUserId: holderId };
}

/**
 * Hand over every candidate's lot. One lot's failure never stops the rest,
 * and never fails the Incoming read that asked: it is logged and tried again
 * on the next read. Returns each outcome and the users whose Incoming changed.
 */
export async function handOverReassignedAuctioneerLots(candidates: AuctioneerHandOverCandidate[]) {
  const outcomes: AuctioneerHandOverOutcome[] = [];
  const affectedUserIds = new Set<string>();
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const key = `${candidate.cycleKey}:${candidate.toUserId}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const outcome = await handOverOne(candidate);
      outcomes.push(outcome);
      if (outcome.outcome === "handed_over" || outcome.outcome === "resumed") {
        affectedUserIds.add(candidate.toUserId);
        if (outcome.fromUserId) affectedUserIds.add(outcome.fromUserId);
      }
    } catch (error) {
      console.error("[AuctioneerReassignment] hand-over failed; it is tried again on the next Incoming read", {
        cycleKey: candidate.cycleKey,
        lotId: candidate.lotId,
        error,
      });
      outcomes.push({ cycleKey: candidate.cycleKey, outcome: "nothing", reason: "failed" });
    }
  }
  return { outcomes, affectedUserIds: [...affectedUserIds] };
}

/**
 * Has this user's work on this item been handed to someone else, who still
 * has it? Asked when their phone saves a draft or sends a report for it, so
 * the refusal can say "This lot was reassigned to …". Null when not, including
 * when the lot has since come back to them.
 */
export async function findAuctioneerHandOverAwayFrom(
  userId: string,
  input: { workItemId?: unknown; clientDraftId?: unknown; draftType?: unknown }
): Promise<{ toUserName: string; lotNumber?: string; workItemId: string; subject: AuctioneerReassignmentSubject } | null> {
  if (!isObjectId(userId)) return null;
  const workItemId = typeof input.workItemId === "string" ? input.workItemId.trim() : "";
  const clientDraftId = typeof input.clientDraftId === "string" ? input.clientDraftId.trim() : "";
  const identities = [];
  if (isObjectId(workItemId)) identities.push({ workItem: new Types.ObjectId(workItemId) });
  if (clientDraftId && (input.draftType === "asset" || input.draftType === "lotListing")) {
    identities.push({ clientDrafts: { $elemMatch: { clientDraftId, type: input.draftType } } });
  }
  if (identities.length === 0) return null;
  const record = await AuctioneerReassignment.findOne({
    fromUser: new Types.ObjectId(userId), $or: identities, status: { $in: ["moving", "done"] },
  })
    .sort({ createdAt: -1 })
    .select("workItem toUser toUserName lotNumber subject")
    .lean();
  if (!record) return null;
  const current: any = await AuctioneerWorkItem.findById(record.workItem).select("claimedBy").lean();
  if (!current || sameId(current.claimedBy, userId)) return null;
  const currentHolder = String(current.claimedBy);
  const name = sameId(record.toUser, currentHolder) ? record.toUserName : (await userNames([currentHolder])).get(currentHolder.toLowerCase());
  return {
    toUserName: name || "another user",
    lotNumber: record.lotNumber,
    workItemId: String(record.workItem),
    subject: record.subject === "contract" ? "contract" : "lot",
  };
}

/**
 * The refusal a phone sees for work handed on, as a code and the owner's
 * words. The code keeps its name for a whole Proposal too: the phone already
 * knows it and shows the message as it is.
 */
export const AUCTIONEER_LOT_REASSIGNED = "AUCTIONEER_LOT_REASSIGNED";
export function auctioneerLotReassignedMessage(
  toUserName: string,
  subject: AuctioneerReassignmentSubject = "lot"
): string {
  return `This ${subject === "contract" ? "contract" : "lot"} was reassigned to ${toUserName}. Refresh Incoming to see your current assignments.`;
}
