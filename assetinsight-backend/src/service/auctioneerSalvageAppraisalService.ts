/*
   ── SALVAGE APPRAISALS FROM AUCTIONEER 2.0 (owner 2026-12-03) ─────────────

   "Auctioneer 2.0 has a new contract type, Salvage Appraisal ... This goes
   straight to asset insight and when the user is completed, the pdf reports
   comes back to the contract as others."

   A Salvage Appraisal is pushed to one Asset Insight user. It is never signed
   and never becomes lots, so it is listed apart from Auctioneer's ordinary
   contracts (GET /salvage-appraisals) and worked here as a Salvage report:

     1. Incoming offers it with kind "salvageAppraisal". "If its sent to asset
        insight, it will always default the option report in asset insight to
        Salvage", so it is only ever claimed with report type "salvage".
     2. The claim creates an AuctioneerWorkItem by the same rules as other
        Incoming work (one cycle key per push, one open item per contract and
        user, duplicate-key recovery for double claims).
     3. The Salvage form is opened with the contract's details; the report it
        creates names the work item (SalvageReport.auctioneerWorkItem) and the
        work item links back (linkedReportId, model SalvageReport).
     4. When an admin approves the report (Salvage releases on approval), the
        current generation's PDF is uploaded to POST
        /salvage-appraisals/:contractId/report-pdf and the work item is marked
        sent like any finished delivery. Auctioneer stores the same bytes only
        once, so a retry is always safe; a failure is kept on the work item
        (salvageReturn) and shown in Incoming with a Retry button.

   Ordinary contracts, Proposals and their deliveries never see these work
   items: listAuctioneerIncoming leaves kind "salvageAppraisal" to this module,
   and the lot-delivery functions refuse or skip it.

   This module deliberately does not import auctioneer2IntegrationService (that
   service imports this one), and its domain errors are Auctioneer2ClientError,
   which every Auctioneer route already maps to its status and code.
*/
import { createHash, randomUUID } from "node:crypto";
import { Types } from "mongoose";
import AuctioneerWorkItem, {
  type IAuctioneerSalvageReturn,
} from "../models/auctioneerWorkItem.model.js";
import SalvageReport from "../models/salvage.model.js";
import PdfReport from "../models/pdfReport.model.js";
import User from "../models/user.model.js";
import {
  Auctioneer2ClientError,
  listSalvageAppraisals,
  uploadSalvageAppraisalReportPdf,
  type Auctioneer2SalvageAppraisal,
} from "./auctioneer2Client.js";
import { scheduleADescriptionFromItems } from "./auctioneerScheduleADescription.js";
import { auctioneer2ActiveContractKey } from "../utils/auctioneer2WorkItemKeys.js";
import { readR2ObjectBuffer, resolveR2ObjectLocationFromUrl } from "../utils/r2Storage/r2Upload.js";

/*
   The release checks are read when a report is sent, not when this module
   loads: reportReleaseService pulls in the mail client and imports the
   integration service, which imports this module for Incoming.
*/
const releaseChecks = () => import("./reportReleaseService.js");

export const SALVAGE_APPRAISAL_KIND = "salvageAppraisal" as const;
export const SALVAGE_REPORT_TYPE = "salvage" as const;

/** Auctioneer's limit for the report upload (its MAX_CONDITION_REPORT_PDF_BYTES). */
const SALVAGE_REPORT_PDF_MAX_BYTES = 25 * 1024 * 1024;

function isPdf(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";
}

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function userKey(userId: string): string {
  return String(userId || "").trim().toLowerCase();
}

function sameUser(first: unknown, second: string): boolean {
  const id = first && typeof first === "object" && "_id" in (first as any) ? (first as any)._id : first;
  return userKey(String(id ?? "")) === userKey(second);
}

/**
 * One offer per push: Auctioneer stamps each push with sentAt, so pushing the
 * same contract again after its report came back is a new piece of work with
 * a new key, and a delivered work item's key is never reused.
 */
export function salvageAppraisalCycleKey(contractId: string, userId: string, sentAt: string | null): string {
  return stableHash(`${String(contractId).trim()}:salvage-appraisal:${userKey(userId)}:${sentAt || ""}`);
}

function salvageClientSubmissionId(cycleKey: string): string {
  // Same shape as every other Incoming claim; the Salvage form submits with it,
  // so reopening the form after a lost answer reaches the same report.
  return `auctioneer2-${stableHash(`${cycleKey}:${SALVAGE_REPORT_TYPE}`).slice(0, 40)}`;
}

// ── Auctioneer's list, cached per user like the other Incoming reads ──────

const SALVAGE_CACHE_TTL_MS = 15_000;
const SALVAGE_INCOMING_WAIT_MS = 1_500;
const SALVAGE_ROUTE_COOLDOWN_MS = 5 * 60_000;
type SalvageRead = { ok: boolean; appraisals: Auctioneer2SalvageAppraisal[] };
const salvageCaches = new Map<string, { at: number; appraisals: Auctioneer2SalvageAppraisal[] }>();
const salvagePromises = new Map<string, Promise<Auctioneer2SalvageAppraisal[]>>();
const salvageGenerations = new Map<string, number>();
let salvageRouteUnavailableUntil = 0;

export function clearSalvageAppraisalCacheForUser(userId: string) {
  const key = userKey(userId);
  salvageGenerations.set(key, (salvageGenerations.get(key) || 0) + 1);
  salvageCaches.delete(key);
  salvagePromises.delete(key);
}

