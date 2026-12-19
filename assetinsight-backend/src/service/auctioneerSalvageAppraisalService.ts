/*
   ── APPRAISALS FROM AUCTIONEER 2.0 (owner 2026-12-03, reworked 2026-12-04) ──

   "Auctioneer 2.0 has a new contract type, Salvage Appraisal ... This goes
   straight to asset insight and when the user is completed, the pdf reports
   comes back to the contract as others."

   Owner 2026-12-04:
     "Just Appraisal, remove salvage."
     "Allow for Push to Asset Insight to send to Multi People."
     "In Asset Insight, the multi people doing same report can merge."

   An Appraisal is pushed to one or more Asset Insight users. It is never
   signed and never becomes lots, so it is listed apart from Auctioneer's
   ordinary contracts (GET /salvage-appraisals) and its finished report goes
   back as one PDF. Users read "Appraisal"; the stored kind
   ("salvageAppraisal"), field names and Auctioneer's route keep their names.

     1. Incoming offers it with kind "salvageAppraisal", naming the other
        people it was pushed to ("Also with").
     2. Each person claims their own work item by the same rules as other
        Incoming work (one cycle key per push, one open item per contract and
        user, duplicate-key recovery for double claims). It is worked as an
        Asset report (report type "asset", fixed).
     3. The Asset form opens with the contract's details (customer, contract
        number, sale, one lot per Schedule A item). The report goes through
        the ordinary Incoming Asset path: it names the work item
        (AssetReport.auctioneerWorkItem) and the work item links back
        (linkedReportId, model AssetReport). No lot is ever delivered:
        Auctioneer refuses lots for an Appraisal (SALVAGE_APPRAISAL_NO_LOTS),
        and the lot-delivery functions refuse or skip this kind.
     4. The people's Asset reports may be merged into one (Reports > Merge).
        The merged report has no work item of its own; its source reports
        lead to each person's work item (appraisalTargetForAssetReport).
     5. When the report (a person's own, or the merged one) is approved and
        released, Incoming shows it ready and the user sends it (owner
        2026-12-05, "we need to send them back like lot listing, Asset":
        nothing goes back by itself any more). Its current Asset PDF is
        uploaded ONCE to POST /salvage-appraisals/:contractId/report-pdf by
        one work item, the "carrier". Auctioneer finishes the Appraisal for everyone when the
        first report comes back, so every other person's open work item on
        the contract is then marked sent with it (sentWithWorkItemId) and
        never uploads by itself. A report that was merged into another goes
        back only as part of that merged report. Auctioneer stores the same
        bytes once, so a retry is always safe; a failure is kept on the
        carrier (salvageReturn) and shown in Incoming with a Retry button.

   Work claimed on 2026-12-03 as a Salvage report (selectedReportType
   "salvage", SalvageReport) still finishes the way it began. Since
   2026-12-19 an Appraisal pushed to one person may be claimed that way again
   (SALVAGE AGAIN, FOR ONE PERSON, below).

   This module deliberately does not import auctioneer2IntegrationService (that
   service imports this one), and its domain errors are Auctioneer2ClientError,
   which every Auctioneer route already maps to its status and code.
*/
import { createHash, randomUUID } from "node:crypto";
import { Types } from "mongoose";
import AuctioneerWorkItem, {
  type IAuctioneerSalvageReturn,
} from "../models/auctioneerWorkItem.model.js";
import AssetReport from "../models/asset.model.js";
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
import { withAuctioneerContractOperation } from "./auctioneerContractCloseService.js";
import type { ReportSubmissionAdmissionLease } from "./reportSubmissionAdmissionService.js";
import { auctioneer2ActiveContractKey } from "../utils/auctioneer2WorkItemKeys.js";
import { normalizeReportContractKey } from "../utils/reportContractIdentity.js";
import { readR2ObjectBuffer, resolveR2ObjectLocationFromUrl } from "../utils/r2Storage/r2Upload.js";
import { salvageReportIdFor } from "../utils/salvageReportId.js";
import { auctioneerReportPdfMaxBytes, auctioneerReportPdfMaxMb } from "../utils/auctioneerReportPdfLimit.js";

/*
   The release checks are read when a report is sent, not when this module
   loads: reportReleaseService pulls in the mail client and imports the
   integration service, which imports this module for Incoming.
*/
const releaseChecks = () => import("./reportReleaseService.js");

export const SALVAGE_APPRAISAL_KIND = "salvageAppraisal" as const;
/** Owner 2026-12-04, "Just Appraisal, remove salvage": an Appraisal is an Asset report. */
export const APPRAISAL_REPORT_TYPE = "asset" as const;
/**
 * Work claimed on 2026-12-03, before Appraisals became Asset reports, and
 * since 2026-12-19 an Appraisal pushed to one person who chooses Salvage.
 */
export const SALVAGE_REPORT_TYPE = "salvage" as const;
type AppraisalReportType = typeof APPRAISAL_REPORT_TYPE | typeof SALVAGE_REPORT_TYPE;

/** The report type an offered Appraisal opens as unless the person chooses another. */
function appraisalReportType(appraisal: Auctioneer2SalvageAppraisal): AppraisalReportType {
  return appraisal.assignedUsers ? APPRAISAL_REPORT_TYPE : SALVAGE_REPORT_TYPE;
}

/*
   SALVAGE AGAIN, FOR ONE PERSON (owner 2026-12-19)

   On the phone's Incoming card for an Appraisal: "can the add Salvage option
   so user can do salvage report?", "Remove the Lot Listing", "Since this
   report came through Appraisal in A2", and "A Salvage report can't merge
   with Asset reports and Salvage is only done by one person. No need for
   merging."

   So an Appraisal pushed to one person may be claimed as an Asset report or
   as a Salvage report; one pushed to several people stays an Asset report so
   their reports can merge. A Salvage report goes back the way the 2026-12-03
   ones do (salvageReturnPlan). The offer names the choices (reportTypes).
*/
function appraisalReportTypes(appraisal: Auctioneer2SalvageAppraisal): AppraisalReportType[] {
  if (!appraisal.assignedUsers) return [SALVAGE_REPORT_TYPE];
  return appraisal.assignedUsers.length <= 1
    ? [APPRAISAL_REPORT_TYPE, SALVAGE_REPORT_TYPE]
    : [APPRAISAL_REPORT_TYPE];
}

/** Auctioneer's limit for the report upload (its MAX_CONDITION_REPORT_PDF_BYTES). */
/** Auctioneer 2.0's limit for a returned report PDF: 25 MB until it takes 50 (utils/auctioneerReportPdfLimit.ts). */
const pdfTooLarge = () => `The report PDF is larger than the ${auctioneerReportPdfMaxMb()} MB Auctioneer 2.0 accepts. Remove some photos or appendices, create the report files again and have it approved and released, then press Send.`;
/** A report type as the apps name it. */
const reportTypeName = (type: unknown) => type === SALVAGE_REPORT_TYPE ? "Salvage" : type === APPRAISAL_REPORT_TYPE ? "Asset" : "Lot Listing";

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

function plainId(value: unknown): string {
  const id = value && typeof value === "object" && "_id" in (value as any) ? (value as any)._id : value;
  return String(id ?? "");
}

/**
 * One offer per push: Auctioneer stamps each push with sentAt, so pushing the
 * same contract again after its report came back is a new piece of work with
 * a new key, and a delivered work item's key is never reused.
 */
