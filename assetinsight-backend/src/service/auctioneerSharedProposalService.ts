/*
   ── A PROPOSAL SHARED BY SEVERAL PEOPLE: THE ORIGINATOR (owner 2026-12-11) ──

   "We want everyone to be able to claim it, another person can still be added
   later and ... when everyone is done, they can send to the Originator. The
   originator is the salesman that is name is on the proposal. The originator
   can now merge together as 1 file."

   Owner's choices (2026-12-11):
     - The Originator is the salesperson named on the Proposal, when they are
       one of the people it was pushed to. Auctioneer 2.0 gives only the name
       (salespersonName), so it is matched to exactly one Asset Insight
       account by name, and Auctioneer must list the Proposal to that account.
       With no such person, everyone sends to Auctioneer 2.0 as before.
     - Only the merged report goes back to Auctioneer 2.0.
     - Only the merged report is approved: people send their preview.
     - "The Send to Originator button will only show when it is applicable."

   How it runs:
     1. Each person claims and captures their own (auctioneer2IntegrationService,
        sharedProposalCycleKey).
     2. A person whose own Asset report has been created sends it to the
        Originator (handOverToOriginator). Their work item records it
        (proposalHandover); nothing goes to Auctioneer and nothing is approved.
        Until the merged report is sent they may take it back.
     3. The Originator merges their own report, if they captured one, with
        every report currently sent to them (mergeReceivedForOriginator). The
        merged report becomes the one their work item sends; merging again
        later (someone added late) starts afresh from the same originals.
     4. The merged report is approved and released as usual, and the
        Originator sends it from Incoming: one review-items return under their
        own name. Sending a person's own report directly, or the Originator's
        before every report sent to them is merged, is refused
        (assertSharedProposalSendAllowed).
     5. After that delivery each person's work item is marked sent with it,
        and their part of the contract is closed in Auctioneer 2.0 for them
        (finishSharedProposalParts), so the Proposal can come back for review
        once the Originator closes theirs.

   This module never imports auctioneer2IntegrationService (that service
   imports this one). Its errors are Auctioneer2ClientError, which every
   Auctioneer route already maps to its status and code.
*/
import { createHash } from "node:crypto";
import { Types } from "mongoose";
import AuctioneerWorkItem from "../models/auctioneerWorkItem.model.js";
import AssetReport from "../models/asset.model.js";
import ReportJob from "../models/reportJob.model.js";
import User from "../models/user.model.js";
import {
  Auctioneer2ClientError,
  closeContractPartForUser,
  listIncomingContracts,
} from "./auctioneer2Client.js";
import {
  beginAuctioneerContractClose,
  confirmAuctioneerContractClose,
  withAuctioneerContractOperation,
} from "./auctioneerContractCloseService.js";
import { mergeAssetReports } from "./assetReportMergeService.js";

// auctioneerSalvageAppraisalService's SALVAGE_APPRAISAL_KIND, not imported to keep this module light.
const APPRAISAL_KIND = "salvageAppraisal";
const MERGEABLE_REPORT_STATUSES = ["preview", "declined", "pending_approval", "approved"];
const OPEN_DELIVERY_STATES = ["not_ready", "ready"];
const ORIGINATOR_LOOKUP_MS = 60_000;
const ORIGINATOR_ON_PROPOSAL_MS = 2 * 60_000;
/** How long an Incoming read waits to learn whether the Originator is on a Proposal. */
const ORIGINATOR_CHECK_WAIT_MS = 2_500;

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function sameId(first: unknown, second: unknown): boolean {
  const a = String((first as any)?._id ?? first ?? "").trim().toLowerCase();
  const b = String((second as any)?._id ?? second ?? "").trim().toLowerCase();
  return Boolean(a) && a === b;
}

function refused(message: string, code: string, statusCode = 409): Auctioneer2ClientError {
  return new Auctioneer2ClientError(message, { statusCode, code });
}

/** The one contract-wide key every Proposal claim used before 2026-12-11. */
export function proposalContractCycleKey(contractId: string): string {
  return stableHash(`${contractId}:proposal-contract`);
}

/**
 * A person's own claim on a whole-contract Proposal (owner 2026-12-11). Round
 * 0 is their first; later rounds are for someone put back on a Proposal after
 * their claim moved to another person (ownSharedProposalCycleKeys).
 */