export function clearSalvageAppraisalCacheForTests() {
  salvageCaches.clear();
  salvagePromises.clear();
  salvageGenerations.clear();
  salvageRouteUnavailableUntil = 0;
}

function fetchSalvageAppraisals(userId: string): Promise<Auctioneer2SalvageAppraisal[]> {
  const key = userKey(userId);
  const generation = salvageGenerations.get(key) || 0;
  const promise = listSalvageAppraisals(userId, { includeCompleted: true })
    .then((appraisals) => {
      // A claim or a returned report since this read started wins over it.
      if ((salvageGenerations.get(key) || 0) === generation && salvagePromises.get(key) === promise) {
        salvageCaches.set(key, { at: Date.now(), appraisals });
      }
      return appraisals;
    })
    .finally(() => {
      if (salvagePromises.get(key) === promise) salvagePromises.delete(key);
    });
  salvagePromises.set(key, promise);
  return promise;
}

/**
 * Never fails the Incoming list: an Auctioneer without this endpoint, or a
 * passing outage, leaves out new offers only. The user's own open Salvage
 * work is read from Mongo and is still listed.
 */
async function readSalvageAppraisals(userId: string, force: boolean): Promise<SalvageRead> {
  const key = userKey(userId);
  if (Date.now() < salvageRouteUnavailableUntil) return { ok: false, appraisals: [] };
  const cached = salvageCaches.get(key);
  if (!force && cached && Date.now() - cached.at < SALVAGE_CACHE_TTL_MS) {
    return { ok: true, appraisals: cached.appraisals };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const inFlight = !force ? salvagePromises.get(key) : undefined;
    const appraisals = await Promise.race([
      inFlight || fetchSalvageAppraisals(userId),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), SALVAGE_INCOMING_WAIT_MS); }),
    ]);
    return appraisals ? { ok: true, appraisals } : { ok: false, appraisals: [] };
  } catch (error) {
    if (error instanceof Auctioneer2ClientError) {
      if (error.upstreamStatus === 404 || error.upstreamStatus === 405 ||
        (error.code === "auctioneer2_invalid_response" && error.upstreamStatus === 200)) {
        salvageRouteUnavailableUntil = Date.now() + SALVAGE_ROUTE_COOLDOWN_MS;
      }
      console.warn("[Auctioneer2] Salvage Appraisals could not be read", { code: error.code, upstreamStatus: error.upstreamStatus });
    } else {
      console.error("[Auctioneer2] Salvage Appraisal read failed", { name: error instanceof Error ? error.name : "UnknownError" });
    }
    return { ok: false, appraisals: [] };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ── Incoming rows ─────────────────────────────────────────────────────────

function present<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === "string" && value.trim() ? ({ [key]: value.trim() } as Record<K, string>) : {};
}

function appraisalCustomerName(appraisal: { customer?: { name?: string | null; company?: string | null } | null }): string | undefined {
  // An insurer is usually entered as a company; a person as first and last name.
  return appraisal.customer?.company || appraisal.customer?.name || undefined;
}

/*
   DESCRIPTION IN INCOMING (owner 2026-12-03, Salvage contract 826081: "why
   did the description not flowing to Asset Insight even though i describe in
   Sch A?", then "Yes, show the items"). A Salvage row's Description is the
   appraisal's Schedule A items, written as for a "See Schedule A" contract
   (auctioneerScheduleADescription.ts): year, make and model, the item's own
   description when filled in, then the serial —
       "2011 Toyota (S/N 111111)"
       "2019 CAT 950M – Wheel loader (S/N CAT0950MXYZ); Shop tools"
   and past three items "A; B; C (+2 more)". The contract's own description shows only when no item has anything to
   show. Display only: the claimed work item, the Salvage form and what goes
   back to Auctioneer keep the office's words.
*/
export function salvageItemsDescription(items: unknown): string {
  if (!Array.isArray(items)) return "";
  return scheduleADescriptionFromItems(items.map((item: any, index) => ({
    year: item?.year,
    make: item?.make,
    model: item?.model,
    description: item?.description,
    serialNumber: item?.serialNumber,
    // Auctioneer numbers the items in Schedule A order.
    sortOrder: typeof item?.itemNumber === "number" && Number.isFinite(item.itemNumber) ? item.itemNumber : index + 1,
  })));
}

function salvageRowDescription(items: unknown, contractDescription: unknown): { description?: string } {
  const fromItems = salvageItemsDescription(items);
  return fromItems ? { description: fromItems } : present("description", contractDescription);
}

function isOpenSalvageWork(work: any): boolean {
  return ["claimed", "report_created"].includes(String(work?.status)) &&
    work?.delivery?.status !== "sent" && Boolean(work?.activeContractKey);
}

function isSentSalvageWork(work: any): boolean {
  return work?.status === "sent" || work?.delivery?.status === "sent";
}

function publicStatus(work: any): "claimed" | "report_created" | "sent" {
  if (isSentSalvageWork(work)) return "sent";
  if (work.status === "report_created" || work.linkedReportId) return "report_created";
  return "claimed";
}

export type PublicSalvageReturn = {
  /** awaiting_approval: the report exists but is not approved yet. */
  state: "awaiting_approval" | "pending" | "sending" | "failed" | "sent";
  error?: string;
  sentAt?: string;
  attempts?: number;
};