export function salvageAppraisalCycleKey(contractId: string, userId: string, sentAt: string | null): string {
  return stableHash(`${String(contractId).trim()}:salvage-appraisal:${userKey(userId)}:${sentAt || ""}`);
}

function appraisalClientSubmissionId(cycleKey: string, reportType: AppraisalReportType): string {
  // Same shape as every other Incoming claim; the form submits with it, so
  // reopening the form after a lost answer reaches the same report.
  return `auctioneer2-${stableHash(`${cycleKey}:${reportType}`).slice(0, 40)}`;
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
 * passing outage, leaves out new offers only. The user's own open Appraisal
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
      console.warn("[Auctioneer2] Appraisals could not be read", { code: error.code, upstreamStatus: error.upstreamStatus });
    } else {
      console.error("[Auctioneer2] Appraisal read failed", { name: error instanceof Error ? error.name : "UnknownError" });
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
   Sch A?", then "Yes, show the items"). An Appraisal row's Description is the
   appraisal's Schedule A items, written as for a "See Schedule A" contract
   (auctioneerScheduleADescription.ts): year, make and model, the item's own
   description when filled in, then the serial —
       "2011 Toyota (S/N 111111)"
       "2019 CAT 950M – Wheel loader (S/N CAT0950MXYZ); Shop tools"
   and past three items "A; B; C (+2 more)". The contract's own description shows only when no item has anything to
   show. Display only: the claimed work item, the form and what goes back to
   Auctioneer keep the office's words.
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

/*
   "ALSO WITH" (owner 2026-12-04, "Allow for Push to Asset Insight to send to
   Multi People"). Each person sees who else the Appraisal went to, so they
   know whose reports to merge. Auctioneer's current list wins over the copy
   kept when the work was claimed.
*/
const ALSO_WITH_MAX = 20;

function alsoWith(people: unknown, userId: string): { alsoWith?: { id: string; name?: string }[] } {
  if (!Array.isArray(people)) return {};
  const others = people
    .filter((person: any) => person && typeof person.userId === "string" && person.userId.trim() && !sameUser(person.userId, userId))
    .slice(0, ALSO_WITH_MAX)
    .map((person: any) => ({ id: String(person.userId).trim(), ...present("name", person.userName) }));
  return others.length ? { alsoWith: others } : {};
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
  /**
   * awaiting_approval: the report exists but is not approved and released yet.
   * ready: approved and released, waiting for the user to send it.
   */
  state: "awaiting_approval" | "ready" | "pending" | "sending" | "failed" | "sent";
  error?: string;
  sentAt?: string;
  attempts?: number;
  /**
   * Sent with another report (the merged one, or another person's that came
   * back first); this work item uploaded nothing itself.
   */
  withAnotherReport?: true;
};

/** `ready`: the work item's report is approved and released, and nothing was sent yet (readyToSend). */
export function publicSalvageReturn(work: any, ready = false): PublicSalvageReturn | undefined {
  const value: IAuctioneerSalvageReturn | undefined = work?.salvageReturn;
  if (!value) return work?.linkedReportId && !isSentSalvageWork(work) ? { state: ready ? "ready" : "awaiting_approval" } : undefined;
  return {
    state: value.status,
    ...(value.status === "failed" && value.lastError ? { error: value.lastError } : {}),
    ...(value.sentAt ? { sentAt: new Date(value.sentAt).toISOString() } : {}),
    attempts: Number(value.attempts || 0),
    ...(value.sentWithWorkItemId ? { withAnotherReport: true as const } : {}),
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

function rowFromWork(work: any, userId: string, live?: Auctioneer2SalvageAppraisal, ready = false) {
  const contract = work.contract || {};
  const claimedBy = publicClaimedBy(work.claimedBy);
  const salvageReturn = publicSalvageReturn(work, ready);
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
    selectedReportType: work.selectedReportType === SALVAGE_REPORT_TYPE ? SALVAGE_REPORT_TYPE : APPRAISAL_REPORT_TYPE,
    ...(work.linkedReportId ? { reportId: String(work.linkedReportId) } : {}),
    ...(salvageReturn ? { salvageReturn } : {}),
    ...alsoWith(live?.assignedUsers ?? work.salvageAppraisal?.assignedUsers, userId),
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
    selectedReportType: appraisalReportType(appraisal),
    reportTypes: appraisalReportTypes(appraisal),
    ...alsoWith(appraisal.assignedUsers, userId),
  };
}

/** Background sends in flight, so tests (and shutdown) can wait for them. */
const backgroundSends = new Set<Promise<unknown>>();
function sendInBackground(workItemId: string) {
  const promise = sendSalvageAppraisalReturn(workItemId)
    .catch((error) => {
      console.error("[Auctioneer2] Appraisal report return failed to run", { workItemId, name: error instanceof Error ? error.name : "UnknownError" });
    })
    .finally(() => backgroundSends.delete(promise));
  backgroundSends.add(promise);
}

export async function waitForSalvageReturnsForTests() {
  while (backgroundSends.size) await Promise.allSettled([...backgroundSends]);
}

/**
 * This user's Appraisal rows for Incoming. Never rejects: any failure here
 * leaves the ordinary Incoming list exactly as it would have been.
 */
export async function salvageAppraisalIncomingRows(userId: string, force: boolean) {
  try {
    const read = await readSalvageAppraisals(userId, force);
    const contractIds = [...new Set(read.appraisals.map((appraisal) => appraisal.contractId))];
    const readOwn = () => AuctioneerWorkItem.find({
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
    let own: any[] = await readOwn();
    // A Salvage report whose link was lost is linked again, so the row opens it.
    let relinked = false;
    for (const work of own) if (await repairSalvageLink(work, userId)) relinked = true;
    if (relinked) own = await readOwn();

    // Auctioneer finished an Appraisal this user still has open: another
    // person's report went back first and marking this one failed part way.
    // Finish it from that report now (rare; read again afterwards).
    const finishedUpstream = new Set(read.appraisals
      .filter((appraisal) => appraisal.status === "completed")
      .map((appraisal) => salvageAppraisalCycleKey(appraisal.contractId, userId, appraisal.sentAt)));
    const completedWork = own.filter((work) => isOpenSalvageWork(work) && finishedUpstream.has(String(work.cycleKey)));
    if (completedWork.length) {
      for (const work of completedWork) await finishFromSentCarrier(work);
      own = await readOwn();
    }

    // An approved report whose send was interrupted (restart, crash) resumes here.
    const now = Date.now();
    for (const work of own) {
      const state = work.salvageReturn?.status;
      const leaseExpired = state === "sending" && (!work.salvageReturn.leaseUntil || new Date(work.salvageReturn.leaseUntil).getTime() < now);
      if (state === "pending" || leaseExpired) sendInBackground(String(work._id));
    }

    // Reports approved and released but not sent yet: the user sends them from here.
    const ready = new Set<string>();
    for (const work of own) if (await readyToSend(work)) ready.add(String(work._id));

    const rows: any[] = [];
    const listed = new Set<string>();
    for (const appraisal of read.appraisals) {
      const cycleKey = salvageAppraisalCycleKey(appraisal.contractId, userId, appraisal.sentAt);
      const work = own.find((item) => item.cycleKey === cycleKey);
      if (work) {
        listed.add(String(work._id));
        rows.push(rowFromWork(work, userId, appraisal, ready.has(String(work._id))));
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
      if (!listed.has(String(work._id)) && isOpenSalvageWork(work)) rows.push(rowFromWork(work, userId, undefined, ready.has(String(work._id))));
    }
    return rows;
  } catch (error) {
    console.error("[Auctioneer2] Appraisal rows skipped for this read", { name: error instanceof Error ? error.name : "UnknownError" });
    return [];
  }
}

/** True when this cycle is an Appraisal this user was offered (cache only, no upstream call). */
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
    throw domainError("This Appraisal's assignment could not be verified. Reopen it from Incoming.", 409, "salvage_assignment_changed");
  }
  const appraisals = await listSalvageAppraisals(userId, { includeCompleted });
  const assignment = appraisals.find((appraisal) => appraisal.contractId === String(work.contract?.id) &&
    appraisal.sentAt === sentAt && (appraisal.status === "assigned" || (includeCompleted && appraisal.status === "completed")));
  if (!assignment && appraisals.some((appraisal) => appraisal.contractId === String(work.contract?.id) &&
    appraisal.status === "assigned" && appraisal.sentAt !== sentAt)) {
    // Said plainly (2026-12-19): Auctioneer pushed the contract again, so this older push can no longer be sent.
    throw domainError("Auctioneer 2.0 pushed this Appraisal again, so this earlier copy can no longer be sent. Ask the office to check the Appraisal in Auctioneer 2.0.", 409, "salvage_assignment_changed");
  }
  if (!assignment || (work.selectedReportType === APPRAISAL_REPORT_TYPE && !assignment.assignedUsers)) {
    throw domainError("Auctioneer 2.0 no longer assigns this Appraisal to this user. Refresh Incoming or ask the office to verify the assignment.", 409, "salvage_assignment_changed");
  }
  return assignment;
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
    ...(appraisal.assignedUsers ? { assignedUsers: appraisal.assignedUsers.map((person) => ({ ...person })) } : {}),
  };
}

/**
 * Claims an offered Appraisal. Work is created only from Auctioneer's current
 * answer, never a cached one, exactly like a Proposal list claim.
 *
 * Owner 2026-12-04, "Just Appraisal, remove salvage": new work is an Asset
 * report. Since 2026-12-19 an Appraisal pushed to one person may also be
 * claimed as "salvage" (appraisalReportTypes); one pushed to several people
 * refuses it.
 */
export async function claimSalvageAppraisal(cycleKey: string, userId: string, reportType: string = APPRAISAL_REPORT_TYPE) {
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
    if (existing.selectedReportType !== reportType) {
      throw domainError(`You already opened this Appraisal as ${reportTypeName(existing.selectedReportType)}. Refresh Incoming to continue it; before its report is made you can release it and choose again.`, 409, "auctioneer_report_type_locked");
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
    throw domainError("This Appraisal is no longer assigned to you. Refresh Incoming.", 404, "auctioneer_incoming_not_found");
  }
  const availableTypes = appraisalReportTypes(appraisal);
  if (!availableTypes.includes(reportType as AppraisalReportType)) {
    if (reportType === SALVAGE_REPORT_TYPE) {
      throw domainError("Salvage is done by one person. This Appraisal was pushed to several people, so open it as Asset and merge your reports.", 409, "auctioneer_appraisal_asset_report_required");
    }
    if (availableTypes.includes(APPRAISAL_REPORT_TYPE)) {
      throw domainError(`An Appraisal can be opened as ${availableTypes.map(reportTypeName).join(" or ")}, not as a Lot Listing. Refresh Incoming and choose again.`, 409, "auctioneer_appraisal_asset_report_required");
    }
    throw domainError("This Auctioneer Appraisal is available as a Salvage report. Refresh Incoming and open it there.", 409, "auctioneer_report_type_locked");
  }
  const availableType = reportType as AppraisalReportType;
  const open = await AuctioneerWorkItem.exists({
    claimedBy: userId,
    kind: SALVAGE_APPRAISAL_KIND,
    "contract.id": appraisal.contractId,
    status: { $in: ["claimed", "report_created"] },
    activeContractKey: { $type: "string" },
  });
  if (open) {
    throw domainError("You already have this Appraisal open. Refresh Incoming to continue it.", 409, "auctioneer_already_claimed");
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
        ...(appraisal.event?.id ? { eventId: appraisal.event.id } : {}),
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
      selectedReportType: availableType,
      clientSubmissionId: appraisalClientSubmissionId(cycleKey, availableType),
      status: "claimed",
      delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [], reconciliation: { required: false } },
    });
    clearSalvageAppraisalCacheForUser(userId);
    return claimPayload(created);
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const winner = await AuctioneerWorkItem.findOne({ $or: [{ cycleKey }, { activeContractKey }] });
    if (winner && winner.cycleKey === cycleKey && sameUser(winner.claimedBy, userId)) {
      // Two taps at once: the one that lost asked for the same type, or is told which type won.
      if (winner.selectedReportType !== availableType) {
        throw domainError(`You already opened this Appraisal as ${reportTypeName(winner.selectedReportType)}. Refresh Incoming to continue it.`, 409, "auctioneer_report_type_locked");
      }
      return claimPayload(winner);
    }
    throw domainError("This incoming contract is already claimed.", 409, "auctioneer_already_claimed");
  }
}

