import type { IAuctioneerWorkItem } from "../models/auctioneerWorkItem.model.js";
import { resolveAuctioneerSerialOverride } from "../utils/auctioneerSpecRows.js";
import { getLot, listIncomingTasks, type Auctioneer2Record } from "./auctioneer2Client.js";
import { AuctioneerDeliveryError } from "./auctioneer2DeliveryError.js";
import { taskIsSaleEventPending } from "./auctioneerSaleEventPending.js";

type RecoveryWork = Pick<IAuctioneerWorkItem, "contract" | "snapshot" | "claimedBy">;
const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const numberText = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
const record = (value: unknown): value is Auctioneer2Record => !!value && typeof value === "object" && !Array.isArray(value);

/** Compare labels literally (including punctuation and leading zeroes). A placeholder never proves identity. */
export function normalizeRecoverySerial(value: unknown): string {
  const serial = text(value).toUpperCase();
  const key = serial.replace(/[^A-Z0-9]/g, "");
  if (!key || /^(?:0+|X+|NA|NONE|NULL|UNKNOWN|UNAVAILABLE|MISSING|NOTFOUND|NOTAVAILABLE|NOTAPPLICABLE|NOTVISIBLE|UNREADABLE|NOSERIAL|NOVIN|TBD|VIN|SN)$/.test(key)) return "";
  return serial;
}

export function recoverySerialMatches(lot: unknown, serial: string): boolean {
  const expected = normalizeRecoverySerial(serial);
  if (!expected || !record(lot) || normalizeRecoverySerial(lot.serial_number) !== expected) return false;
  const manual = resolveAuctioneerSerialOverride(lot);
  return !manual.found || normalizeRecoverySerial(manual.value) === expected;
}

function matchesLot(work: RecoveryWork, lot: unknown): boolean {
  const source = work.snapshot?.lots?.[0];
  const serial = normalizeRecoverySerial(source?.serialNumber);
  return record(lot) && work.snapshot?.lots?.length === 1 && !!serial && normalizeRecoverySerial(lot.serialNumber) === serial
    && !!text(source.lotId) && lot.id === source.lotId
    && (!lot.contractId || lot.contractId === work.contract.id) && (!lot.eventId || lot.eventId === work.contract.eventId)
    && !!text(source.scheduleALineId) && lot.scheduleALineId === source.scheduleALineId
    && !!numberText(source.lotNumber) && numberText(lot.lotNumber) === numberText(source.lotNumber);
}

/** Also applies to a PDF-only retry after complete-cr removed the task from Incoming. */
export function assertAuctioneerRecoveryLot(work: RecoveryWork, lot: Auctioneer2Record): void {
  if (!matchesLot(work, lot) || !text(work.contract.id) || lot.contractId !== work.contract.id
    || !text(work.contract.eventId) || lot.eventId !== work.contract.eventId) {
    throw new AuctioneerDeliveryError("The Auctioneer lot, number or serial no longer matches this assignment. Check the original Schedule A item.");
  }
}

function sameAssignment(work: RecoveryWork, task: Auctioneer2Record): boolean {
  const source = work.snapshot.lots[0];
  const assigned = String(work.claimedBy || "");
  return !!assigned && task.assignedTo === assigned && task.id === source.lotId
    && !!text(work.contract.contractNo) && numberText(task.contractNumber) === text(work.contract.contractNo)
    && !taskIsSaleEventPending(task) && matchesLot(work, task.lot)
    && !!text(source.submissionId) && record(task.submission) && task.submission.id === source.submissionId;
}

/** A recovered link may update only the original, still assigned push. Read
 * Auctioneer directly, never the UI's cached or last-known Incoming results. */
export async function verifyAuctioneerRecoveryIdentity(work: RecoveryWork, currentLot?: Auctioneer2Record): Promise<void> {
  const original = work.snapshot?.tasks?.[0];
  const assignedAt = text(original?.assetInsightAssignedAt);
  if (work.snapshot?.tasks?.length !== 1 || work.snapshot?.lots?.length !== 1 || !record(original)
      || !sameAssignment(work, original) || !Number.isFinite(Date.parse(assignedAt))) {
    throw new AuctioneerDeliveryError("The original Schedule A assignment cannot be confirmed. Ask support to review this report.");
  }
  const lotId = work.snapshot.lots[0].lotId!;
  const [lot, tasks] = await Promise.all([
    currentLot || getLot(lotId),
    listIncomingTasks(String(work.claimedBy), work.contract.id),
  ]);
  assertAuctioneerRecoveryLot(work, lot);
  const matches = tasks.filter(task => task.id === lotId || (record(task.lot) && task.lot.id === lotId));
  if (matches.length !== 1 || !sameAssignment(work, matches[0]) || text(matches[0].assetInsightAssignedAt) !== assignedAt) {
    throw new AuctioneerDeliveryError("Auctioneer no longer confirms the same assignment. Check the assigned user and Schedule A item.");
  }
  if (text(lot.status).toLowerCase() !== "optodo" ||
      (lot.awaitingAssetInsightReinspection !== true && lot.conditionReportDone !== false)) {
    throw new AuctioneerDeliveryError("The Auctioneer lot is no longer waiting for this condition report.");
  }
}