export function publicSalvageReturn(work: any): PublicSalvageReturn | undefined {
  const value: IAuctioneerSalvageReturn | undefined = work?.salvageReturn;
  if (!value) return work?.linkedReportId && !isSentSalvageWork(work) ? { state: "awaiting_approval" } : undefined;
  return {
    state: value.status,
    ...(value.status === "failed" && value.lastError ? { error: value.lastError } : {}),
    ...(value.sentAt ? { sentAt: new Date(value.sentAt).toISOString() } : {}),
    attempts: Number(value.attempts || 0),
  };
}

function publicClaimedBy(value: unknown): { id: string; name: string } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const id = String(record._id ?? record.id ?? "").trim();
  if (!id) return undefined;
  const name = [record.username, record.email].find((entry) => typeof entry === "string" && entry.trim());
  return { id, name: typeof name === "string" ? name.trim() : "Another user" };
}

function rowFromWork(work: any, userId: string) {
  const contract = work.contract || {};
  const claimedBy = publicClaimedBy(work.claimedBy);
  const salvageReturn = publicSalvageReturn(work);
  return {
    cycleKey: String(work.cycleKey),
    contractId: String(contract.id),
    // The phone app refuses a whole list with an empty contract number.
    contractNo: String(contract.contractNo || contract.id),
    ...present("customerName", contract.customerName),
    ...salvageRowDescription(work.salvageAppraisal?.items, contract.description),
    ...present("eventTitle", contract.eventTitle),
    ...present("eventDate", contract.eventDate),
    ...present("location", contract.location),
    kind: SALVAGE_APPRAISAL_KIND,
    lotCount: Array.isArray(work.salvageAppraisal?.items) ? work.salvageAppraisal.items.length : 0,
    pendingLotCount: 0,
    status: publicStatus(work),
    claimedByMe: true,
    assignedUser: { id: userId, ...(claimedBy?.name ? { name: claimedBy.name } : {}) },
    assignedToCurrentUser: true,
    ...(claimedBy ? { claimedBy } : {}),
    workItemId: String(work._id),
    selectedReportType: SALVAGE_REPORT_TYPE,
    ...(work.linkedReportId ? { reportId: String(work.linkedReportId) } : {}),
    ...(salvageReturn ? { salvageReturn } : {}),
  };
}

function offerRow(appraisal: Auctioneer2SalvageAppraisal, cycleKey: string, userId: string) {
  return {
    cycleKey,
    contractId: appraisal.contractId,
    contractNo: appraisal.contractNumber || appraisal.contractId,
    ...present("customerName", appraisalCustomerName(appraisal)),
    ...salvageRowDescription(appraisal.items, appraisal.description),
    ...present("eventTitle", appraisal.event?.title),
    ...present("eventDate", appraisal.event?.eventDate),
    ...present("location", appraisal.taxJurisdiction),
    kind: SALVAGE_APPRAISAL_KIND,
    lotCount: appraisal.items.length,
    pendingLotCount: 0,
    status: "available" as const,
    claimedByMe: false,
    assignedUser: { id: userId },
    assignedToCurrentUser: true,
  };
}

/** Background sends in flight, so tests (and shutdown) can wait for them. */
const backgroundSends = new Set<Promise<unknown>>();
function sendInBackground(workItemId: string) {
  const promise = sendSalvageAppraisalReturn(workItemId)
    .catch((error) => {
      console.error("[Auctioneer2] Salvage report return failed to run", { workItemId, name: error instanceof Error ? error.name : "UnknownError" });
    })
    .finally(() => backgroundSends.delete(promise));
  backgroundSends.add(promise);
}

export async function waitForSalvageReturnsForTests() {
  while (backgroundSends.size) await Promise.allSettled([...backgroundSends]);
}

/**
 * This user's Salvage Appraisal rows for Incoming. Never rejects: any failure
 * here leaves the ordinary Incoming list exactly as it would have been.
 */
export async function salvageAppraisalIncomingRows(userId: string, force: boolean) {
  try {
    const read = await readSalvageAppraisals(userId, force);
    const contractIds = [...new Set(read.appraisals.map((appraisal) => appraisal.contractId))];
    const own: any[] = await AuctioneerWorkItem.find({
      claimedBy: userId,
      kind: SALVAGE_APPRAISAL_KIND,
      $or: [
        { status: { $in: ["claimed", "report_created"] } },
        ...(contractIds.length ? [{ "contract.id": { $in: contractIds } }] : []),
      ],
    })
      .populate("claimedBy", "username email")
      .sort({ createdAt: -1 })
      .lean();

    // An approved report whose send was interrupted (restart, crash) resumes here.
    const now = Date.now();
    for (const work of own) {
      const state = work.salvageReturn?.status;
      const leaseExpired = state === "sending" && (!work.salvageReturn.leaseUntil || new Date(work.salvageReturn.leaseUntil).getTime() < now);
      if (state === "pending" || leaseExpired) sendInBackground(String(work._id));
    }

    const rows: any[] = [];
    const listed = new Set<string>();
    for (const appraisal of read.appraisals) {
      const cycleKey = salvageAppraisalCycleKey(appraisal.contractId, userId, appraisal.sentAt);
      const work = own.find((item) => item.cycleKey === cycleKey);
      if (work) {
        listed.add(String(work._id));
        rows.push(rowFromWork(work, userId));
        continue;
      }
      if (appraisal.status !== "assigned") continue;
      // Pushed again while the earlier push is still open here: that open
      // work is what the user continues (listed below), not a second report.
      if (own.some((item) => item.contract?.id === appraisal.contractId && isOpenSalvageWork(item))) continue;
      rows.push(offerRow(appraisal, cycleKey, userId));
    }
    // Open work Auctioneer no longer lists (or could not be read just now)
    // stays visible so the user can finish or release it.
    for (const work of own) {
      if (!listed.has(String(work._id)) && isOpenSalvageWork(work)) rows.push(rowFromWork(work, userId));
    }
    return rows;
  } catch (error) {
    console.error("[Auctioneer2] Salvage Appraisal rows skipped for this read", { name: error instanceof Error ? error.name : "UnknownError" });
    return [];
  }
}