// ── Setup for the form ────────────────────────────────────────────────────

/**
 * What the form needs to open an Incoming Appraisal: the Asset form for work
 * claimed since 2026-12-04, the Salvage form for work claimed before.
 * canResumeUpload is worked out by the integration service, which owns the
 * upload checks.
 */
export function salvageAppraisalSetup(work: any, options: { canResumeUpload?: boolean } = {}) {
  const contract = work.contract || {};
  const appraisal = work.salvageAppraisal || {};
  const salvageReturn = publicSalvageReturn(work);
  return {
    workItemId: String(work._id),
    cycleKey: String(work.cycleKey),
    kind: SALVAGE_APPRAISAL_KIND,
    reportType: work.selectedReportType === SALVAGE_REPORT_TYPE ? SALVAGE_REPORT_TYPE : APPRAISAL_REPORT_TYPE,
    clientSubmissionId: String(work.clientSubmissionId),
    status: work.status,
    reportId: work.linkedReportId ? String(work.linkedReportId) : null,
    // Always present for every work item; an Appraisal has no Auctioneer lots.
    requiresScheduleAItem: false,
    scheduleAChoices: [],
    canResumeUpload: options.canResumeUpload === true,
    contract: {
      id: String(contract.id),
      contractNo: String(contract.contractNo || contract.id),
      ...present("customerName", contract.customerName),
      ...present("description", contract.description),
      ...present("eventId", contract.eventId),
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
    ...alsoWith(appraisal.assignedUsers, plainId(work.claimedBy)),
  };
}

// ── Work claimed as a Salvage report (2026-12-03, and one person since 2026-12-19) ──

/**
 * Checked before a Salvage report is accepted for an Incoming work item: the
 * work must be this user's open Appraisal claimed as a Salvage report and the
 * report must use the work item's own submission id, so one work item can
 * only ever make one report (the report id is derived from that submission id).
 */
export async function assertSalvageAppraisalWorkForReport(workItemId: string, userId: string, clientSubmissionId: unknown) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw domainError("This Appraisal was not found. Reopen it from Incoming.", 404, "work_item_not_found");
  }
  const work = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, kind: SALVAGE_APPRAISAL_KIND }).lean();
  if (!work || work.selectedReportType !== SALVAGE_REPORT_TYPE) {
    throw domainError("This Appraisal was not found. Reopen it from Incoming.", 404, "work_item_not_found");
  }
  if (!isOpenSalvageWork(work)) {
    throw domainError("This Appraisal has already been sent back to Auctioneer 2.0.", 409, "auctioneer_work_item_closed");
  }
  if (clientSubmissionId !== work.clientSubmissionId) {
    throw domainError("This report does not belong to that Appraisal. Reopen it from Incoming.", 409, "auctioneer_report_type_mismatch");
  }
  await requireCurrentSalvageAssignment(work, userId);
  return work;
}

