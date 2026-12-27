/*
   ── A LOT ALREADY ONLINE IS LEFT ALONE (owner 2026-12-22, 826110) ─────────

   Erik Parker: "Contract 826110 is still in my Incoming queue despite being
   online for the 28th." The send had failed at its last step after the photos
   arrived; the office finished the lot by hand and posted it online. Asset
   Insight never asked Auctioneer where the lot was, so the contract stayed in
   Incoming with only Retry on offer, and Retry would have put a lot with bids
   on it back on the Lotting Board, over the office's own details.

   So once a send has failed and Auctioneer shows its lot online, or through
   its sale:
     - Retry finishes the lot without writing anything to it
       (auctioneer2DeliveryService.ts), and
     - Incoming finishes the send by itself, so the contract leaves the list
       (finishFailedSendsAlreadyOnline, below).
   Reports says what happened (deliveryNotes).

   The lot's own status decides, as on Auctioneer's To-Do Board since the same
   day (its shared/opTaskPushReady.ts). awaitingAssetInsightReinspection does
   not: the job the office pushed stays open when the lot is finished by hand,
   so a lot already online still says it awaits Asset Insight. A lot really
   sent back for re-inspection is put back to OpToDo.

   A lot on the Lotting Board is not covered: a send belongs there. Nor is one
   called off (Cancelled, Withdrawn): that is not a finished lot.
*/
import { Types } from "mongoose";
import AuctioneerWorkItem, { type IAuctioneerDeliveryLotCheckpoint } from "../models/auctioneerWorkItem.model.js";
import { AUCTIONEER2_INCOMING_CONTRACT_STATUS, getLot, type Auctioneer2Record } from "./auctioneer2Client.js";
import { isLotNotFound, onlyRemovedLotsLeft, removedLotsMessage } from "./auctioneerRemovedLotService.js";

/** auctioneerSalvageAppraisalService.ts, which has its own return to Auctioneer; named here so sending does not load it. */
const APPRAISAL_KIND = "salvageAppraisal";
const ONLINE_STATUS = "live";
/** Auctioneer's statuses for a lot that was online and whose sale is over (its shared/lotFinishedStatus.ts). */
const AFTER_SALE_STATUSES = new Set([
  "sold", "unsold", "passed", "closed", "invoiced", "paid", "released", "gateslip", "relisted", "combined",
]);

const clean = (value: unknown) => String(value ?? "").trim();
const statusKey = (value: unknown) => clean(value).toLowerCase().replace(/[^a-z0-9]/g, "");

/** The lot's status when it is online or has been through its sale; otherwise undefined. */
export function onlineOrSoldStatus(remote: Auctioneer2Record): string | undefined {
  const status = clean(remote.status);
  const key = statusKey(status);
  return key === ONLINE_STATUS || AFTER_SALE_STATUSES.has(key) ? status : undefined;
}

/** What Reports says about a lot finished this way. */
export function finishedInAuctioneerNote(name: string, status: string, photosMissing: boolean): string {
  const where = statusKey(status) === ONLINE_STATUS ? "is already online" : "has already been through its sale";
  return `${name} ${where} in Auctioneer, so this send was marked finished and nothing there was changed.` +
    (photosMissing ? " Not all of this report's photos reached Auctioneer. Tell the office if they need them." : "");
}

const RECHECK_MS = 2 * 60_000;
const WAIT_MS = 5_000;
const MAX_SENDS_PER_READ = 10;
/** Work item id → when its lots were last asked about. */
const askedAt = new Map<string, number>();
const settles = new Map<string, Promise<void>>();

type FailedSend = {
  _id: Types.ObjectId;
  updatedAt: Date;
  kind?: string;
  snapshot?: { contract?: { status?: unknown } };
  delivery: {
    status: string;
    completeContract?: boolean;
    contractCompletedAt?: Date;
    lots?: IAuctioneerDeliveryLotCheckpoint[];
    manifest?: { previewData?: { lots?: Array<{ auctioneer_source_parent_key?: unknown; lot_number?: unknown }> } };
  };
};

/**
 * The lot in Auctioneer this part of the send is for, or "" when there is none
 * yet. A lot split out of a Schedule A line is created by the send: until then
 * its checkpoint names the PARENT, whose being online says nothing about it.
 */
function auctioneerLotId(send: FailedSend, index: number): string {
  const checkpoint = send.delivery.lots?.[index];
  const created = clean(checkpoint?.createdLotId);
  if (created) return created;
  const reportLot = send.delivery.manifest?.previewData?.lots?.[index];
  return send.kind === "scheduleA" && reportLot && !clean(reportLot.auctioneer_source_parent_key)
    ? clean(checkpoint?.sourceLotId) : "";
}

/**
 * Finishes this send if every lot still to go is online or sold. If the rest
 * were deleted it stays failed and says so (A LOT DELETED IN AUCTIONEER,
 * auctioneerRemovedLotService.ts). A lot that is neither ends the check.
 */