/** True when this cycle is a Salvage Appraisal this user was offered (cache only, no upstream call). */
export function isKnownSalvageAppraisalCycle(cycleKey: string, userId: string): boolean {
  const cached = salvageCaches.get(userKey(userId));
  return Boolean(cached?.appraisals.some((appraisal) =>
    salvageAppraisalCycleKey(appraisal.contractId, userId, appraisal.sentAt) === cycleKey));
}

// ── Claim ─────────────────────────────────────────────────────────────────

function claimPayload(work: any) {
  return {
    workItemId: String(work._id),
    cycleKey: String(work.cycleKey),
    kind: work.kind,
    reportType: work.selectedReportType,
    clientSubmissionId: work.clientSubmissionId,
    status: "claimed" as const,
  };
}

function domainError(message: string, statusCode: number, code: string) {
  return new Auctioneer2ClientError(message, { statusCode, code });
}

async function requireCurrentSalvageAssignment(work: any, userId: string, includeCompleted = false) {
  const sentAt = work.salvageAppraisal?.sentAt;
  if (!work.assignmentUserId || !sameUser(work.assignmentUserId, userId) || !sentAt || !Number.isFinite(Date.parse(sentAt))) {
    throw domainError("This Salvage Appraisal's assignment could not be verified. Reopen it from Incoming.", 409, "salvage_assignment_changed");
  }
  const appraisals = await listSalvageAppraisals(userId, { includeCompleted });
  if (!appraisals.some((appraisal) => appraisal.contractId === String(work.contract?.id) &&
    appraisal.sentAt === sentAt && (appraisal.status === "assigned" || (includeCompleted && appraisal.status === "completed")))) {
    throw domainError("Auctioneer 2.0 no longer assigns this Salvage Appraisal to this user. Refresh Incoming or ask the office to verify the assignment.", 409, "salvage_assignment_changed");
  }
}

function appraisalSnapshot(appraisal: Auctioneer2SalvageAppraisal) {
  return {
    contractNumber: appraisal.contractNumber,
    description: appraisal.description,
    contractDate: appraisal.contractDate,
    notes: appraisal.notes,
    taxJurisdiction: appraisal.taxJurisdiction,
    currency: appraisal.currency,
    sentAt: appraisal.sentAt,
    sentBy: appraisal.sentBy,
    customer: appraisal.customer ? { ...appraisal.customer } : null,
    event: appraisal.event ? { ...appraisal.event } : null,
    items: appraisal.items.map((item) => ({ ...item })),
  };
}

/**
 * Claims an offered Salvage Appraisal. Work is created only from Auctioneer's
 * current answer, never a cached one, exactly like a Proposal list claim.
 */
export async function claimSalvageAppraisal(cycleKey: string, userId: string) {
  if (!Types.ObjectId.isValid(userId)) throw domainError("The authenticated user is invalid.", 401, "invalid_user");
  const assignable = await User.exists({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } });
  if (!assignable) {
    throw domainError("The assigned Asset Insight user is no longer available.", 409, "auctioneer_assignee_unavailable");
  }

  const existing = await AuctioneerWorkItem.findOne({ cycleKey });
  if (existing) {
    if (!sameUser(existing.claimedBy, userId)) {
      throw domainError("This incoming contract is already claimed.", 409, "auctioneer_already_claimed");
    }
    if (existing.selectedReportType !== SALVAGE_REPORT_TYPE) {
      throw domainError("The report type is already locked for this incoming contract.", 409, "auctioneer_report_type_locked");
    }
    if (!isOpenSalvageWork(existing)) {
      throw domainError("This Auctioneer work item has already been sent and cannot be claimed again.", 409, "auctioneer_work_item_closed");
    }
    return claimPayload(existing);
  }

  clearSalvageAppraisalCacheForUser(userId);
  const appraisals = await fetchSalvageAppraisals(userId);
  const appraisal = appraisals.find((candidate) =>
    candidate.status === "assigned" &&
    salvageAppraisalCycleKey(candidate.contractId, userId, candidate.sentAt) === cycleKey);
  if (!appraisal?.sentAt || !Number.isFinite(Date.parse(appraisal.sentAt))) {
    throw domainError("This Salvage Appraisal is no longer assigned to you. Refresh Incoming.", 404, "auctioneer_incoming_not_found");
  }
  const open = await AuctioneerWorkItem.exists({
    claimedBy: userId,
    kind: SALVAGE_APPRAISAL_KIND,
    "contract.id": appraisal.contractId,
    status: { $in: ["claimed", "report_created"] },
    activeContractKey: { $type: "string" },
  });
  if (open) {
    throw domainError("You already have this Salvage Appraisal open. Refresh Incoming to continue it.", 409, "auctioneer_already_claimed");
  }

  const activeContractKey = auctioneer2ActiveContractKey(appraisal.contractId, userId, SALVAGE_APPRAISAL_KIND);
  const customerName = appraisalCustomerName(appraisal);
  try {
    const created = await AuctioneerWorkItem.create({
      source: "auctioneer2",
      cycleKey,
      activeContractKey,
      assignmentUserId: new Types.ObjectId(userId),
      contract: {
        id: appraisal.contractId,
        contractNo: appraisal.contractNumber || appraisal.contractId,
        ...(customerName ? { customerName } : {}),
        ...(appraisal.description ? { description: appraisal.description } : {}),
        ...(appraisal.event?.title ? { eventTitle: appraisal.event.title } : {}),
        ...(appraisal.event?.eventDate ? { eventDate: appraisal.event.eventDate } : {}),
        ...(appraisal.taxJurisdiction ? { location: appraisal.taxJurisdiction } : {}),
        currency: appraisal.currency,
      },
      kind: SALVAGE_APPRAISAL_KIND,
      snapshot: {
        contract: { ...appraisal, contractType: "SalvageAppraisal" },
        event: appraisal.event ? { ...appraisal.event } : {},
        customer: appraisal.customer ? { ...appraisal.customer } : {},
        tasks: [],
        lots: [],
        capturedAt: new Date(),
      },
      salvageAppraisal: appraisalSnapshot(appraisal),
      claimedBy: new Types.ObjectId(userId),
      claimedAt: new Date(),
      selectedReportType: SALVAGE_REPORT_TYPE,
      clientSubmissionId: salvageClientSubmissionId(cycleKey),
      status: "claimed",
      delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [], reconciliation: { required: false } },
    });
    clearSalvageAppraisalCacheForUser(userId);
    return claimPayload(created);
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const winner = await AuctioneerWorkItem.findOne({ $or: [{ cycleKey }, { activeContractKey }] });
    if (winner && winner.cycleKey === cycleKey && sameUser(winner.claimedBy, userId)) return claimPayload(winner);
    throw domainError("This incoming contract is already claimed.", 409, "auctioneer_already_claimed");
  }
}