/** Links the created Salvage report to its work item. Idempotent for the same report. */
export async function linkSalvageReportToWorkItem(workItemId: string, userId: string, reportId: string) {
  if (!Types.ObjectId.isValid(workItemId) || !Types.ObjectId.isValid(reportId)) {
    throw domainError("The linked report is invalid.", 400, "invalid_report_id");
  }
  const parent = await SalvageReport.findById(reportId).select("user auctioneerWorkItem client_submission_id").lean();
  if (!parent?.client_submission_id || !sameUser(parent.user, userId) || String(parent.auctioneerWorkItem) !== workItemId) {
    throw domainError("This report does not belong to that Appraisal.", 409, "auctioneer_report_already_linked");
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
  throw domainError("This Appraisal already has a report.", 409, "auctioneer_report_already_linked");
}

// ── The approved PDF back to Auctioneer ───────────────────────────────────

const SEND_LEASE_MS = 5 * 60 * 1000;
/** A merged report may be merged again; its sources are followed this deep. */
const MERGE_DEPTH_MAX = 4;
/** At most this many reports are read for one merged report's sources. */
const MERGE_SOURCES_MAX = 100;

const MERGED_AWAY = "This report was merged into another report. Send the merged report to Auctioneer 2.0 once it is approved and released.";
const ALREADY_RETURNED = "This Appraisal already went back to Auctioneer 2.0 with another report.";

/**
 * What one upload sends: the PDF's address and generation, the file name, an
 * identity to recheck just before uploading, and the work items whose people
 * made the report (the carrier among them).
 */
type ReturnPlan = { pdfUrl: string; generation: string; filename: string; identity: string; people: any[] };
type Refusal = { reason: string };

// The Asset report fields this module reads: who made it, its work item and
// merge sources, and what the release checks need. Never its lots or photos.
const ASSET_REPORT_FIELDS = [
  "user", "auctioneerWorkItem", "client_submission_id", "is_merged_report", "merged_from_report_ids",
  "contract_key", "contract_no", "is_draft_preview", "status", "release_status", "preview_files", "files",
  "job_status", "job_error", "artifact_repair_required", "generation_target_status", "approval_requested_at",
  "preview_submitted_at", "approval_assigned_to", "createdAt",
].join(" ");

/** An Asset report's own Appraisal work item, or null. Repairs a link lost after the report was created. */
async function appraisalWorkForAssetSource(source: any): Promise<any | null> {
  const workItemId = plainId(source?.auctioneerWorkItem);
  if (!workItemId || !Types.ObjectId.isValid(workItemId) || !source.client_submission_id) return null;
  let work: any = await AuctioneerWorkItem.findOne({
    _id: workItemId,
    kind: SALVAGE_APPRAISAL_KIND,
    selectedReportType: APPRAISAL_REPORT_TYPE,
    status: { $in: ["claimed", "report_created", "sent"] },
  }).lean();
  if (!work || !sameUser(work.claimedBy, plainId(source.user)) || work.clientSubmissionId !== source.client_submission_id) return null;
  if (!work.linkedReportId) {
    work = await AuctioneerWorkItem.findOneAndUpdate(
      { _id: work._id, claimedBy: work.claimedBy, clientSubmissionId: source.client_submission_id, status: "claimed", linkedReportId: null },
      { $set: { linkedReportId: source._id, linkedReportModel: "AssetReport", status: "report_created" } },
      { returnDocument: "after" }
    ).lean() || await AuctioneerWorkItem.findById(work._id).lean();
  }
  return work && String(work.linkedReportId) === String(source._id) ? work : null;
}

/** The reports a merged report was made from, followed through merges of merges. */
async function assetReportSources(report: any): Promise<{ sources: any[]; complete: boolean }> {
  if (!report.is_merged_report) return { sources: [report], complete: true };
  if (!Array.isArray(report.merged_from_report_ids) || !report.merged_from_report_ids.length) {
    return { sources: [], complete: false };
  }
  const sources: any[] = [];
  const seen = new Set<string>([String(report._id)]);
  let complete = true;
  let level: string[] = report.merged_from_report_ids.map(String);
  for (let depth = 0; depth < MERGE_DEPTH_MAX && level.length; depth++) {
    const unvisited = [...new Set(level)].filter((id) => !seen.has(id));
    const ids = unvisited.filter((id) => Types.ObjectId.isValid(id)).slice(0, MERGE_SOURCES_MAX - seen.size);
    if (ids.length !== unvisited.length) complete = false;
    if (!ids.length) return { sources, complete };
    ids.forEach((id) => seen.add(id));
    const found: any[] = await AssetReport.find({ _id: { $in: ids }, is_draft_preview: { $ne: true } } as any)
      .select(ASSET_REPORT_FIELDS).lean();
    const byId = new Map(found.map((source) => [String(source._id), source]));
    const next: string[] = [];
    for (const id of ids) {
      const source = byId.get(id);
      if (!source) {
        complete = false;
        continue;
      }
      if (source.is_merged_report && Array.isArray(source.merged_from_report_ids) && source.merged_from_report_ids.length) {
        next.push(...source.merged_from_report_ids.map(String));
      } else {
        sources.push(source);
      }
    }
    level = next;
  }
  return { sources, complete: complete && !level.length };
}

/** The newest merged report this one went into, followed to the top, or null. */
async function mergedInto(report: any): Promise<any | null> {
  let current = report;
  let top: any = null;
  for (let depth = 0; depth < MERGE_DEPTH_MAX; depth++) {
    const contractKey = current.contract_key || normalizeReportContractKey(current.contract_no);
    if (!contractKey) break;
    const parent: any = await AssetReport.findOne({
      contract_key: contractKey,
      merged_from_report_ids: current._id,
      is_draft_preview: { $ne: true },
    } as any).sort({ createdAt: -1 }).select(ASSET_REPORT_FIELDS).lean();
    if (!parent) break;
    top = parent;
    current = parent;
  }
  return top;
}

type AssetTarget = { report: any; linked: any[]; carrier: any };

/*
   WHICH WORK ITEMS AN ASSET REPORT FINISHES (owner 2026-12-04, "the multi
   people doing same report can merge"). Derived from the reports, never
   copied at merge time, so a merge made, redone or deleted later is always
   read as it is now:
     - a person's own report finishes that person's work item;
     - a merged report finishes the work item of every source report made
       from an Appraisal (sources of sources included);
     - a report merged into another finishes nothing by itself.
   The carrier is the work item already sending this report, else the one of
   the person who made it (the merger), else the first source's.
   Null: the report is not an Appraisal's.
*/
async function appraisalTargetForAssetReport(report: any): Promise<AssetTarget | Refusal | null> {
  if (!report.is_merged_report && !report.auctioneerWorkItem) return null;
  const { sources, complete } = await assetReportSources(report);
  const linked: any[] = [];
  for (const source of sources) {
    const work = await appraisalWorkForAssetSource(source);
    if (work && !linked.some((item) => String(item._id) === String(work._id))) linked.push(work);
  }
  if (!linked.length) return null;
  if (!complete || linked.length !== sources.length) {
    return { reason: "This merged report includes unverified Appraisal work. Verify its source reports before returning it to Auctioneer 2.0." };
  }
  const push = appraisalPush(linked[0]);
  if (!push || linked.some((work) => work.contract?.id !== linked[0].contract?.id ||
    work.salvageAppraisal?.sentAt !== linked[0].salvageAppraisal?.sentAt)) {
    return { reason: "This merged report combines more than one Appraisal, so it cannot go back to Auctioneer 2.0. Merge only the reports of one Appraisal." };
  }
  if (await mergedInto(report)) return { reason: MERGED_AWAY };
  const reportId = String(report._id);
  const carrier =
    linked.find((work) => String(work.salvageReturn?.reportId || "") === reportId && !work.salvageReturn?.sentWithWorkItemId) ||
    linked.find((work) => sameUser(work.claimedBy, plainId(report.user))) ||
    linked[0];
  return { report, linked, carrier };
}

/** The Asset report's current PDF once approved and released, or the reason it cannot go yet. */
async function currentApprovedAssetPdf(report: any): Promise<{ pdfUrl: string; generation: string } | Refusal> {
  const { getReportDownloadAccessForProfile } = await releaseChecks();
  const access = getReportDownloadAccessForProfile("asset", report, report.preview_files, report.files);
  if (!access.allowed) {
    if (access.approval_status !== "approved") {
      return { reason: "The Asset report is not approved yet. You can send it to Auctioneer 2.0 once it is approved and released." };
    }
    if (access.release_status !== "released") {
      return { reason: "The Asset report is approved but not released yet. You can send it to Auctioneer 2.0 once it is released." };
    }
    return { reason: "The Asset report's files are not ready yet. You can send it to Auctioneer 2.0 once they are." };
  }
  // The Asset report's PDF (its schedule), the one the Reports page offers.
  const pdfUrl = String(report.preview_files?.pdf || report.files?.pdf || "").trim();
  if (!pdfUrl) return { reason: "The Asset report has no PDF. Regenerate its files, then approve and release it again." };
  // A new generation writes a new file address, so the address names the version.
  return { pdfUrl, generation: `asset:${stableHash(pdfUrl).slice(0, 40)}` };
}

function appraisalPdfFilename(work: any): string {
  const contractNo = String(work.contract?.contractNo || work.contract?.id || "report").replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 80);
  return `appraisal-${contractNo}.pdf`;
}

