/*
   ── A LOT DELETED IN AUCTIONEER (owner 2026-12-26) ────────────────────────

   The office can permanently delete a lot in Auctioneer (Lot Detail, Delete
   Lot) after Asset Insight has started on it. The report then has no lot to go
   to: every send was refused with "Lot not found", Retry with it, and the
   contract stayed in Incoming for good (826154 lot 92, NP95508 lot 800).

   Now:
     - The send says the lot was removed and to ask the office to push it
       again. The report's other lots still go (auctioneer2DeliveryService.ts),
       and Retry is no longer offered, because it can never work.
     - A failed send from before is recognised when Incoming is read
       (auctioneerOnlineLotService.ts).
     - The person may take it out of Incoming (removeDeletedLotFromIncoming,
       auctioneer2IntegrationService.ts). Their report and photos stay in
       Reports. Nothing is ever taken out for them.
     - When the office pushes the item again, Auctioneer makes a NEW lot of it.
       The finished report is moved to that lot (below), and its person sends it.

   Deleting a lot keeps the contract's Schedule A item, so the new lot carries
   the same item; otherwise the VIN or serial number says it is the same one.
*/
import { Types } from "mongoose";
import AssetReport from "../models/asset.model.js";
import LotListing from "../models/lotListing.model.js";
import AuctioneerWorkItem, {
  type IAuctioneerDeliveryLotCheckpoint,
  type IAuctioneerSourceLot,
} from "../models/auctioneerWorkItem.model.js";
import { auctioneer2ActiveContractKey } from "../utils/auctioneer2WorkItemKeys.js";
import { Auctioneer2ClientError, getLot } from "./auctioneer2Client.js";
import { openingForAssignedLot, recordOpeningByOffice, withAuctioneerContractOperation } from "./auctioneerContractCloseService.js";
import { normalizeRecoverySerial } from "./auctioneerRecoveryIdentity.js";

export const LOT_REMOVED_CODE = "auctioneer_lot_removed";
export const LOT_PUSHED_AGAIN_MESSAGE = "The office pushed this lot again. Press Send to finish.";

const MAX_NAMED_LOTS = 5;
const clean = (value: unknown) => String(value ?? "").trim();

/** Auctioneer's own answer for a lot it no longer has, and not a route it lacks. */
export function isLotNotFound(error: unknown): boolean {
  return error instanceof Auctioneer2ClientError && error.upstreamStatus === 404 &&
    /^lot not found\.?$/i.test(error.upstreamReason ?? "");
}

/** After Auctioneer refused something about this lot: whether that is because the lot is gone. */
export async function refusedBecauseLotRemoved(error: unknown, lotId: string): Promise<boolean> {
  const status = error instanceof Auctioneer2ClientError ? error.upstreamStatus ?? 0 : 0;
  if (!lotId || status < 400 || status >= 500) return false;
  try {
    await getLot(lotId);
    return false;
  } catch (lookup) {
    return isLotNotFound(lookup);
  }
}

type SendState = {
  delivery?: {
    status?: string;
    lastError?: string;
    lots?: Array<Pick<IAuctioneerDeliveryLotCheckpoint, "status" | "removedInAuctioneer">>;
  };
};

/** Everything this send still has to do is for lots Auctioneer no longer has. */
export function onlyRemovedLotsLeft(work: SendState): boolean {
  const left = (work.delivery?.lots || []).filter((lot) => lot.status !== "sent");
  return work.delivery?.status === "failed" && left.length > 0 && left.every((lot) => lot.removedInAuctioneer);
}

/** Its lot was pushed again, and the report has not been sent to it yet. */
export function waitsToBeSentAgain(work: SendState): boolean {
  return work.delivery?.status === "failed" && work.delivery.lastError === LOT_PUSHED_AGAIN_MESSAGE;
}