// ── Setup for the Salvage form ────────────────────────────────────────────

/** What the Salvage form needs to open an Incoming Salvage Appraisal. */
export function salvageAppraisalSetup(work: any) {
  const contract = work.contract || {};
  const appraisal = work.salvageAppraisal || {};
  const salvageReturn = publicSalvageReturn(work);
  return {
    workItemId: String(work._id),
    cycleKey: String(work.cycleKey),
    kind: SALVAGE_APPRAISAL_KIND,
    reportType: SALVAGE_REPORT_TYPE,
    clientSubmissionId: String(work.clientSubmissionId),
    status: work.status,
    reportId: work.linkedReportId ? String(work.linkedReportId) : null,
    // Always present for every work item; a Salvage Appraisal has no lots.
    requiresScheduleAItem: false,
    scheduleAChoices: [],
    canResumeUpload: false,
    contract: {
      id: String(contract.id),
      contractNo: String(contract.contractNo || contract.id),
      ...present("customerName", contract.customerName),
      ...present("description", contract.description),
      ...present("eventTitle", contract.eventTitle),
      ...present("eventDate", contract.eventDate),
      ...present("location", contract.location),
      ...present("currency", contract.currency),
    },
    lots: [],
    salvageAppraisal: {
      contractNumber: appraisal.contractNumber ?? null,
      description: appraisal.description ?? null,
      contractDate: appraisal.contractDate ?? null,
      notes: appraisal.notes ?? null,
      taxJurisdiction: appraisal.taxJurisdiction ?? null,
      currency: appraisal.currency === "USD" ? "USD" : "CAD",
      sentAt: appraisal.sentAt ?? null,
      sentBy: appraisal.sentBy ?? null,
      customer: appraisal.customer ?? null,
      event: appraisal.event ?? null,
      items: Array.isArray(appraisal.items) ? appraisal.items : [],
    },
    ...(salvageReturn ? { salvageReturn } : {}),
  };
}

// ── The Salvage form's report names its work item ─────────────────────────

/**
 * Checked before a Salvage report is accepted for an Incoming work item: the
 * work must be this user's open Salvage Appraisal and the report must use the
 * work item's own submission id, so one work item can only ever make one
 * report (the report id is derived from that submission id).
 */
export async function assertSalvageAppraisalWorkForReport(workItemId: string, userId: string, clientSubmissionId: unknown) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw domainError("This Salvage Appraisal was not found. Reopen it from Incoming.", 404, "work_item_not_found");
  }
  const work = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, kind: SALVAGE_APPRAISAL_KIND }).lean();
  if (!work || work.selectedReportType !== SALVAGE_REPORT_TYPE) {
    throw domainError("This Salvage Appraisal was not found. Reopen it from Incoming.", 404, "work_item_not_found");
  }
  if (!isOpenSalvageWork(work)) {
    throw domainError("This Salvage Appraisal has already been sent back to Auctioneer 2.0.", 409, "auctioneer_work_item_closed");
  }
  if (clientSubmissionId !== work.clientSubmissionId) {
    throw domainError("This report does not belong to that Salvage Appraisal. Reopen it from Incoming.", 409, "auctioneer_report_type_mismatch");
  }
  await requireCurrentSalvageAssignment(work, userId);
  return work;
}