/** What the carrier sends for an Asset report, checked afresh each time. */
async function assetReturnPlan(reportId: string, carrier: any): Promise<ReturnPlan | Refusal> {
  const report: any = await AssetReport.findOne({ _id: reportId, is_draft_preview: { $ne: true } } as any).select(ASSET_REPORT_FIELDS).lean();
  if (!report) return { reason: "The Asset report no longer exists. Reopen the Appraisal from Incoming." };
  const target = await appraisalTargetForAssetReport(report);
  if (!target) return { reason: "This report is no longer linked to the Appraisal. Reopen it from Incoming." };
  if ("reason" in target) return target;
  if (!target.linked.some((work) => String(work._id) === String(carrier._id))) {
    return { reason: "This report no longer includes this Appraisal's report. Refresh and try again." };
  }
  const pdf = await currentApprovedAssetPdf(report);
  if ("reason" in pdf) return pdf;
  return { ...pdf, identity: pdf.pdfUrl, filename: appraisalPdfFilename(carrier), people: target.linked };
}

type CurrentPdf = { parent: any; pdfRow: any; generation: string };

/** A Salvage report's current, approved and released PDF, or the reason there is none. */
async function currentApprovedSalvagePdf(reportId: unknown): Promise<CurrentPdf | Refusal> {
  const parent: any = await SalvageReport.findById(reportId).select("+client_submission_id").lean();
  if (!parent) return { reason: "The Salvage report no longer exists. Refresh Incoming; if the Appraisal still shows it, ask the office to check it." };
  const pdfId = parent.artifact_ids?.pdf;
  if (!parent.workflow_version || !parent.files?.pdf || !pdfId) {
    return { reason: "The Salvage report's files are not ready yet. Open the report, create its files and submit it; once it is approved and released, press Send in Incoming." };
  }
  const pdfRow: any = await PdfReport.findById(pdfId).lean();
  const { getReportDownloadAccess, isCurrentSalvagePdfArtifact } = await releaseChecks();
  if (!pdfRow || pdfRow.reportModel !== "SalvageReport" || pdfRow.reportType !== "Salvage" || pdfRow.fileType !== "pdf" ||
    String(pdfRow.report) !== String(parent._id) || !isCurrentSalvagePdfArtifact(pdfRow, parent)) {
    return { reason: "The Salvage report was changed after approval. Send it once the new version is approved." };
  }
  const access = getReportDownloadAccess(pdfRow);
  if (pdfRow.approvalStatus !== "approved" || !access.allowed) {
    // Nothing is sent by itself since 2026-12-05: the user presses Send once the report is approved and released.
    if (access.code === "DECLINED" || pdfRow.approvalStatus === "rejected" || pdfRow.approvalStatus === "declined") {
      return { reason: "The Salvage report was declined. Open it, make the changes asked for and submit it again; once it is approved and released, press Send in Incoming." };
    }
    if (pdfRow.approvalStatus === "approved" || access.approval_status === "approved") {
      return { reason: "The Salvage report is approved but not released yet. Once it is released, press Send in Incoming." };
    }
    return { reason: "The Salvage report is waiting for approval. Once it is approved and released, press Send in Incoming." };
  }
  return { parent, pdfRow, generation: String(pdfRow.artifact_generation || parent.artifact_generation || "") };
}

/** What the carrier sends for a Salvage report (work claimed on 2026-12-03). */
async function salvageReturnPlan(reportId: string, carrier: any): Promise<ReturnPlan | Refusal> {
  const current = await currentApprovedSalvagePdf(reportId);
  if (!("pdfRow" in current)) return current;
  if (!sameUser(current.parent.user, plainId(carrier.claimedBy)) || String(current.parent.auctioneerWorkItem) !== String(carrier._id) ||
    current.parent.client_submission_id !== carrier.clientSubmissionId) {
    return { reason: "This PDF no longer matches the approved report for this Appraisal. Refresh and try again." };
  }
  return {
    pdfUrl: String(current.parent.files.pdf),
    generation: current.generation,
    identity: `${current.pdfRow._id}:${current.parent.files.pdf}`,
    filename: String(current.pdfRow.filename || appraisalPdfFilename(carrier)),
    people: [carrier],
  };
}

/**
 * LOST LINK, FOUND AGAIN (2026-12-19). A Salvage report names its work item,
 * but the work item's link to the report is written after the upload answers;
 * if that write failed, Send said "Create the report first" for good. The
 * report's id comes from its user and the work item's submission id, so the
 * report is found from the work item alone and linked. Null when there is no
 * such report. Never throws.
 */