/** What the person is told. `lots` are all the report's lots; the ones not removed are in Auctioneer. */
export function removedLotsMessage(lots: ReadonlyArray<{ lotNumber?: unknown; removed: boolean }>): string {
  const removed = lots.filter((lot) => lot.removed);
  const numbers = removed.map((lot) => clean(lot.lotNumber)).filter(Boolean);
  const several = removed.length > 1;
  const named = numbers.length === removed.length && numbers.length <= MAX_NAMED_LOTS;
  const subject = lots.length === 1
    ? "This lot"
    : !named
      ? several ? `${removed.length} lots of this report` : "One lot of this report"
      : several ? `Lots ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}` : `Lot ${numbers[0]}`;
  return `${subject} ${several ? "were" : "was"} removed in Auctioneer. Ask the office to push ${several ? "them" : "it"} again.` +
    (removed.length < lots.length ? " The rest of this report was sent." : "");
}

/** A lot Auctioneer lists as this user's now. */
export type AssignedLot = {
  /** The lot's Incoming key. */
  cycleKey: string;
  contractId: string;
  lot: IAuctioneerSourceLot;
  task: Record<string, unknown>;
};

type WaitingSend = {
  _id: Types.ObjectId;
  updatedAt: Date;
  cycleKey: string;
  contractAccessRevision?: string | number;
  contract: { id: string };
  linkedReportId?: Types.ObjectId;
  linkedReportModel?: string;
  snapshot: { tasks?: Array<Record<string, unknown>>; lots: IAuctioneerSourceLot[] };
  delivery: {
    lots: IAuctioneerDeliveryLotCheckpoint[];
    manifest?: { previewData?: { lots?: Array<{ serial_number?: unknown }> } };
  };
};

/** The same Schedule A item, or the same VIN or serial number; never when the serials disagree. */
function isSameItem(before: IAuctioneerSourceLot, reportSerial: unknown, now: IAuctioneerSourceLot): boolean {
  const serial = normalizeRecoverySerial(now.serialNumber);
  const known = [normalizeRecoverySerial(before.serialNumber), normalizeRecoverySerial(reportSerial)].filter(Boolean);
  if (serial && known.length) return known.includes(serial);
  return Boolean(before.scheduleALineId) && before.scheduleALineId === now.scheduleALineId;
}