/** Links the created report to its work item. Idempotent for the same report. */
export async function linkSalvageReportToWorkItem(workItemId: string, userId: string, reportId: string) {
  if (!Types.ObjectId.isValid(workItemId) || !Types.ObjectId.isValid(reportId)) {
    throw domainError("The linked report is invalid.", 400, "invalid_report_id");
  }
  const parent = await SalvageReport.findById(reportId).select("user auctioneerWorkItem client_submission_id").lean();
  if (!parent?.client_submission_id || !sameUser(parent.user, userId) || String(parent.auctioneerWorkItem) !== workItemId) {
    throw domainError("This Salvage report does not belong to that work item.", 409, "auctioneer_report_already_linked");
  }
  const linked = await AuctioneerWorkItem.findOneAndUpdate(
    {
      _id: workItemId,
      claimedBy: userId,
      kind: SALVAGE_APPRAISAL_KIND,
      selectedReportType: SALVAGE_REPORT_TYPE,
      clientSubmissionId: parent.client_submission_id,
      linkedReportId: { $exists: false },
      status: "claimed",
    },
    { $set: { linkedReportId: new Types.ObjectId(reportId), linkedReportModel: "SalvageReport", status: "report_created" } },
    { returnDocument: "after" }
  );
  if (linked) {
    clearSalvageAppraisalCacheForUser(userId);
    return linked;
  }
  const current = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId });
  if (current?.linkedReportId && String(current.linkedReportId) === reportId && current.clientSubmissionId === parent.client_submission_id) return current;
  throw domainError("This Salvage Appraisal already has a report.", 409, "auctioneer_report_already_linked");
}

// ── The approved PDF back to Auctioneer ───────────────────────────────────

const SEND_LEASE_MS = 5 * 60 * 1000;

type CurrentPdf = { parent: any; pdfRow: any; generation: string };

/** The report's current, approved and released PDF, or the reason there is none. */
async function currentApprovedSalvagePdf(reportId: unknown): Promise<CurrentPdf | { reason: string }> {
  const parent: any = await SalvageReport.findById(reportId).select("+client_submission_id").lean();
  if (!parent) return { reason: "The Salvage report no longer exists." };
  const pdfId = parent.artifact_ids?.pdf;
  if (!parent.workflow_version || !parent.files?.pdf || !pdfId) {
    return { reason: "The Salvage report's files are not ready yet." };
  }
  const pdfRow: any = await PdfReport.findById(pdfId).lean();
  const { getReportDownloadAccess, isCurrentSalvagePdfArtifact } = await releaseChecks();
  if (!pdfRow || pdfRow.reportModel !== "SalvageReport" || pdfRow.reportType !== "Salvage" || pdfRow.fileType !== "pdf" ||
    String(pdfRow.report) !== String(parent._id) || !isCurrentSalvagePdfArtifact(pdfRow, parent)) {
    return { reason: "The Salvage report was changed after approval. It is sent again once the new version is approved." };
  }
  if (pdfRow.approvalStatus !== "approved" || !getReportDownloadAccess(pdfRow).allowed) {
    return { reason: "The Salvage report is not approved yet. It is sent to Auctioneer 2.0 once an admin approves it." };
  }
  return { parent, pdfRow, generation: String(pdfRow.artifact_generation || parent.artifact_generation || "") };
}

/** The work item for a Salvage report; repairs a link lost after the report was created. */
async function workItemForReport(reportId: string) {
  const linked = await AuctioneerWorkItem.findOne({ linkedReportId: reportId, kind: SALVAGE_APPRAISAL_KIND });
  if (linked) return linked;
  const parent: any = await SalvageReport.findById(reportId).select("user auctioneerWorkItem").lean();
  if (!parent?.auctioneerWorkItem) return null;
  try {
    return await linkSalvageReportToWorkItem(String(parent.auctioneerWorkItem), String(parent.user), reportId);
  } catch (error) {
    console.warn("[Auctioneer2] Salvage report could not be linked to its work item", {
      reportId, code: error instanceof Auctioneer2ClientError ? error.code : "unknown",
    });
    return null;
  }
}

/**
 * Called when a Salvage report group is approved or released. A report made
 * from Incoming has its current PDF queued for Auctioneer and the send started
 * in the background; every other Salvage report is left alone. Never throws.
 */
export async function queueSalvageAppraisalReturnForReport(reportId: string, options: { awaitSend?: boolean } = {}) {
  try {
    if (!Types.ObjectId.isValid(reportId)) return { queued: false as const };
    const work = await workItemForReport(reportId);
    if (!work) return { queued: false as const };
    const current = await currentApprovedSalvagePdf(reportId);
    if (!("pdfRow" in current)) return { queued: false as const, reason: current.reason };
    if (!sameUser(current.parent.user, String(work.claimedBy)) || String(current.parent.auctioneerWorkItem) !== String(work._id) ||
      current.parent.client_submission_id !== work.clientSubmissionId) return { queued: false as const };
    // A newer approved generation is sent again; the same one only when its
    // last attempt failed (approving again acts as a retry).
    await AuctioneerWorkItem.updateOne(
      {
        _id: work._id,
        kind: SALVAGE_APPRAISAL_KIND,
        selectedReportType: SALVAGE_REPORT_TYPE,
        linkedReportId: current.parent._id,
        $or: [
          { salvageReturn: { $exists: false } },
          { "salvageReturn.artifactGeneration": { $ne: current.generation } },
          { "salvageReturn.status": "failed" },
        ],
      },
      [{
        $set: {
          salvageReturn: { $mergeObjects: ["$salvageReturn", {
            // Leave an in-flight sender's lease in place when approval
            // queues a new generation. That sender will release the lease
            // before the new generation can go to Auctioneer.
            status: { $cond: [{ $and: [
              { $eq: ["$salvageReturn.status", "sending"] },
              { $gt: ["$salvageReturn.leaseUntil", new Date()] },
            ] }, "sending", "pending"] },
            reportId: new Types.ObjectId(reportId),
            artifactGeneration: { $literal: current.generation },
            attempts: { $ifNull: ["$salvageReturn.attempts", 0] },
            queuedAt: new Date(),
          }] },
        },
      }],
      { updatePipeline: true }
    );
    clearSalvageAppraisalCacheForUser(String(work.claimedBy));
    if (options.awaitSend) await sendSalvageAppraisalReturn(String(work._id));
    else sendInBackground(String(work._id));
    return { queued: true as const, workItemId: String(work._id) };
  } catch (error) {
    console.error("[Auctioneer2] Salvage report return could not be queued", { reportId, name: error instanceof Error ? error.name : "UnknownError" });
    return { queued: false as const };
  }
}