async function repairSalvageLink(work: any, userId: string): Promise<boolean> {
  if (!work || work.linkedReportId || work.selectedReportType !== SALVAGE_REPORT_TYPE || work.status !== "claimed" || !work.clientSubmissionId) return false;
  try {
    const reportId = salvageReportIdFor(userId, String(work.clientSubmissionId));
    const parent: any = await SalvageReport.findById(reportId).select("auctioneerWorkItem").lean();
    if (!parent || String(parent.auctioneerWorkItem) !== String(work._id)) return false;
    await linkSalvageReportToWorkItem(String(work._id), userId, reportId);
    return true;
  } catch {
    return false;
  }
}

/** The work item for a Salvage report; repairs a link lost after the report was created. */
async function workItemForSalvageReport(reportId: string) {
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

/** The carrier and what it would send for this report; null when the report is not an Appraisal's. */
async function returnTargetForReport(reportId: string): Promise<{ carrier: any; plan: ReturnPlan } | Refusal | null> {
  const report: any = await AssetReport.findOne({ _id: reportId, is_draft_preview: { $ne: true } } as any).select(ASSET_REPORT_FIELDS).lean();
  if (report) {
    const target = await appraisalTargetForAssetReport(report);
    if (!target || "reason" in target) return target;
    const pdf = await currentApprovedAssetPdf(report);
    if ("reason" in pdf) return pdf;
    return {
      carrier: target.carrier,
      plan: { ...pdf, identity: pdf.pdfUrl, filename: appraisalPdfFilename(target.carrier), people: target.linked },
    };
  }
  const work: any = await workItemForSalvageReport(reportId);
  if (!work || work.selectedReportType !== SALVAGE_REPORT_TYPE) return null;
  const plan = await salvageReturnPlan(reportId, work);
  return "reason" in plan ? plan : { carrier: work, plan };
}

/**
 * True when the work item's report (or the merged report it went into) is
 * approved, released and current, and nothing was sent for it yet: Incoming
 * then offers Send. Never throws.
 */
async function readyToSend(work: any): Promise<boolean> {
  if (!work?.linkedReportId || work.salvageReturn || isSentSalvageWork(work) || !isOpenSalvageWork(work)) return false;
  try {
    const target = await returnTargetForReport(await retryReportId(work));
    return Boolean(target && !("reason" in target));
  } catch {
    return false;
  }
}

/**
 * Called when the user sends an Appraisal's report (Send or Retry in
 * Incoming); approval and release no longer send it (owner 2026-12-05). A
 * report made from an Appraisal (or, for work claimed on 2026-12-03, a Salvage
 * report group), or merged from reports made from one, has its current PDF
 * queued for Auctioneer on one work item and the send started (awaited with
 * awaitSend); every other report is left alone. Never throws.
 */
export async function queueSalvageAppraisalReturnForReport(reportId: string, options: { awaitSend?: boolean } = {}) {
  try {
    if (!Types.ObjectId.isValid(reportId)) return { queued: false as const };
    const target = await returnTargetForReport(reportId);
    if (!target) return { queued: false as const };
    if ("reason" in target) return { queued: false as const, reason: target.reason };
    const { carrier, plan } = target;
    const sent = carrier.salvageReturn;
    if (isSentSalvageWork(carrier) && (String(sent?.reportId || "") !== reportId || sent?.sentWithWorkItemId)) {
      return { queued: false as const, reason: ALREADY_RETURNED };
    }
    if (isSentSalvageWork(carrier) && sent?.status === "sent" &&
        (carrier.selectedReportType === APPRAISAL_REPORT_TYPE || sent.artifactGeneration === plan.generation)) {
      // Already sent; make sure everyone else on the Appraisal reads finished too.
      await finishOtherAppraisalWork(carrier._id);
      return { queued: false as const, reason: ALREADY_RETURNED };
    }
    if (carrier.selectedReportType === APPRAISAL_REPORT_TYPE && sent?.ambiguousArtifactGeneration &&
      (String(sent.reportId) !== reportId || sent.ambiguousArtifactGeneration !== plan.generation)) {
      return { queued: false as const, reason: "Auctioneer did not confirm an earlier PDF upload. Retry that PDF before sending a different report." };
    }
    const reportObjectId = new Types.ObjectId(reportId);
    // A newer approved generation (or the merged report replacing a
    // person's own) is sent again; the same one only when its last attempt
    // failed (sending again acts as a retry). A work item
    // finished by another report is never sent again.
    await AuctioneerWorkItem.updateOne(
      {
        _id: carrier._id,
        kind: SALVAGE_APPRAISAL_KIND,
        selectedReportType: carrier.selectedReportType,
        linkedReportId: carrier.linkedReportId,
        "salvageReturn.sentWithWorkItemId": { $exists: false },
        $and: [
          { $or: [
            { salvageReturn: { $exists: false } },
            { "salvageReturn.status": { $ne: "sent" } },
            ...(carrier.selectedReportType === SALVAGE_REPORT_TYPE ? [{ "salvageReturn.reportId": reportObjectId }] : []),
          ] },
          ...(carrier.selectedReportType === APPRAISAL_REPORT_TYPE ? [{ $or: [
            { "salvageReturn.ambiguousArtifactGeneration": { $exists: false } },
            { "salvageReturn.ambiguousArtifactGeneration": plan.generation, "salvageReturn.reportId": reportObjectId },
          ] }] : []),
          { $or: [
            { salvageReturn: { $exists: false } },
            { "salvageReturn.reportId": { $ne: reportObjectId } },
            { "salvageReturn.artifactGeneration": { $ne: plan.generation } },
            { "salvageReturn.status": "failed" },
          ] },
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
            reportId: reportObjectId,
            artifactGeneration: { $literal: plan.generation },
            attempts: { $ifNull: ["$salvageReturn.attempts", 0] },
            queuedAt: new Date(),
          }] },
        },
      }],
      { updatePipeline: true }
    );
    clearSalvageAppraisalCacheForUser(plainId(carrier.claimedBy));
    if (options.awaitSend) await sendSalvageAppraisalReturn(String(carrier._id));
    else sendInBackground(String(carrier._id));
    return { queued: true as const, workItemId: String(carrier._id) };
  } catch (error) {
    console.error("[Auctioneer2] Appraisal report return could not be queued", { reportId, name: error instanceof Error ? error.name : "UnknownError" });
    return { queued: false as const };
  }
}

/** Who finished the report, for Auctioneer's file note: everyone whose report is in it. */
async function completedByFor(people: any[]): Promise<string> {
  const ids = [...new Set(people.map((work) => plainId(work.claimedBy)).filter((id) => Types.ObjectId.isValid(id)))];
  const users: any[] = ids.length ? await User.find({ _id: { $in: ids } }).select("username").lean() : [];
  const names = ids
    .map((id) => users.find((user) => String(user._id) === id)?.username?.trim())
    .filter((name, index, all): name is string => Boolean(name) && all.indexOf(name) === index);
  return names.join(", ").slice(0, 200) || "Asset Insight";
}

function returnErrorMessage(error: unknown): string {
  if (error instanceof Auctioneer2ClientError) return error.message;
  return "The report PDF could not be read from storage. Retry; if it fails again, regenerate the report's files, then approve and release it again.";
}