export function sharedProposalCycleKey(contractId: string, userId: string, round = 0): string {
  return stableHash(`${contractId}:proposal-contract:${userId.trim().toLowerCase()}${round > 0 ? `:${round}` : ""}`);
}

/**
 * PUT BACK ON A PROPOSAL (owner 2026-12-23). When the office replaces someone,
 * their claim moves to the new person as it is, under the key it was made with
 * (settleMovedProposals). Put back on later, the first person's key then led to
 * the other person's work: "Claimed by <name>", and they could not claim.
 * Their key is the first of theirs that is not on someone else's work, so they
 * claim afresh and the other person keeps what they have.
 */
export async function ownSharedProposalCycleKeys(
  contractIds: readonly string[],
  userId: string
): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  if (!contractIds.length) return keys;
  const handedOn = await AuctioneerWorkItem.find({
    "contract.id": { $in: [...contractIds] },
    sharedProposal: true,
    claimedBy: { $ne: new Types.ObjectId(userId) },
  }).select("cycleKey").lean();
  const taken = new Set(handedOn.map((workItem) => String(workItem.cycleKey)));
  for (const contractId of contractIds) {
    let round = 0;
    while (taken.has(sharedProposalCycleKey(contractId, userId, round))) round += 1;
    keys.set(contractId, sharedProposalCycleKey(contractId, userId, round));
  }
  return keys;
}

/** A whole-contract Proposal claim, older (one per contract) or one person's own. */
export function isProposalContractWorkItem(workItem: {
  cycleKey?: unknown;
  contract?: { id?: unknown };
  sharedProposal?: unknown;
  proposalList?: unknown;
  kind?: unknown;
}): boolean {
  if (workItem.proposalList || workItem.kind === APPRAISAL_KIND) return false;
  return workItem.sharedProposal === true ||
    String(workItem.cycleKey || "") === proposalContractCycleKey(String(workItem.contract?.id || ""));
}