function completedByFor(user: { username?: string | null }): string {
  return user.username?.trim().slice(0, 200) || "Asset Insight";
}

function returnErrorMessage(error: unknown): string {
  if (error instanceof Auctioneer2ClientError) return error.message;
  return "The Salvage report PDF could not be read from storage. Retry; if it fails again, regenerate the report's files and approve it again.";
}

/**
 * Sends the queued PDF once: a lease makes sure only one sender uploads it,
 * and only the sender holding the lease records the outcome, so a newer
 * generation queued meanwhile is never marked sent by an older upload.
 */
export async function sendSalvageAppraisalReturn(workItemId: string, options: { includeFailed?: boolean } = {}) {
  if (!Types.ObjectId.isValid(workItemId)) return null;
  const now = new Date();
  const leaseToken = randomUUID();
  const states: Record<string, unknown>[] = [
    { "salvageReturn.status": "pending" },
    { "salvageReturn.status": "sending", "salvageReturn.leaseUntil": { $lt: now } },
    ...(options.includeFailed ? [{ "salvageReturn.status": "failed" }] : []),
  ];
  const work: any = await AuctioneerWorkItem.findOneAndUpdate(
    { _id: workItemId, kind: SALVAGE_APPRAISAL_KIND, $or: states },
    {
      $set: {
        "salvageReturn.status": "sending",
        "salvageReturn.leaseToken": leaseToken,
        "salvageReturn.leaseUntil": new Date(now.getTime() + SEND_LEASE_MS),
        "salvageReturn.lastAttemptAt": now,
      },
      $inc: { "salvageReturn.attempts": 1 },
    },
    { returnDocument: "after" }
  ).lean();
  if (!work) return null;
  const userId = String(work.claimedBy);
  const generation = String(work.salvageReturn?.artifactGeneration || "");
  const lease = { _id: work._id, claimedBy: work.claimedBy, linkedReportId: work.linkedReportId, "salvageReturn.leaseToken": leaseToken };
  const fence = { ...lease, "salvageReturn.artifactGeneration": generation };
  const nextGeneration = async () => {
    const next = await AuctioneerWorkItem.updateOne({ ...lease, "salvageReturn.artifactGeneration": { $ne: generation } }, {
      $set: { "salvageReturn.status": "pending" },
      $unset: { "salvageReturn.leaseToken": 1, "salvageReturn.leaseUntil": 1 },
    });
    if (next.modifiedCount === 1) sendInBackground(workItemId);
    return null;
  };
  const fail = async (message: string, ambiguous = false) => {
    const failed = await AuctioneerWorkItem.updateOne(ambiguous ? lease : fence, {
      $set: {
        "salvageReturn.status": "failed",
        "salvageReturn.lastError": message,
        "salvageReturn.failedAt": new Date(),
        ...(ambiguous ? { "salvageReturn.ambiguousArtifactGeneration": generation } : {}),
      },
      $unset: { "salvageReturn.leaseToken": 1, "salvageReturn.leaseUntil": 1 },
    });
    if (failed.modifiedCount !== 1) return nextGeneration();
    clearSalvageAppraisalCacheForUser(userId);
    return { status: "failed" as const, error: message };
  };

  let posting = false;
  try {
    const reportId = String(work.salvageReturn?.reportId || work.linkedReportId || "");
    if (!generation || work.selectedReportType !== SALVAGE_REPORT_TYPE || !work.linkedReportId || String(work.linkedReportId) !== reportId) {
      return await fail("This Salvage report is no longer the one linked to the Salvage Appraisal. Reopen it from Incoming.");
    }
    if (work.salvageReturn.ambiguousArtifactGeneration && work.salvageReturn.ambiguousArtifactGeneration !== generation) {
      return await fail("Auctioneer did not confirm an earlier PDF upload. Ask the office to verify the existing file before sending a newer version.");
    }
    const current = await currentApprovedSalvagePdf(reportId);
    if (!("pdfRow" in current)) return await fail(current.reason);
    if (current.generation !== generation || !sameUser(current.parent.user, userId) ||
      String(current.parent.auctioneerWorkItem) !== workItemId || current.parent.client_submission_id !== work.clientSubmissionId) {
      return await fail("This PDF no longer matches the approved Salvage report for this work item. Refresh and try again.");
    }
    const location = resolveR2ObjectLocationFromUrl(String(current.parent.files.pdf));
    if (!location) return await fail("The Salvage report PDF's storage location is not recognised. Regenerate the report's files and approve it again.");
    const bytes = await readR2ObjectBuffer(location.bucketName, location.key, SALVAGE_REPORT_PDF_MAX_BYTES);
    if (!isPdf(bytes)) return await fail("The stored Salvage report file is not a PDF. Regenerate the report's files and approve it again.");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const user = await User.findOne({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } }).select("username").lean();
    if (!user) return await fail("This Salvage Appraisal's user is no longer available. Ask the office to check the assignment.");
    await requireCurrentSalvageAssignment(work, userId, true);
    const latest = await currentApprovedSalvagePdf(reportId);
    if (!("pdfRow" in latest)) return await fail(latest.reason);
    if (latest.generation !== generation || String(latest.pdfRow._id) !== String(current.pdfRow._id) || latest.parent.files.pdf !== current.parent.files.pdf ||
      !sameUser(latest.parent.user, userId) || String(latest.parent.auctioneerWorkItem) !== workItemId || latest.parent.client_submission_id !== work.clientSubmissionId) {
      return await fail("The approved PDF changed before it could be sent. Refresh and try again.");
    }
    const readyAt = new Date();
    const ready = await AuctioneerWorkItem.updateOne({ ...fence, "salvageReturn.leaseUntil": { $gt: readyAt } }, {
      $set: { "salvageReturn.leaseUntil": new Date(readyAt.getTime() + SEND_LEASE_MS) },
    });
    if (ready.matchedCount !== 1) return nextGeneration();
    const filename = String(current.pdfRow.filename || `salvage-appraisal-${work.contract?.contractNo || work.contract?.id}.pdf`);
    posting = true;
    const stored = await uploadSalvageAppraisalReportPdf(String(work.contract.id), { bytes, filename }, completedByFor(user));
    posting = false;
    const sentAt = new Date();
    const recorded = await AuctioneerWorkItem.updateOne(fence, {
      $set: {
        "salvageReturn.status": "sent",
        "salvageReturn.artifactGeneration": current.generation,
        "salvageReturn.sha256": sha256,
        "salvageReturn.filename": filename,
        "salvageReturn.alreadyStored": stored.alreadyStored,
        "salvageReturn.sentAt": sentAt,
        ...(stored.folderFileId ? { "salvageReturn.folderFileId": stored.folderFileId } : {}),
        ...(stored.fileUrl ? { "salvageReturn.fileUrl": stored.fileUrl } : {}),
        // Finished like any other delivered Incoming work.
        status: "sent",
        "delivery.status": "sent",
        "delivery.completedAt": sentAt,
      },
      $inc: { "delivery.attempts": 1 },
      $unset: {
        activeContractKey: 1,
        "salvageReturn.leaseToken": 1,
        "salvageReturn.leaseUntil": 1,
        "salvageReturn.lastError": 1,
        "salvageReturn.failedAt": 1,
        "salvageReturn.ambiguousArtifactGeneration": 1,
        "delivery.lastError": 1,
      },
    });
    if (recorded.modifiedCount !== 1) return nextGeneration();
    clearSalvageAppraisalCacheForUser(userId);
    return { status: "sent" as const, alreadyStored: stored.alreadyStored };
  } catch (error) {
    if (!(error instanceof Auctioneer2ClientError)) {
      console.error("[Auctioneer2] Salvage report PDF could not be prepared", { workItemId, name: error instanceof Error ? error.name : "UnknownError" });
    }
    const ambiguous = posting && (!(error instanceof Auctioneer2ClientError) || error.ambiguousWrite || error.code === "auctioneer2_invalid_response");
    return await fail(returnErrorMessage(error), ambiguous);
  }
}