/*
   EVERYONE ELSE ON THE APPRAISAL (owner 2026-12-04). Auctioneer finishes an
   Appraisal for every person it was pushed to when the first report comes
   back, so each other person's open work item on the contract is marked sent
   with the carrier's upload: it leaves their open work, its own report (if
   any) never uploads, and Incoming says it went back with another report.
   Safe to run again: only open work is changed.
*/
function appraisalPush(work: any) {
  const contractId = work?.contract?.id;
  const sentAt = work?.salvageAppraisal?.sentAt;
  if (typeof contractId !== "string" || !contractId || typeof sentAt !== "string" || !Number.isFinite(Date.parse(sentAt))) return null;
  return { kind: SALVAGE_APPRAISAL_KIND, "contract.id": contractId, "salvageAppraisal.sentAt": sentAt };
}

function sentCarrierFilter(work: any) {
  const push = appraisalPush(work);
  return push && { ...push, "salvageReturn.status": "sent", "salvageReturn.sentWithWorkItemId": { $exists: false } };
}

async function finishOtherAppraisalWork(carrierId: unknown, activeWorkId?: unknown) {
  const carrier: any = await AuctioneerWorkItem.findById(carrierId).lean();
  const push = appraisalPush(carrier);
  const sent = carrier?.salvageReturn;
  if (!push || sent?.status !== "sent" || sent.sentWithWorkItemId ||
      !carrier.salvageAppraisal?.assignedUsers?.length) return;
  const now = new Date();
  const open = {
    ...push,
    _id: { $ne: carrier._id },
    claimedBy: { $in: carrier.salvageAppraisal.assignedUsers.map((person: { userId: string }) => person.userId)
      .filter((id: string) => Types.ObjectId.isValid(id)) },
    status: { $in: ["claimed", "report_created"] },
    "delivery.status": { $ne: "sent" },
    $or: [
      { salvageReturn: { $exists: false } },
      { "salvageReturn.status": { $in: ["pending", "failed"] } },
      { "salvageReturn.status": "sending", "salvageReturn.leaseUntil": { $lt: now } },
      ...(activeWorkId ? [{ _id: activeWorkId }] : []),
    ],
  };
  const others: any[] = await AuctioneerWorkItem.find(open).select("_id claimedBy").lean();
  if (!others.length) return;
  const sentAt = sent.sentAt || now;
  await AuctioneerWorkItem.updateMany(
    { ...open, _id: { $in: others.map((other) => other._id) } },
    {
      $set: {
        salvageReturn: {
          status: "sent",
          reportId: sent.reportId,
          ...(sent.artifactGeneration ? { artifactGeneration: sent.artifactGeneration } : {}),
          attempts: 0,
          sentAt,
          ...(sent.sha256 ? { sha256: sent.sha256 } : {}),
          ...(sent.filename ? { filename: sent.filename } : {}),
          ...(sent.folderFileId ? { folderFileId: sent.folderFileId } : {}),
          ...(sent.fileUrl ? { fileUrl: sent.fileUrl } : {}),
          alreadyStored: true,
          sentWithWorkItemId: carrier._id,
        },
        status: "sent",
        "delivery.status": "sent",
        "delivery.completedAt": sentAt,
      },
      $unset: { activeContractKey: 1, "delivery.lastError": 1 },
    }
  );
  for (const other of others) clearSalvageAppraisalCacheForUser(plainId(other.claimedBy));
}

/** Finishes this contract's open Appraisal work from the report that already went back, if one did. */
async function finishFromSentCarrier(work: any) {
  const filter = sentCarrierFilter(work);
  if (!filter) return;
  const carrier: any = await AuctioneerWorkItem.findOne(filter)
    .sort({ "salvageReturn.sentAt": -1 }).select("_id").lean();
  if (carrier) await finishOtherAppraisalWork(carrier._id);
}

/**
 * Sends the queued PDF once: a lease makes sure only one sender uploads it,
 * and only the sender holding the lease records the outcome, so a newer
 * generation queued meanwhile is never marked sent by an older upload.
 */
// The shared admission is contract-wide, so separately approved reports
// cannot both reach Auctioneer before either one records its receipt.
const PDF_RETURN_ADMISSION_USER = "000000000000000000000000";

export async function sendSalvageAppraisalReturn(workItemId: string, options: { includeFailed?: boolean } = {}) {
  if (!Types.ObjectId.isValid(workItemId)) return null;
  const work = await AuctioneerWorkItem.findOne({ _id: workItemId, kind: SALVAGE_APPRAISAL_KIND })
    .select("contract.id salvageReturn.status salvageReturn.leaseUntil").lean();
  if (!work?.contract?.id || (work.salvageReturn?.status === "sending" &&
    work.salvageReturn.leaseUntil && work.salvageReturn.leaseUntil.getTime() > Date.now())) return null;
  try {
    return await withAuctioneerContractOperation(`appraisal-pdf:${work.contract.id}`, PDF_RETURN_ADMISSION_USER,
      (admission) => sendAppraisalPdf(workItemId, options, admission));
  } catch (error) {
    if (error instanceof Auctioneer2ClientError && error.code === "auctioneer_contract_operation_busy") return null;
    throw error;
  }
}