async function finishIfOnline(send: FailedSend, userId: string): Promise<void> {
  const lots = send.delivery.lots || [];
  const finished: Array<[index: number, status: string]> = [];
  const removed = new Set<number>();
  for (const [index, lot] of lots.entries()) {
    if (lot.status === "sent") continue;
    let remote: Auctioneer2Record;
    try {
      remote = await getLot(auctioneerLotId(send, index));
    } catch (error) {
      if (!isLotNotFound(error)) throw error;
      removed.add(index);
      continue;
    }
    const status = onlineOrSoldStatus(remote);
    if (!status) return;
    finished.push([index, status]);
  }
  const at = new Date();
  const set: Record<string, unknown> = removed.size
    ? { "delivery.lastError": removedLotsMessage(lots.map((_lot, index) => ({
      lotNumber: send.delivery.manifest?.previewData?.lots?.[index]?.lot_number, removed: removed.has(index),
    }))) }
    : { status: "sent", "delivery.status": "sent", "delivery.completedAt": at };
  const unset: Record<string, 1> = removed.size ? {} : {
    activeContractKey: 1, "delivery.failedAt": 1, "delivery.lastError": 1, "delivery.retryAt": 1,
  };
  for (const index of removed) set[`delivery.lots.${index}.removedInAuctioneer`] = at;
  for (const [index, status] of finished) {
    const lot = `delivery.lots.${index}`;
    set[`${lot}.status`] = "sent";
    set[`${lot}.step`] = "sent";
    set[`${lot}.finishedInAuctioneer`] = { status, at };
    unset[`${lot}.lastError`] = 1;
  }
  // Nothing is written to Auctioneer here, so a close the send was to make is left to the user.
  if (!removed.size && send.delivery.completeContract && !send.delivery.contractCompletedAt) {
    set["delivery.closeLeftOpen"] = { reason: "This lot was finished in Auctioneer, not by this send.", at };
  }
  // Only the send exactly as it was read: a Retry pressed meanwhile wins.
  const saved = await AuctioneerWorkItem.updateOne(
    { _id: send._id, claimedBy: userId, status: "report_created", "delivery.status": "failed", updatedAt: send.updatedAt },
    { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }
  );
  if (saved.modifiedCount) {
    console.info(removed.size
      ? "[Auctioneer2] failed send: its lots were deleted in Auctioneer"
      : "[Auctioneer2] failed send finished: its lots are already online", {
      workItemId: String(send._id), statuses: finished.map(([, status]) => status), removedLots: removed.size,
    });
  }
}

async function settle(userId: string, assignedLotIds: ReadonlySet<string>, force: boolean): Promise<void> {
  const now = Date.now();
  for (const [id, at] of askedAt) if (now - at >= RECHECK_MS) askedAt.delete(id);
  const failed = await AuctioneerWorkItem.find({
    claimedBy: userId,
    status: "report_created",
    "delivery.status": "failed",
    kind: { $ne: APPRAISAL_KIND },
    // A Proposal goes back for review and has no lot of its own; a reconnected
    // report checks its own lot (auctioneerReportRecovery.ts).
    proposalList: { $exists: false },
    reportRecovery: { $exists: false },
  })
    .select("updatedAt kind snapshot.contract.status delivery.status delivery.completeContract delivery.contractCompletedAt delivery.lots " +
      "delivery.manifest.previewData.lots.auctioneer_source_parent_key delivery.manifest.previewData.lots.lot_number")
    .lean() as unknown as FailedSend[];
  const due = failed
    // A deleted lot never comes back; the office pushes a new one.
    .filter((send) => !onlyRemovedLotsLeft(send))
    .filter((send) => statusKey(send.snapshot?.contract?.status) !== statusKey(AUCTIONEER2_INCOMING_CONTRACT_STATUS))
    .filter((send) => {
      const left = (send.delivery.lots || [])
        .flatMap((lot, index) => lot.status === "sent" ? [] : [auctioneerLotId(send, index)]);
      // A lot still listed as assigned is still on the To-Do Board.
      return left.length > 0 && left.every((lotId) => lotId && !assignedLotIds.has(lotId));
    })
    .filter((send) => force || !askedAt.has(String(send._id)))
    .sort((a, b) => (askedAt.get(String(a._id)) ?? 0) - (askedAt.get(String(b._id)) ?? 0))
    .slice(0, MAX_SENDS_PER_READ);
  await Promise.all(due.map(async (send) => {
    askedAt.set(String(send._id), Date.now());
    try {
      await finishIfOnline(send, userId);
    } catch (error) {
      console.warn("[Auctioneer2] could not check where a failed send's lot is; it stays in Incoming", {
        workItemId: String(send._id), message: error instanceof Error ? error.message : "unexpected",
      });
    }
  }));
}

/**
 * Finishes this user's failed sends whose lots are already online, before
 * Incoming is built. Asked at most every two minutes per send unless the user
 * refreshes. Never rejects, and the list waits at most five seconds: a slower
 * check finishes by itself and the next read shows it.
 */
export async function finishFailedSendsAlreadyOnline(
  userId: string,
  assignedLotIds: ReadonlySet<string>,
  force: boolean
): Promise<void> {
  let running = settles.get(userId);
  if (!running) {
    const started: Promise<void> = settle(userId, assignedLotIds, force)
      .catch((error) => {
        console.error("[Auctioneer2] failed sends were not checked for this read", { userId, error });
      })
      .finally(() => {
        if (settles.get(userId) === started) settles.delete(userId);
      });
    settles.set(userId, started);
    running = started;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    running,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WAIT_MS);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

export function clearOnlineLotChecksForTests(): void {
  askedAt.clear();
  settles.clear();
}