/**
 * The user's Retry: sends the approved PDF again now and answers with the
 * outcome. A report not approved yet is refused with the reason.
 */
export async function retrySalvageAppraisalReturn(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId)) throw domainError("Work item not found.", 404, "work_item_not_found");
  const work: any = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, kind: SALVAGE_APPRAISAL_KIND }).lean();
  if (!work) throw domainError("Work item not found.", 404, "work_item_not_found");
  if (!work.linkedReportId) {
    throw domainError("Create the Salvage report first. It is sent to Auctioneer 2.0 once an admin approves it.", 409, "salvage_report_missing");
  }
  const state = work.salvageReturn?.status;
  if (!state || state === "failed") {
    const current = await currentApprovedSalvagePdf(work.linkedReportId);
    if (!("pdfRow" in current)) throw domainError(current.reason, 409, "salvage_report_not_approved");
    const queued = await queueSalvageAppraisalReturnForReport(String(work.linkedReportId), { awaitSend: true });
    if (!queued.queued) throw domainError("The Salvage report could not be queued for Auctioneer 2.0. Retry.", 409, "salvage_report_not_queued");
  } else if (state === "pending" || state === "sending") {
    // Only an expired lease is taken over; a send in progress is left alone.
    await sendSalvageAppraisalReturn(workItemId);
  }
  // "sent": nothing to do; the answer below shows it.
  const after: any = await AuctioneerWorkItem.findById(workItemId).lean();
  clearSalvageAppraisalCacheForUser(userId);
  return {
    workItemId,
    status: after ? publicStatus(after) : "report_created",
    salvageReturn: after ? publicSalvageReturn(after) : undefined,
  };
}