async function sendAppraisalPdf(workItemId: string, options: { includeFailed?: boolean }, admission: ReportSubmissionAdmissionLease) {
  const now = new Date();
  const leaseToken = randomUUID();
  const states: Record<string, unknown>[] = [
    { "salvageReturn.status": "pending" },
    { "salvageReturn.status": "sending", "salvageReturn.leaseUntil": { $lt: now } },
    ...(options.includeFailed ? [{ "salvageReturn.status": "failed" }] : []),
  ];
  const work: any = await AuctioneerWorkItem.findOneAndUpdate(
    { _id: workItemId, kind: SALVAGE_APPRAISAL_KIND, "salvageReturn.sentWithWorkItemId": { $exists: false }, $or: states },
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
  const userId = plainId(work.claimedBy);
  const generation = String(work.salvageReturn?.artifactGeneration || "");
  const priorAmbiguity = work.salvageReturn?.ambiguousArtifactGeneration;
  const queuedReportId = work.salvageReturn?.reportId;
  const asAsset = work.selectedReportType === APPRAISAL_REPORT_TYPE;
  const lease = { _id: work._id, claimedBy: work.claimedBy, linkedReportId: work.linkedReportId, "salvageReturn.leaseToken": leaseToken };
  const fence = { ...lease, "salvageReturn.artifactGeneration": generation, "salvageReturn.reportId": queuedReportId };
  const nextGeneration = async () => {
    const next = await AuctioneerWorkItem.updateOne({ ...lease, $or: [
      { "salvageReturn.artifactGeneration": { $ne: generation } },
      { "salvageReturn.reportId": { $ne: queuedReportId } },
    ] }, {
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
      $unset: {
        "salvageReturn.leaseToken": 1,
        "salvageReturn.leaseUntil": 1,
        ...(asAsset && !ambiguous && !priorAmbiguity ? { "salvageReturn.ambiguousArtifactGeneration": 1 } : {}),
      },
    });
    if (failed.modifiedCount !== 1) return nextGeneration();
    clearSalvageAppraisalCacheForUser(userId);
    return { status: "failed" as const, error: message };
  };

  let posting = false;
  try {
    const reportId = String(queuedReportId || work.linkedReportId || "");
    const push = appraisalPush(work);
    const sentFilter = sentCarrierFilter(work);
    if (asAsset && push && sentFilter) {
      const sent: any = await AuctioneerWorkItem.findOne(sentFilter).select("_id").lean();
      if (sent) {
        await finishOtherAppraisalWork(sent._id, work._id);
        if (await AuctioneerWorkItem.exists({ _id: work._id, "salvageReturn.status": "sent" })) return null;
        return await fail(ALREADY_RETURNED);
      }
      if (await AuctioneerWorkItem.exists({
        ...push,
        _id: { $ne: work._id },
        "salvageReturn.ambiguousArtifactGeneration": { $exists: true },
      })) {
        return await fail("Auctioneer did not confirm another person's earlier PDF upload. Retry that PDF before sending a different report.");
      }
    }
    if (!generation || !work.linkedReportId || !Types.ObjectId.isValid(reportId) ||
      (!asAsset && (work.selectedReportType !== SALVAGE_REPORT_TYPE || String(work.linkedReportId) !== reportId))) {
      return await fail("This report is no longer the one linked to the Appraisal. Reopen it from Incoming.");
    }
    if (work.salvageReturn.ambiguousArtifactGeneration && work.salvageReturn.ambiguousArtifactGeneration !== generation) {
      return await fail("Auctioneer did not confirm an earlier PDF upload. Ask the office to verify the existing file before sending a newer version.");
    }
    const planFor = () => asAsset ? assetReturnPlan(reportId, work) : salvageReturnPlan(reportId, work);
    const plan = await planFor();
    if ("reason" in plan) return await fail(plan.reason);
    if (plan.generation !== generation) {
      return await fail("This PDF no longer matches the approved report for this Appraisal. Refresh and try again.");
    }
    const location = resolveR2ObjectLocationFromUrl(plan.pdfUrl);
    if (!location) return await fail("The report PDF's storage location is not recognised. Regenerate the report's files, then approve and release it again.");
    let bytes: Buffer;
    try {
      bytes = await readR2ObjectBuffer(location.bucketName, location.key, auctioneerReportPdfMaxBytes());
    } catch (error) {
      // The real reason (2026-12-19): Retry or regenerating the same report never shrinks it.
      if (/exceeds|read limit|too large/i.test(error instanceof Error ? error.message : "")) return await fail(pdfTooLarge());
      throw error;
    }
    if (!isPdf(bytes)) return await fail("The stored report file is not a PDF. Regenerate the report's files, then approve and release it again.");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const user = await User.findOne({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } }).select("username").lean();
    if (!user) return await fail("This Appraisal's user is no longer available. Ask the office to check the assignment.");
    const assignment = await requireCurrentSalvageAssignment(work, userId, true);
    if (asAsset && assignment.status === "completed" && !work.salvageReturn.ambiguousArtifactGeneration) {
      return await fail("Auctioneer already completed this Appraisal. Ask the office to verify the existing report.");
    }
    const latest = await planFor();
    if ("reason" in latest) return await fail(latest.reason);
    if (latest.generation !== generation || latest.identity !== plan.identity) {
      return await fail("The approved PDF changed before it could be sent. Refresh and try again.");
    }
    if (asAsset && latest.people.some((person) => !assignment.assignedUsers?.some(
      ({ userId: assigned }) => sameUser(person.claimedBy, assigned)
    ))) {
      return await fail("This report includes work from a person Auctioneer no longer assigns to this Appraisal.");
    }
    const readyAt = new Date();
    const completedBy = await completedByFor(latest.people);
    await admission.assertOwned();
    const ready = await AuctioneerWorkItem.updateOne({ ...fence, "salvageReturn.leaseUntil": { $gt: readyAt } }, {
      $set: {
        "salvageReturn.leaseUntil": new Date(readyAt.getTime() + SEND_LEASE_MS),
        // Preserve the exact attempted generation across a crash or lost response.
        ...(asAsset ? { "salvageReturn.ambiguousArtifactGeneration": generation } : {}),
      },
    });
    if (ready.matchedCount !== 1) return nextGeneration();
    posting = true;
    const stored = await uploadSalvageAppraisalReportPdf(String(work.contract.id), { bytes, filename: plan.filename }, completedBy);
    const sentAt = new Date();
    const recorded = await AuctioneerWorkItem.updateOne(fence, {
      $set: {
        "salvageReturn.status": "sent",
        // Everyone Auctioneer lists now, for Asset and Salvage alike (2026-12-19): people added
        // after the claim are finished with this send, as Auctioneer finishes them.
        ...(assignment.assignedUsers ? { "salvageAppraisal.assignedUsers": assignment.assignedUsers } : {}),
        "salvageReturn.artifactGeneration": generation,
        "salvageReturn.sha256": sha256,
        "salvageReturn.filename": plan.filename,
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
    posting = false;
    clearSalvageAppraisalCacheForUser(userId);
    await finishOtherAppraisalWork(work._id).catch((error) => {
      // Incoming finishes them on its next read (finishFromSentCarrier).
      console.error("[Auctioneer2] Other Appraisal work could not be marked sent", { workItemId, name: error instanceof Error ? error.name : "UnknownError" });
    });
    return { status: "sent" as const, alreadyStored: stored.alreadyStored };
  } catch (error) {
    if (!(error instanceof Auctioneer2ClientError)) {
      console.error("[Auctioneer2] Appraisal report PDF could not be prepared", { workItemId, name: error instanceof Error ? error.name : "UnknownError" });
    }
    const ambiguous = posting && (!(error instanceof Auctioneer2ClientError) || error.ambiguousWrite || error.code === "auctioneer2_invalid_response");
    return await fail(ambiguous ? "Auctioneer did not confirm the PDF upload. Retry the same report to check its receipt." : returnErrorMessage(error), ambiguous);
  }
}

/** The report a Retry sends: the merged report this person's report went into, else the one queued or linked. */
async function retryReportId(work: any): Promise<string> {
  if (work.selectedReportType === APPRAISAL_REPORT_TYPE && work.linkedReportId) {
    const own: any = await AssetReport.findOne({ _id: work.linkedReportId, is_draft_preview: { $ne: true } } as any).select(ASSET_REPORT_FIELDS).lean();
    const merged = own ? await mergedInto(own) : null;
    if (merged) return String(merged._id);
  }
  return String(work.salvageReturn?.reportId || work.linkedReportId);
}

/**
 * The user's Send, and Retry after a failure: sends the approved PDF now and
 * answers with the outcome. A report not approved and released yet is refused
 * with the reason.
 */
export async function retrySalvageAppraisalReturn(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId)) throw domainError("Work item not found.", 404, "work_item_not_found");
  let work: any = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, kind: SALVAGE_APPRAISAL_KIND }).lean();
  if (!work) throw domainError("Work item not found.", 404, "work_item_not_found");
  if (!work.linkedReportId && await repairSalvageLink(work, userId)) {
    work = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, kind: SALVAGE_APPRAISAL_KIND }).lean();
  }
  if (!work?.linkedReportId) {
    throw domainError("Create the report first. You can send it to Auctioneer 2.0 once it is approved and released.", 409, "salvage_report_missing");
  }
  const state = work.salvageReturn?.status;
  if (!state || state === "failed") {
    const reportId = await retryReportId(work);
    const target = await returnTargetForReport(reportId);
    if (!target) throw domainError("This report is no longer linked to the Appraisal. Reopen it from Incoming.", 409, "salvage_report_missing");
    if ("reason" in target) throw domainError(target.reason, 409, "salvage_report_not_approved");
    const queued = await queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    if (!queued.queued) {
      throw domainError(queued.reason || "The report could not be queued for Auctioneer 2.0. Retry.", 409, "salvage_report_not_queued");
    }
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