/** A name as compared with another: case, spacing and Unicode form ignored. */
export function personNameKey(value: unknown): string {
  return String(value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export type ProposalOriginator = { userId: string; name: string };

const originatorLookups = new Map<string, { value: ProposalOriginator | null; expiresAt: number }>();

/**
 * The Asset Insight account named like the Proposal's salesperson: exactly
 * one active user, or nobody. Two accounts with the same name are nobody,
 * never a guess.
 */
export async function resolveProposalOriginator(salespersonName: unknown): Promise<ProposalOriginator | null> {
  const key = personNameKey(salespersonName);
  if (!key) return null;
  const now = Date.now();
  const cached = originatorLookups.get(key);
  if (cached && cached.expiresAt > now) return cached.value;
  const words = key.split(" ").map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const matches = await User.find({
    username: { $regex: `^\\s*${words.join("\\s+")}\\s*$`, $options: "i" },
    role: "user",
    isVerified: true,
    isBlocked: { $ne: true },
    isReviewAccount: { $ne: true },
  })
    .select("_id username")
    .limit(2)
    .lean();
  const exact = matches.filter((user: any) => personNameKey(user.username) === key);
  const value = exact.length === 1
    ? { userId: String((exact[0] as any)._id), name: String((exact[0] as any).username).trim() }
    : null;
  originatorLookups.set(key, { value, expiresAt: now + ORIGINATOR_LOOKUP_MS });
  return value;
}

const originatorOnProposal = new Map<string, { value: boolean; expiresAt: number }>();
const originatorChecks = new Map<string, Promise<boolean>>();
const CONTRACT_ID_KEYS = ["id", "_id", "contractId", "contract_id", "contractGuid", "contract_guid", "uuid"];

function recordContractId(record: Record<string, unknown>): string {
  for (const key of CONTRACT_ID_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/**
 * Is the Proposal pushed to the Originator? Their own claim on it says yes
 * at once; otherwise Auctioneer 2.0's list for them is asked, and a yes or
 * no is remembered for two minutes. With strict, a failed read throws;
 * without it, it answers undefined (not known).
 */
export async function isOriginatorOnProposal(
  contractId: string,
  originatorId: string,
  options: { strict?: boolean; cachedOnly?: boolean } = {}
): Promise<boolean | undefined> {
  const claimed = await AuctioneerWorkItem.exists({
    "contract.id": contractId,
    claimedBy: new Types.ObjectId(originatorId),
    proposalList: { $exists: false },
    kind: { $ne: APPRAISAL_KIND },
  });
  if (claimed) return true;
  const key = `${contractId}\u0000${originatorId.toLowerCase()}`;
  const now = Date.now();
  const cached = originatorOnProposal.get(key);
  if (!options.strict && cached && cached.expiresAt > now) return cached.value;
  // Auctioneer 2.0 is slow right now (Incoming shows its last good read): not asked.
  if (options.cachedOnly) return undefined;
  let check = originatorChecks.get(key);
  if (!check || options.strict) {
    const started: Promise<boolean> = listIncomingContracts(originatorId, false)
      .then((records) => records.some((record) => recordContractId(record) === contractId))
      .then((value) => {
        originatorOnProposal.set(key, { value, expiresAt: Date.now() + ORIGINATOR_ON_PROPOSAL_MS });
        return value;
      })
      .finally(() => {
        if (originatorChecks.get(key) === started) originatorChecks.delete(key);
      });
    originatorChecks.set(key, started);
    check = started;
  }
  if (options.strict) {
    try {
      return await check;
    } catch {
      throw refused(
        "Auctioneer 2.0 could not be asked whether the Originator is on this Proposal. Try again in a moment.",
        "auctioneer_originator_check_failed",
        503
      );
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([
    check.catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), ORIGINATOR_CHECK_WAIT_MS);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
  return answer;
}

export function clearSharedProposalCachesForTests() {
  originatorLookups.clear();
  originatorOnProposal.clear();
  originatorChecks.clear();
}

/**
 * The Originator has not sent this Proposal on yet, so they can still merge
 * what is sent to them. Once their report is on its way to Auctioneer 2.0, or
 * there, with no capture of theirs still open, someone who finishes later
 * sends their own report as before rather than waiting on a merge that
 * cannot happen.
 */
async function originatorStillMerging(contractId: string, originatorId: string): Promise<boolean> {
  const theirs = await AuctioneerWorkItem.find({
    "contract.id": contractId,
    claimedBy: new Types.ObjectId(originatorId),
    proposalList: { $exists: false },
    kind: { $ne: APPRAISAL_KIND },
  }).select("status delivery.status").lean();
  if (!theirs.length) return true;
  return theirs.some((item: any) => ["claimed", "report_created"].includes(String(item.status)) &&
    !["queued", "sending", "sent"].includes(String(item.delivery?.status)));
}

/** The Proposal's Originator when they are on it and still merging; null otherwise. Never throws for a slow read. */
async function activeOriginator(contractId: string, salespersonName: unknown, strict = false) {
  const originator = await resolveProposalOriginator(salespersonName);
  if (!originator) return null;
  const onIt = await isOriginatorOnProposal(contractId, originator.userId, { strict });
  // Not known in time: treated as on it; the hand-over itself asks strictly.
  if (onIt === false) return null;
  return (await originatorStillMerging(contractId, originator.userId)) ? originator : null;
}

async function reportsMergeable(reportIds: Types.ObjectId[]): Promise<Set<string>> {
  if (!reportIds.length) return new Set();
  const [reports, activeJobs] = await Promise.all([
    AssetReport.find({ _id: { $in: reportIds }, status: { $in: MERGEABLE_REPORT_STATUSES } }).select("_id user").lean(),
    ReportJob.find({ reportId: { $in: reportIds.map(String) }, status: { $in: ["queued", "processing"] } }).select("reportId").lean(),
  ]);
  const busy = new Set(activeJobs.map((job: any) => String(job.reportId)));
  return new Set(reports.map((report: any) => String(report._id)).filter((id) => !busy.has(id)));
}

export type SharedProposalRowDetails = {
  originator: { id: string; name: string; isMe: boolean };
  /** "Send to <Originator>" applies now (owner: shown only when applicable). */
  canSendToOriginator?: boolean;
  /** merged: the Originator's current merged report holds it, so it can no longer be taken back. */
  sentToOriginator?: { at: string; merged?: true };
  /** On the Originator's own row: the reports people sent them, not yet sent on. */
  received?: Array<{ workItemId: string; fromName: string; reportId: string; at: string; merged: boolean }>;
  merged?: { reportId: string; at: string };
};

type RowInput = { contractId: string; salespersonName?: string; workItemId?: string };

/** What a whole-contract Proposal row says about its Originator, by contract. Never throws. */
export async function describeSharedProposals(
  userId: string,
  rows: RowInput[],
  options: { askAuctioneer?: boolean } = {}
): Promise<Map<string, SharedProposalRowDetails>> {
  const cachedOnly = options.askAuctioneer === false;
  const details = new Map<string, SharedProposalRowDetails>();
  try {
    const own = new Map<string, any>();
    const ownIds = rows.map((row) => row.workItemId).filter((id): id is string => Boolean(id && Types.ObjectId.isValid(id)));
    if (ownIds.length) {
      const items = await AuctioneerWorkItem.find({ _id: { $in: ownIds }, claimedBy: new Types.ObjectId(userId) })
        .select("cycleKey contract.id sharedProposal proposalList kind selectedReportType status linkedReportId delivery.status proposalHandover proposalMerge")
        .lean();
      for (const item of items as any[]) own.set(String(item._id), item);
    }
    const resolved = await Promise.all(rows.map(async (row) => {
      const workItem = row.workItemId ? own.get(row.workItemId) : undefined;
      if (workItem && !isProposalContractWorkItem(workItem)) return null;
      const originator = await resolveProposalOriginator(row.salespersonName);
      return originator ? { row, workItem, originator } : null;
    }));
    const present = resolved.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
    const originatorContracts = present.filter((entry) => sameId(entry.originator.userId, userId)).map((entry) => entry.row.contractId);
    const received = originatorContracts.length
      ? await AuctioneerWorkItem.find({
          "proposalHandover.toUserId": new Types.ObjectId(userId),
          "contract.id": { $in: originatorContracts },
          status: "report_created",
          "proposalHandover.sentWithWorkItemId": { $exists: false },
        }).select("contract.id claimedBy proposalHandover").populate("claimedBy", "username").lean()
      : [];
    const candidates = present.filter((entry) => !sameId(entry.originator.userId, userId) && entry.workItem &&
      entry.workItem.selectedReportType === "asset" && entry.workItem.status === "report_created" && entry.workItem.linkedReportId &&
      OPEN_DELIVERY_STATES.includes(String(entry.workItem.delivery?.status)) && !entry.workItem.proposalHandover);
    const mergeable = await reportsMergeable(candidates.map((entry) => entry.workItem.linkedReportId));
    await Promise.all(present.map(async ({ row, workItem, originator }) => {
      const isMe = sameId(originator.userId, userId);
      if (isMe) {
        const mergedIds = new Set((workItem?.proposalMerge?.sourceWorkItemIds || []).map(String));
        const mine = (received as any[]).filter((item) => String(item.contract?.id) === row.contractId);
        details.set(row.contractId, {
          originator: { id: originator.userId, name: originator.name, isMe: true },
          received: mine.map((item) => ({
            workItemId: String(item._id),
            fromName: String(item.claimedBy?.username || "").trim() || "Someone",
            reportId: String(item.proposalHandover.reportId),
            at: new Date(item.proposalHandover.at).toISOString(),
            merged: mergedIds.has(String(item._id)),
          })),
          ...(workItem?.proposalMerge && sameId(workItem.linkedReportId, workItem.proposalMerge.mergedReportId)
            ? { merged: { reportId: String(workItem.proposalMerge.mergedReportId), at: new Date(workItem.proposalMerge.at).toISOString() } }
            : {}),
        });
        return;
      }
      const handover = workItem?.proposalHandover;
      if (handover && !handover.sentWithWorkItemId) {
        const merged = await mergedByOriginator(row.contractId, workItem._id);
        details.set(row.contractId, {
          originator: { id: originator.userId, name: handover.toUserName || originator.name, isMe: false },
          sentToOriginator: { at: new Date(handover.at).toISOString(), ...(merged ? { merged: true as const } : {}) },
        });
        return;
      }
      // The Originator not on the Proposal: everyone sends as before.
      // Auctioneer 2.0 is asked only for a report that could be sent now.
      const candidate = candidates.some((entry) => entry.row === row);
      if (await isOriginatorOnProposal(row.contractId, originator.userId, { cachedOnly: cachedOnly || !candidate }) === false) return;
      if (!(await originatorStillMerging(row.contractId, originator.userId))) return;
      const ready = candidate && mergeable.has(String(workItem.linkedReportId));
      details.set(row.contractId, {
        originator: { id: originator.userId, name: originator.name, isMe: false },
        ...(ready ? { canSendToOriginator: true } : {}),
      });
    }));
  } catch (error) {
    console.error("[Auctioneer2] shared Proposal details skipped for this read", { userId, error });
  }
  return details;
}

/**
 * Is this person's report in the Originator's current merged report? Once it
 * is, it stays there: taking it back would leave the merged report holding a
 * report its person has withdrawn. Taking back is allowed only until the merge.
 */
async function mergedByOriginator(contractId: string, personWorkItemId: Types.ObjectId | string): Promise<boolean> {
  const merging = await AuctioneerWorkItem.find({
    "contract.id": contractId,
    "proposalMerge.sourceWorkItemIds": new Types.ObjectId(String(personWorkItemId)),
  }).select("linkedReportId proposalMerge.mergedReportId").lean();
  return merging.some((item: any) => sameId(item.linkedReportId, item.proposalMerge?.mergedReportId));
}

/** The person's own work item on a whole-contract Proposal, or a refusal. */
async function ownProposalWork(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId) || !Types.ObjectId.isValid(userId)) {
    throw refused("Work item not found.", "auctioneer_work_item_not_found", 404);
  }
  const workItem = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: new Types.ObjectId(userId) });
  if (!workItem || !isProposalContractWorkItem(workItem)) {
    throw refused("Work item not found.", "auctioneer_work_item_not_found", 404);
  }
  return workItem;
}

/** Send this person's report to the Proposal's Originator to merge (owner 2026-12-11). */
export async function handOverToOriginator(workItemId: string, userId: string) {
  const first = await ownProposalWork(workItemId, userId);
  return withAuctioneerContractOperation(first.contract.id, userId, async (lease) => {
    const workItem = await ownProposalWork(workItemId, userId);
    const originator = await resolveProposalOriginator(workItem.contract.salespersonName);
    if (workItem.proposalHandover && !workItem.proposalHandover.sentWithWorkItemId) {
      return {
        workItemId,
        originatorId: String(workItem.proposalHandover.toUserId),
        sentToOriginator: { name: workItem.proposalHandover.toUserName || originator?.name || "", at: workItem.proposalHandover.at },
      };
    }
    if (!originator) {
      throw refused(
        "This Proposal has no Originator in Asset Insight: its salesperson is not an Asset Insight user. Send your report to Auctioneer 2.0 yourself.",
        "auctioneer_proposal_no_originator"
      );
    }
    if (sameId(originator.userId, userId)) {
      throw refused(
        "You are this Proposal's Originator. Merge the reports sent to you, then send the merged report.",
        "auctioneer_proposal_is_originator"
      );
    }
    if (workItem.selectedReportType !== "asset") {
      throw refused(
        `Only an Asset report can be merged. Send this Lot Listing to Auctioneer 2.0 yourself.`,
        "auctioneer_proposal_handover_asset_only"
      );
    }
    if (workItem.status !== "report_created" || !workItem.linkedReportId) {
      throw refused(`Create your report before sending it to ${originator.name}.`, "auctioneer_proposal_handover_no_report");
    }
    if (!OPEN_DELIVERY_STATES.includes(String(workItem.delivery?.status))) {
      throw refused("This report is already on its way to Auctioneer 2.0.", "auctioneer_proposal_handover_sending");
    }
    const report = await AssetReport.findById(workItem.linkedReportId).select("_id user status").lean();
    if (!report || !sameId((report as any).user, userId)) {
      throw refused("Your report for this Proposal was not found.", "auctioneer_proposal_handover_no_report", 404);
    }
    if (!(await reportsMergeable([workItem.linkedReportId])).has(String(workItem.linkedReportId))) {
      throw refused(
        `Wait for your report to finish generating, then send it to ${originator.name}.`,
        "auctioneer_proposal_handover_report_busy"
      );
    }
    if (!(await originatorStillMerging(workItem.contract.id, originator.userId))) {
      throw refused(
        `${originator.name} has already sent this Proposal to Auctioneer 2.0. Send your report to Auctioneer 2.0 yourself.`,
        "auctioneer_proposal_originator_already_sent"
      );
    }
    if (!(await isOriginatorOnProposal(workItem.contract.id, originator.userId, { strict: true }))) {
      throw refused(
        `${originator.name} is not on this Proposal in Auctioneer 2.0, so they cannot merge it. Ask the office to add them, or send your report to Auctioneer 2.0 yourself.`,
        "auctioneer_proposal_originator_not_assigned"
      );
    }
    const at = new Date();
    await lease.assertOwned();
    const updated = await AuctioneerWorkItem.findOneAndUpdate(
      {
        _id: workItem._id,
        claimedBy: new Types.ObjectId(userId),
        status: "report_created",
        linkedReportId: workItem.linkedReportId,
        "delivery.status": { $in: OPEN_DELIVERY_STATES },
        proposalHandover: { $exists: false },
      },
      {
        $set: {
          proposalHandover: {
            toUserId: new Types.ObjectId(originator.userId),
            toUserName: originator.name,
            reportId: workItem.linkedReportId,
            at,
          },
        },
      },
      { returnDocument: "after" }
    );
    if (!updated) throw refused("This report changed while it was being sent. Refresh Incoming and try again.", "auctioneer_proposal_handover_changed");
    return { workItemId, originatorId: originator.userId, sentToOriginator: { name: originator.name, at } };
  });
}

/** Take a report back from the Originator, while the merged report has not started sending. */
export async function takeBackFromOriginator(workItemId: string, userId: string) {
  const first = await ownProposalWork(workItemId, userId);
  return withAuctioneerContractOperation(first.contract.id, userId, async (lease) => {
    const workItem = await ownProposalWork(workItemId, userId);
    const handover = workItem.proposalHandover;
    if (!handover) return { workItemId, takenBack: true };
    if (handover.sentWithWorkItemId) {
      throw refused("The merged report with yours has already gone to Auctioneer 2.0.", "auctioneer_proposal_handover_sent");
    }
    if (await mergedByOriginator(workItem.contract.id, workItem._id)) {
      throw refused(
        `${handover.toUserName || "The Originator"} has already merged your report, so it can no longer be taken back. Ask them if something in it needs changing.`,
        "auctioneer_proposal_already_merged"
      );
    }
    await lease.assertOwned();
    await AuctioneerWorkItem.updateOne(
      { _id: workItem._id, claimedBy: new Types.ObjectId(userId), "proposalHandover.sentWithWorkItemId": { $exists: false } },
      { $unset: { proposalHandover: "" } }
    );
    return { workItemId, takenBack: true, originatorId: String(handover.toUserId) };
  });
}

/** The reports currently sent to this Originator on the contract, still theirs to merge. */
async function reportsSentTo(userId: string, contractId: string) {
  const items = await AuctioneerWorkItem.find({
    "proposalHandover.toUserId": new Types.ObjectId(userId),
    "contract.id": contractId,
    status: "report_created",
    "proposalHandover.sentWithWorkItemId": { $exists: false },
  }).select("_id claimedBy linkedReportId proposalHandover").populate("claimedBy", "username").lean();
  // A report replaced since it was sent is not what was sent: left out.
  return (items as any[]).filter((item) => sameId(item.linkedReportId, item.proposalHandover?.reportId));
}

/**
 * The Originator merges their own report (if they captured one) with every
 * report currently sent to them. The merged report becomes the one their
 * work item sends. Merging again starts from the same originals.
 */
export async function mergeReceivedForOriginator(workItemId: string, userId: string) {
  const first = await ownProposalWork(workItemId, userId);
  return withAuctioneerContractOperation(first.contract.id, userId, async (lease) => {
    const workItem = await ownProposalWork(workItemId, userId);
    const originator = await resolveProposalOriginator(workItem.contract.salespersonName);
    if (!originator || !sameId(originator.userId, userId)) {
      throw refused(
        originator
          ? `Only ${originator.name}, this Proposal's Originator, can merge its reports.`
          : "This Proposal has no Originator in Asset Insight, so nothing is sent to anyone to merge.",
        "auctioneer_proposal_not_originator",
        403
      );
    }
    if (workItem.selectedReportType !== "asset") {
      throw refused(
        "Merging makes an Asset report. Change your report type to Asset before merging.",
        "auctioneer_proposal_merge_asset_only"
      );
    }
    if (!["claimed", "report_created"].includes(workItem.status) || !OPEN_DELIVERY_STATES.includes(String(workItem.delivery?.status))) {
      throw refused("Your report for this Proposal is already on its way to Auctioneer 2.0.", "auctioneer_proposal_merge_sending");
    }
    const sent = await reportsSentTo(userId, workItem.contract.id);
    if (!sent.length) {
      throw refused("Nobody has sent you their report for this Proposal yet.", "auctioneer_proposal_nothing_received");
    }
    const ownReportId = workItem.proposalMerge
      ? workItem.proposalMerge.ownReportId
      : workItem.linkedReportId;
    const sourceReportIds = [
      ...(ownReportId ? [String(ownReportId)] : []),
      ...sent.map((item) => String(item.proposalHandover.reportId)),
    ];
    const mergeRequestId = `proposal-${stableHash(`${String(workItem._id)}:${[...sourceReportIds].sort().join(",")}`).slice(0, 40)}`;
    await lease.assertOwned();
    const result = await mergeAssetReports({
      userId,
      sourceReportIds,
      primaryReportId: sourceReportIds[0],
      mergeRequestId,
      originatorMerge: true,
    });
    const report: any = result.report;
    const at = new Date();
    await lease.assertOwned();
    const linked = await AuctioneerWorkItem.findOneAndUpdate(
      {
        _id: workItem._id,
        claimedBy: new Types.ObjectId(userId),
        status: { $in: ["claimed", "report_created"] },
        "delivery.status": { $in: OPEN_DELIVERY_STATES },
      },
      {
        $set: {
          linkedReportId: report._id,
          linkedReportModel: "AssetReport",
          status: "report_created",
          "delivery.status": "not_ready",
          proposalMerge: {
            mergedReportId: report._id,
            ...(ownReportId ? { ownReportId } : {}),
            sourceWorkItemIds: sent.map((item) => item._id),
            at,
          },
        },
      },
      { returnDocument: "after" }
    );
    if (!linked) {
      throw refused(
        "The merged report was made, but your Proposal work changed meanwhile. Refresh Incoming and merge again.",
        "auctioneer_proposal_merge_changed"
      );
    }
    return {
      workItemId,
      reportId: String(report._id),
      status: report.status,
      resumed: result.resumed,
      sourceCount: sourceReportIds.length,
      mergedFrom: sent.map((item) => String(item.claimedBy?.username || "").trim() || "Someone"),
      lotCount: Array.isArray(report.preview_data?.lots) ? report.preview_data.lots.length : 0,
      merge_conflicts: report.merge_conflicts || [],
    };
  });
}

/**
 * Refuse a send that would go around the Originator (owner 2026-12-11: only
 * the merged report goes back):
 *   - a report sent to the Originator, until it is taken back;
 *   - a person's own Asset report while the Proposal has an Originator;
 *   - the Originator's report before every report sent to them is merged in,
 *     or after someone took theirs back from a merge.
 */
export async function assertSharedProposalSendAllowed(workItem: any, userId: string): Promise<void> {
  const handover = workItem.proposalHandover;
  if (handover && !handover.sentWithWorkItemId) {
    throw refused(
      `You sent this report to ${handover.toUserName || "the Originator"} to merge. Take it back first if you want to send it yourself.`,
      "auctioneer_proposal_sent_to_originator"
    );
  }
  if (!isProposalContractWorkItem(workItem) || workItem.selectedReportType !== "asset") return;
  const originator = await activeOriginator(String(workItem.contract?.id || ""), workItem.contract?.salespersonName);
  if (!originator) return;
  if (!sameId(originator.userId, userId)) {
    throw refused(
      `${originator.name} merges this Proposal and sends it to Auctioneer 2.0. Send your report to ${originator.name} instead.`,
      "auctioneer_proposal_send_to_originator"
    );
  }
  const sent = await reportsSentTo(userId, String(workItem.contract.id));
  const merge = workItem.proposalMerge;
  const current = merge && sameId(workItem.linkedReportId, merge.mergedReportId);
  const mergedIds = new Set<string>(current ? (merge.sourceWorkItemIds || []).map(String) : []);
  const missing = sent.filter((item) => !mergedIds.has(String(item._id)));
  if (missing.length) {
    const names = missing.map((item) => String(item.claimedBy?.username || "").trim() || "someone").join(", ");
    throw refused(
      `Merge the reports sent to you first (${names}), then send the merged report.`,
      "auctioneer_proposal_merge_first"
    );
  }
  if (current) {
    const stillSent = new Set(sent.map((item) => String(item._id)));
    if ([...mergedIds].some((id) => !stillSent.has(id))) {
      throw refused(
        "Someone took their report back after you merged. Merge again so the merged report leaves it out.",
        "auctioneer_proposal_merge_again"
      );
    }
  }
}

/**
 * After the Originator's merged report is delivered: every person whose
 * report went into it is finished with it, and their part of the contract is
 * closed in Auctioneer 2.0 for them. Never throws; a close that fails is kept
 * on the person's work item, and their own Close my part still works.
 */
export async function finishSharedProposalParts(originatorWork: any): Promise<void> {
  const sourceIds: Types.ObjectId[] = originatorWork?.proposalMerge?.sourceWorkItemIds || [];
  if (!sourceIds.length) return;
  const contractId = String(originatorWork.contract?.id || "");
  for (const sourceId of sourceIds) {
    try {
      await AuctioneerWorkItem.updateOne(
        {
          _id: sourceId,
          "contract.id": contractId,
          "proposalHandover.toUserId": originatorWork.claimedBy,
          status: "report_created",
          "delivery.status": { $in: OPEN_DELIVERY_STATES },
        },
        {
          $set: {
            status: "sent",
            "delivery.status": "sent",
            "delivery.completedAt": new Date(),
            "proposalHandover.sentWithWorkItemId": originatorWork._id,
          },
          $unset: { activeContractKey: "" },
        }
      );
      const person: any = await AuctioneerWorkItem.findOne({
        _id: sourceId,
        "proposalHandover.sentWithWorkItemId": originatorWork._id,
      }).select("claimedBy assignmentUserId proposalHandover").populate("claimedBy", "username email").lean();
      if (!person || person.proposalHandover?.partClosedAt) continue;
      const personId = String(person.claimedBy?._id || person.claimedBy || "");
      if (!personId || (person.assignmentUserId && !sameId(person.assignmentUserId, personId))) continue;
      const completedBy = String(person.claimedBy?.username || "").trim() || `Asset Insight user ${personId}`;
      await withAuctioneerContractOperation(contractId, personId, async (lease) => {
        await lease.assertOwned();
        await beginAuctioneerContractClose(contractId, personId);
        const outcome = await closeContractPartForUser(contractId, { completedBy, completedByUserId: personId });
        const closedAt = new Date();
        await lease.assertOwned();
        await confirmAuctioneerContractClose(contractId, personId, outcome, closedAt);
        await AuctioneerWorkItem.updateOne(
          { _id: sourceId },
          {
            $set: {
              "proposalHandover.partClosedAt": closedAt,
              "delivery.contractClose": {
                userId: personId,
                closedAt,
                taskCompleted: outcome.taskCompleted,
                ...(outcome.userStatus ? { userStatus: outcome.userStatus } : {}),
                via: "delivery",
              },
            },
            $unset: { "proposalHandover.partCloseError": "" },
          }
        );
      });
    } catch (error) {
      const message = error instanceof Error ? error.message.split("\n")[0].slice(0, 200) : "unknown error";
      console.error("[Auctioneer2] could not finish a person's part of a shared Proposal", {
        contractId,
        workItemId: String(sourceId),
        message,
      });
      await AuctioneerWorkItem.updateOne(
        { _id: sourceId, "proposalHandover.sentWithWorkItemId": originatorWork._id },
        { $set: { "proposalHandover.partCloseError": message } }
      ).catch(() => undefined);
    }
  }
}