async function moveToNewLots(send: WaitingSend, userId: string, assigned: readonly AssignedLot[]): Promise<void> {
  const contractId = send.contract.id;
  const onContract = assigned.filter((entry) => entry.contractId === contractId);
  if (!onContract.length) return;
  const sources = send.snapshot.lots;
  const moves = new Map<number, AssignedLot>();
  for (const [index, lot] of send.delivery.lots.entries()) {
    // A lot the send itself created has no assigned lot to compare with.
    const sourceIndex = sources.findIndex((source) => source.sourceKey === lot.sourceKey);
    if (!lot.removedInAuctioneer || lot.status === "sent" || lot.createdLotId || sourceIndex < 0) continue;
    const reportSerial = send.delivery.manifest?.previewData?.lots?.[index]?.serial_number;
    const matches = onContract.filter((entry) => isSameItem(sources[sourceIndex], reportSerial, entry.lot));
    // Two that could be it: the person picks, from Incoming as usual.
    if (matches.length === 1) moves.set(sourceIndex, matches[0]);
  }
  const newLotIds = [...moves.values()].map((entry) => clean(entry.lot.lotId));
  if (!moves.size || new Set(newLotIds).size !== newLotIds.length) return;
  // Work already started on the new lot keeps it.
  if (await AuctioneerWorkItem.exists({
    _id: { $ne: send._id },
    $or: [{ cycleKey: { $in: [...moves.values()].map((entry) => entry.cycleKey) } }, { "snapshot.lots.lotId": { $in: newLotIds } }],
  })) return;

  // Its person deleted the report: the lot comes back as a new one to capture.
  const report = { _id: send.linkedReportId };
  if (!send.linkedReportId || !(send.linkedReportModel === "AssetReport"
    ? await AssetReport.exists(report) : await LotListing.exists(report))) return;

  const at = new Date();
  const lots = send.delivery.lots.map((lot): IAuctioneerDeliveryLotCheckpoint => {
    const moved = [...moves].find(([sourceIndex]) => clean(sources[sourceIndex].lotId) === clean(lot.sourceLotId))?.[1];
    if (!moved) return lot;
    const lineage = { sourceLotId: moved.lot.lotId, sourceSubmissionId: moved.lot.submissionId };
    // An extra lot already made from the old one only needs its new parent.
    if (lot.status === "sent" || lot.createdLotId) return { ...lot, ...lineage };
    // Nothing sent to the old lot is on the new one: photos and all go again.
    return { sourceKey: lot.sourceKey, ...lineage, status: "pending", pushedAgain: { previousLotId: clean(lot.sourceLotId), at } };
  });
  const cycleKey = sources.length === 1 ? moves.get(0)!.cycleKey : send.cycleKey;
  const tasks = send.snapshot.tasks || [];

  await withAuctioneerContractOperation(contractId, userId, async (lease) => {
    // Pushing a lot opens the person's part again, as when it is claimed new.
    const opening = await openingForAssignedLot(contractId, userId);
    await lease.assertOwned();
    if (opening.openedByOffice) await recordOpeningByOffice(contractId, userId, opening.accessRevision!);
    const saved = await AuctioneerWorkItem.updateOne(
      { _id: send._id, claimedBy: userId, "delivery.status": "failed", updatedAt: send.updatedAt },
      { $set: {
        cycleKey,
        activeContractKey: auctioneer2ActiveContractKey(contractId, userId, cycleKey),
        status: "report_created",
        ...(opening.accessRevision !== undefined ? { contractAccessRevision: opening.accessRevision } : {}),
        "snapshot.lots": sources.map((source, index) => {
          const moved = moves.get(index);
          return moved ? { ...moved.lot, sourceKey: source.sourceKey } : source;
        }),
        ...(tasks.length === sources.length ? { "snapshot.tasks": tasks.map((task, index) => moves.get(index)?.task ?? task) } : {}),
        "delivery.lots": lots,
        "delivery.lastError": LOT_PUSHED_AGAIN_MESSAGE,
      } },
      // The lot a work item is for never changes otherwise.
      { overwriteImmutable: true }
    );
    if (saved.modifiedCount) {
      console.info("[Auctioneer2] a report's deleted lot was pushed again; the report moved to the new lot", {
        workItemId: String(send._id), lotIds: newLotIds,
      });
    }
  });
}

/**
 * Moves this user's reports whose lot was deleted to the lot the office pushed
 * instead, before Incoming is built. Nothing is sent. Never rejects: a report
 * that could not be moved is looked at again on the next read.
 */
export async function moveReportsToLotsPushedAgain(userId: string, assignedLots: () => AssignedLot[]): Promise<void> {
  try {
    const waiting = await AuctioneerWorkItem.find({
      claimedBy: userId,
      kind: "scheduleA",
      status: { $in: ["report_created", "abandoned"] },
      "delivery.status": "failed",
      "delivery.lots.removedInAuctioneer": { $exists: true },
      // Tied to one verified lot (auctioneerReportRecovery.ts).
      reportRecovery: { $exists: false },
    })
      .select("updatedAt cycleKey contractAccessRevision contract.id linkedReportId linkedReportModel snapshot.tasks snapshot.lots delivery.lots " +
        "delivery.manifest.previewData.lots.serial_number")
      .lean() as unknown as WaitingSend[];
    if (!waiting.length) return;
    const assigned = assignedLots();
    for (const send of waiting) {
      try {
        await moveToNewLots(send, userId, assigned);
      } catch (error) {
        console.warn("[Auctioneer2] a report could not be moved to its lot pushed again; it is tried on the next read", {
          workItemId: String(send._id), message: error instanceof Error ? error.message : "unexpected",
        });
      }
    }
  } catch (error) {
    console.error("[Auctioneer2] reports whose lot was deleted were not checked for this read", { userId, error });
  }
}
