import { auctioneerSaleCurrency, savedContractCurrency } from "../utils/auctioneerSaleCurrency.js";
import type { RecoverySend } from "./auctioneerReportRecovery.js";
export { auctioneerSaleCurrency, savedContractCurrency } from "../utils/auctioneerSaleCurrency.js";
/**
 * Coordinates Auctioneer2 intake, claim ownership, report linkage, readiness, and queue
 * handoff. Atomic conditional updates enforce one active claim/report type per incoming
 * cycle, short-lived read caches reduce provider load, and payload hashes lock retry
 * settings so durable delivery checkpoints remain meaningful.
 */
import { createHash } from "crypto";
import { buildAuctioneerVideoManifest } from "./auctioneer2VideoManifest.js";
import { assertAuctioneerContractSendOpen, assertAuctioneerContractCaptureRevision, getAuctioneerContractCaptureState, assertNoQueuedContinuationUpload, beginAuctioneerContractClose, confirmAuctioneerContractClose, withAuctioneerContractOperation, auctioneerContractStateId, carryUnsentCaptureIntoCurrentOpening, getAuctioneerContractCaptureStates, reportedCaptureRevision, isAssignedLotCapture, openingForAssignedLot, recordOpeningByOffice } from "./auctioneerContractCloseService.js";
import AuctioneerContractClose from "../models/auctioneerContractClose.model.js";
import {
  assertSharedProposalSendAllowed,
  describeSharedProposals,
  isProposalContractWorkItem,
  proposalContractCycleKey,
  ownSharedProposalCycleKeys,
} from "./auctioneerSharedProposalService.js";
import type { ReportSubmissionAdmissionLease } from "./reportSubmissionAdmissionService.js";
import { Types } from "mongoose";
import AssetReport from "../models/asset.model.js";
import { createLotPhotoResolver, firstReportImageManifest } from "../utils/lotPhotoOrder.js";
import AuctioneerWorkItem, {
  type AuctioneerDeliveryDestination,
  type AuctioneerLotReportType,
  type AuctioneerReportType,
  type IAuctioneerProposalItem,
  type IAuctioneerScheduleAChoice,
  type IAuctioneerSourceLot,
  type IAuctioneerWorkItem,
} from "../models/auctioneerWorkItem.model.js";
import AuctioneerReassignment from "../models/auctioneerReassignment.model.js";
import {
  PROPOSAL_ITEM_INVALID_CODE,
  PROPOSAL_ITEM_INVALID_MESSAGE,
  isProposalListResponse,
  isProposalListWorkItem,
  proposalItemSourceKey,
  proposalItemStates,
  proposalItemsFromScheduleAItems,
  proposalItemsPushedTo,
  proposalListedItemRef,
  sameProposalItems,
} from "./auctioneerProposalList.js";
import {
  SCHEDULE_A_ITEM_REQUIRED_CODE,
  SCHEDULE_A_ITEM_REQUIRED_MESSAGE,
  acceptsUncountedLots,
  lotsMissingScheduleAItem,
  requiresScheduleAItem,
  sameScheduleAChoices,
  savedContractHasScheduleA,
  scheduleAParentLotId,
  scheduleAChoicesFromItems,
  tasksHaveScheduleA,
} from "./auctioneerScheduleAItemLink.js";
import LotListing from "../models/lotListing.model.js";
import ReportJob from "../models/reportJob.model.js";
import User from "../models/user.model.js";
import ReportUploadSession from "../models/reportUploadSession.model.js";
import type { AuthRequest } from "../middleware/auth.middleware.js";
import { hasCurrentTransferGrant, reportTransferSnapshotHash, verifyForegroundTransferDevice } from "./reportTransferService.js";
import { createMongoReportJob } from "../utils/reportJobMongoQueue.js";
import { resolveReportGenerationStateForProfile } from "../utils/reportFileState.js";
import { auctioneer2ActiveContractKey } from "../utils/auctioneer2WorkItemKeys.js";
import {
  AuctioneerEventIdentityError,
  normalizeAuctioneerEventId,
  readAuctioneerContractIdentityCandidates,
  readAuctioneerEventIdentity,
  resolveAuctioneerEventIdentity,
} from "../utils/auctioneerEventIdentity.js";
import {
  AUCTIONEER2_INCOMING_CONTRACT_STATUS,
  Auctioneer2ClientError,
  type Auctioneer2Record,
  type Auctioneer2ScheduleAItem,
  closeContractPartForUser,
  getContractLots,
  getContractScheduleAItems,
  getLot,
  listIncomingContracts,
  listIncomingTasks,
  listReassignedAwayTasks,
  returnProposalReviewItems,
} from "./auctioneer2Client.js";
import {
  clearOnlineLotChecksForTests,
  finishFailedSendsAlreadyOnline,
  finishedInAuctioneerNote,
} from "./auctioneerOnlineLotService.js";
import {
  clearPushedBackLotAnswersForTests,
  findPushedBackLots,
  inCurrentRound,
  isLotPushedBack,
  nextRoundCycleKey,
  PUSHED_BACK_NOTE,
  type SentLot,
} from "./auctioneerPushedBackLotService.js";
import {
  LOT_REMOVED_CODE,
  moveReportsToLotsPushedAgain,
  onlyRemovedLotsLeft,
  waitsToBeSentAgain,
  type AssignedLot,
} from "./auctioneerRemovedLotService.js";
import {
  AUCTIONEER_LOT_REASSIGNED,
  type AuctioneerHandOverCandidate,
  auctioneerLotReassignedMessage,
  findAuctioneerHandOverAwayFrom,
  handOverReassignedAuctioneerLots,
} from "./auctioneerReassignmentService.js";
import {
  clearScheduleADescriptionCacheForTests,
  isScheduleAReference,
  scheduleADescriptionFromItems,
  withScheduleADescriptions,
} from "./auctioneerScheduleADescription.js";
// Appraisals (owner 2026-12-03; "Just Appraisal" and several people 2026-12-04) are
// listed, claimed, opened and returned by their own module.
import {
  SALVAGE_APPRAISAL_KIND,
  claimSalvageAppraisal,
  clearSalvageAppraisalCacheForTests,
  clearSalvageAppraisalCacheForUser,
  isKnownSalvageAppraisalCycle,
  salvageAppraisalIncomingRows,
  salvageAppraisalSetup,
} from "./auctioneerSalvageAppraisalService.js";

export class Auctioneer2ServiceError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(message: string, statusCode: number, code: string) {
    super(message);
    this.name = "Auctioneer2ServiceError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function reconcileEventIdentity(sources: unknown[], standaloneEvents: unknown[] = []): string | undefined {
  try {
    return resolveAuctioneerEventIdentity([
      ...sources.map((source) => readAuctioneerEventIdentity(source)),
      ...standaloneEvents.map((source) => readAuctioneerEventIdentity(source, { standaloneEvent: true })),
    ]);
  } catch (error) {
    if (error instanceof AuctioneerEventIdentityError) throw new Auctioneer2ServiceError(error.message, 409, error.code);
    throw error;
  }
}

function assertEventContractContext(source: unknown, contractId: string, standaloneContract = false): void {
  if (readAuctioneerContractIdentityCandidates(source, { standaloneContract }).some((id) => id !== contractId)) {
    throw new Auctioneer2ServiceError(
      "The imported auction event metadata refers to a different contract. Refresh Incoming before retrying.",
      409, "auctioneer_event_context_changed"
    );
  }
}

type NormalizedContract = {
  id: string;
  contractNo: string;
  status?: string;
  customerName?: string;
  consignorName?: string;
  salespersonName?: string;
  /** Free text the office wrote on the contract, e.g. "Farm equipment". */
  description?: string;
  eventId?: string;
  eventTitle?: string;
  eventDate?: string;
  eventTime?: string;
  eventClosed?: boolean;
  reopenUntil?: string;
  location?: string;
  /** The sale's currency as Auctioneer 2.0 sends it ("CAD" / "USD"). */
  currency?: string;
  categories?: string;
  hasScheduleA?: boolean;
  hasUnknownLots?: boolean;
  lotCount?: number;
  assignedUserId?: string;
  assignedUserName?: string;
  assignedUserEmail?: string;
  raw: Auctioneer2Record;
};

type NormalizedTask = {
  id?: string;
  contractId?: string;
  contractNo?: string;
  submissionId?: string;
  lotId?: string;
  eventId?: string;
  assignedUserId?: string;
  assignedUserName?: string;
  assignedUserEmail?: string;
  raw: Auctioneer2Record;
  embeddedLot?: Auctioneer2Record;
};

type IncomingSource = {
  contracts: Auctioneer2Record[];
  tasks: Auctioneer2Record[];
  /**
   * Proposals this user works from their list (owner 2026-10-28), by contract
   * id: the items pushed to the user. Such a Proposal never takes the
   * contract-level Proposal path below; see PROPOSAL LISTS.
   */
  proposalLists?: Map<string, IAuctioneerProposalItem[]>;
};

type ExpiringRecords = {
  records: Auctioneer2Record[];
  expiresAt: number;
};

/** Incoming contracts after the user's Proposal lists were confirmed. */
type AdmittedContracts = {
  records: Auctioneer2Record[];
  proposalLists: Map<string, IAuctioneerProposalItem[]>;
};

const contractCaches = new Map<string, AdmittedContracts & { expiresAt: number }>();
const contractPromises = new Map<string, Promise<AdmittedContracts>>();
const incomingCacheGenerations = new Map<string, number>();
const taskCaches = new Map<string, ExpiringRecords>();
const taskPromises = new Map<string, Promise<Auctioneer2Record[]>>();

function isRecord(value: unknown): value is Auctioneer2Record {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/*
   A LOT NUMBER FIXED IN THE REPORT REACHES THE RETRY (deep check 2026-12-17).
   A failed send retries its frozen copy of the report, so a lot whose number
   Auctioneer refused (LOT_NUMBER_CONFLICT) sent the same refused number on
   every Retry, even after the user corrected it (826258 lot tag 12, NB93571,
   826152, 826188, 826110, 826236: 33 failed sends). On Retry, only a lot that
   failed on its number and is not yet in Auctioneer takes its current number
   from the report; everything else stays frozen.

   A send that failed before 2026-12-17 saved Auctioneer's refusal only as
   "status 409" (its reason was dropped; see auctioneer2Client.ts), and most
   of those were this refusal. Such a lot takes the corrected number too, so
   the user's first Retry after fixing it sends it (owner 2026-12-18, 826188:
   lot 40 refused four times). If the 409 was something else, Auctioneer now
   says what, and the number is the one the user chose.
*/
const LEGACY_AUCTIONEER_409 = "Auctioneer 2.0 rejected the request with status 409.";
function withCorrectedLotNumbers(
  manifest: Auctioneer2Record,
  checkpoints: Array<{ status?: string; lastError?: string; conditionReportCompletedAt?: Date }> | undefined,
  currentLots: unknown
): Auctioneer2Record {
  const frozen = isRecord(manifest.previewData) && Array.isArray(manifest.previewData.lots) ? manifest.previewData.lots : null;
  const current = Array.isArray(currentLots) ? currentLots.filter(isRecord) : [];
  if (!frozen || !Array.isArray(checkpoints) || current.length === 0) return manifest;
  const text = (value: unknown) => typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  const lotNumber = (lot: Auctioneer2Record) => text(lot.lot_number ?? lot.lotNumber);
  const sameLot = (key: "lot_id" | "auctioneer_source_key", lot: Auctioneer2Record) => {
    const value = text(lot[key]);
    const matches = value ? current.filter((candidate) => text(candidate[key]) === value) : [];
    return matches.length === 1 ? matches[0] : undefined;
  };
  let changed = false;
  const lots = frozen.map((lot, index) => {
    const checkpoint = checkpoints[index];
    if (!isRecord(lot) || !checkpoint || checkpoint.status === "sent" || checkpoint.conditionReportCompletedAt) return lot;
    const lastError = String(checkpoint.lastError || "").trim();
    if (lastError !== LEGACY_AUCTIONEER_409 &&
        !/^LOT_NUMBER_CONFLICT:|already uses this lot number|is already assigned within/.test(lastError)) return lot;
    const now = sameLot("lot_id", lot) || sameLot("auctioneer_source_key", lot);
    const corrected = now ? lotNumber(now) : "";
    if (!corrected || corrected === lotNumber(lot)) return lot;
    changed = true;
    const { lotNumber: _frozenNumber, ...rest } = lot;
    return { ...rest, lot_number: corrected };
  });
  return changed ? { ...manifest, previewData: { ...(manifest.previewData as Auctioneer2Record), lots } } : manifest;
}

function getPath(record: Auctioneer2Record, path: string): unknown {
  let value: unknown = record;
  for (const part of path.split(".")) {
    if (!isRecord(value)) return undefined;
    value = value[part];
  }
  return value;
}

function firstValue(record: Auctioneer2Record, paths: string[]): unknown {
  for (const path of paths) {
    const value = getPath(record, path);
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
}

function textValue(record: Auctioneer2Record, paths: string[]): string | undefined {
  const value = firstValue(record, paths);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || undefined;
  }
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  return undefined;
}

type ContractContactNames = { consignorName?: string; salespersonName?: string };
const CONTRACT_CONTACT_PATHS = {
  consignorName: ["consignorName", "consignor_name", "consignerName", "consigner_name", "consignor.name", "consignor.displayName", "consigner.name", "consigner.displayName"],
  salespersonName: ["salespersonName", "salesperson_name", "salesPersonName", "sales_person_name", "salesperson.name", "salesperson.displayName", "salesPerson.name", "salesPerson.displayName"],
} satisfies Record<keyof ContractContactNames, string[]>;

// Display metadata only: never infer either role from the customer, assignee,
// appraiser, a user ID, email address, or an arbitrary nested provider object.
function contractContactNames(source: unknown, contractId: string): ContractContactNames {
  if (!isRecord(source) || readAuctioneerContractIdentityCandidates(source).some((id) => id !== contractId)) return {};
  const contexts = [source, ...["contract", "lot.contract", "asset.contract", "item.contract"]
    .map((path) => getPath(source, path)).filter(isRecord)];
  const names: ContractContactNames = {};
  for (const field of ["consignorName", "salespersonName"] as const) {
    for (const context of contexts) {
      for (const path of CONTRACT_CONTACT_PATHS[field]) {
        const raw = getPath(context, path);
        if (typeof raw !== "string" || raw.length > 300) continue;
        const value = raw.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
        if (value) { names[field] = value; break; }
      }
      if (names[field]) break;
    }
  }
  return names;
}

function savedContractContactNames(workItem: {
  contract: { id: string };
  snapshot?: { contract?: unknown; tasks?: unknown[] };
}): ContractContactNames {
  const contractId = workItem.contract.id;
  const result = contractContactNames(workItem.contract, contractId);
  if (result.consignorName && result.salespersonName) return result;
  // Legacy snapshots may contain these names even though the old projection
  // dropped them. Read that evidence without rewriting the frozen work item.
  for (const source of [workItem.snapshot?.contract, ...(workItem.snapshot?.tasks || [])]) {
    if (result.consignorName && result.salespersonName) break;
    if (!isRecord(source)) continue;
    if (source === workItem.snapshot?.contract &&
        readAuctioneerContractIdentityCandidates(source, { standaloneContract: true }).some((id) => id !== contractId)) continue;
    const names = contractContactNames(source, contractId);
    result.consignorName ||= names.consignorName;
    result.salespersonName ||= names.salespersonName;
  }
  return Object.fromEntries(Object.entries(result).filter(([, value]) => value !== undefined));
}

// Authority aliases are not display fallbacks: ignore invalid/blank containers,
// but never prefer one explicit owner/status over contradictory evidence.
function authorityTextValue(record: Auctioneer2Record, paths: string[]): string | undefined {
  const values = paths.map((path) => getPath(record, path))
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim()).filter(Boolean);
  if (new Set(values.map((value) => value.toLowerCase())).size > 1) {
    throw new Auctioneer2ServiceError(
      "Auctioneer 2.0 returned conflicting assignment or status values.",
      502, "auctioneer2_invalid_response"
    );
  }
  return values[0];
}

function assignmentValues(record: Auctioneer2Record) {
  return {
    assignedUserId: authorityTextValue(record, [
      "assignedTo.id",
      "assignedTo._id",
      "assigned_to.id",
      "assigned_to._id",
      "assignedTo",
      "assigned_to",
      "assignedUserId",
      "assigned_user_id",
      "assetInsightUserId",
      "asset_insight_user_id",
      "assignedUser.id",
      "assignedUser._id",
      "assignee.id",
      "assignee._id",
    ]),
    assignedUserName: textValue(record, [
      "assignedTo.displayName",
      "assignedTo.username",
      "assignedTo.name",
      "assigned_to.displayName",
      "assigned_to.username",
      "assigned_to.name",
      "assignedUserName",
      "assigned_user_name",
      "assetInsightUserName",
      "asset_insight_user_name",
      "assignedUser.displayName",
      "assignedUser.username",
      "assignedUser.name",
      "assignee.displayName",
      "assignee.username",
      "assignee.name",
    ]),
    assignedUserEmail: textValue(record, [
      "assignedTo.email",
      "assigned_to.email",
      "assignedUserEmail",
      "assigned_user_email",
      "assetInsightUserEmail",
      "asset_insight_user_email",
      "assignedUser.email",
      "assignee.email",
    ]),
  };
}

function booleanValue(record: Auctioneer2Record, paths: string[]): boolean | undefined {
  const value = firstValue(record, paths);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    if (["true", "yes", "1"].includes(value.toLowerCase())) return true;
    if (["false", "no", "0"].includes(value.toLowerCase())) return false;
  }
  return undefined;
}

function numberValue(record: Auctioneer2Record, paths: string[]): number | undefined {
  const value = firstValue(record, paths);
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function nestedRecord(record: Auctioneer2Record, paths: string[]): Auctioneer2Record | undefined {
  const value = firstValue(record, paths);
  return isRecord(value) ? value : undefined;
}

function normalizedRecordArray(
  record: Auctioneer2Record,
  paths: string[],
  stringField: "name" | "url"
): Auctioneer2Record[] {
  for (const path of paths) {
    const value = getPath(record, path);
    if (!Array.isArray(value)) continue;
    return value
      .map((item) =>
        isRecord(item)
          ? item
          : typeof item === "string" && item.trim()
            ? { [stringField]: item.trim() }
            : null
      )
      .filter((item): item is Auctioneer2Record => Boolean(item));
  }
  return [];
}

function categoryText(record: Auctioneer2Record): string | undefined {
  const value = firstValue(record, ["categories", "category", "assetCategory", "asset_category"]);
  if (Array.isArray(value)) {
    const categories = value
      .map((item) => (typeof item === "string" ? item : isRecord(item) ? textValue(item, ["name", "title"]) : undefined))
      .filter((item): item is string => Boolean(item));
    return categories.length ? categories.join(", ") : undefined;
  }
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

const CONTRACT_ID_KEYS = [
  "id",
  "_id",
  "contractId",
  "contract_id",
  "contractGuid",
  "contract_guid",
  "uuid",
];

export function normalizeAuctioneer2Contract(raw: Auctioneer2Record): NormalizedContract | null {
  const id = textValue(raw, CONTRACT_ID_KEYS);
  if (!id) return null;
  const contractNo =
    textValue(raw, [
      "contractNo",
      "contract_no",
      "contractNumber",
      "contract_number",
      "number",
    ]) || id;
  return {
    id,
    contractNo,
    status: authorityTextValue(raw, ["status", "contractStatus", "contract_status"]),
    ...assignmentValues(raw),
    ...contractContactNames(raw, id),
    customerName: textValue(raw, [
      "customerName",
      "customer_name",
      "customer.name",
      "clientName",
      "client.name",
      "ownerName",
    ]),
    // The contract's own description only — never a nested contract's, for
    // the same reason the contact names ignore a foreign embedded contract.
    description: textValue(raw, ["description", "contractDescription", "contract_description"]),
    eventId: reconcileEventIdentity([raw]),
    eventTime: textValue(raw, ["eventTime"]),
    ...(typeof raw.eventClosed === "boolean" ? { eventClosed: raw.eventClosed } : {}),
    reopenUntil: textValue(raw, ["reopenUntil"]),
    eventTitle: textValue(raw, [
      "eventTitle",
      "event_title",
      "event.title",
      "event.name",
      "auctionTitle",
    ]),
    eventDate: textValue(raw, [
      "eventDate",
      "event_date",
      "event.date",
      "closeDate",
      "saleDate",
    ]),
    location: textValue(raw, [
      "location",
      "saleLocation",
      "sale_location",
      "event.location",
      "address",
    ]),
    currency: auctioneerSaleCurrency(raw),
    categories: categoryText(raw),
    hasScheduleA: booleanValue(raw, ["hasScheduleA", "has_schedule_a", "scheduleA"]),
    hasUnknownLots: booleanValue(raw, ["hasUnknownLots", "has_unknown_lots", "unknownLots"]),
    lotCount: numberValue(raw, [
      "lotCount",
      "lot_count",
      "lotsCount",
      "scheduleALotCount",
      "unknownLotCount",
    ]),
    raw,
  };
}

function isIncomingProposalContract(contract: NormalizedContract): boolean {
  return (
    contract.status?.trim().toLowerCase() ===
    AUCTIONEER2_INCOMING_CONTRACT_STATUS.toLowerCase()
  );
}

function normalizeTask(raw: Auctioneer2Record): NormalizedTask {
  const embeddedLot = nestedRecord(raw, ["lot", "asset", "item"]);
  const submission = nestedRecord(raw, ["submission"]);
  return {
    ...assignmentValues(raw),
    id: textValue(raw, ["id", "taskId", "task_id"]),
    contractId:
      textValue(raw, ["contractId", "contract_id", "contract.id"]) ||
      (embeddedLot ? textValue(embeddedLot, ["contractId", "contract_id", "contract.id"]) : undefined),
    contractNo: textValue(raw, [
      "contractNo",
      "contract_no",
      "contractNumber",
      "contract.contractNo",
    ]),
    submissionId:
      textValue(raw, ["submissionId", "submission_id", "submissionGuid", "submission_guid"]) ||
      (submission ? textValue(submission, ["id", "guid", "submissionId"]) : undefined),
    lotId:
      textValue(raw, ["lotRowGuid", "lot_row_guid", "lotId", "lot_id"]) ||
      (embeddedLot
        ? textValue(embeddedLot, [
            "rowGuid",
            "row_guid",
            "lotRowGuid",
            "lot_row_guid",
            "id",
            "lotId",
            "lot_id",
          ])
        : undefined),
    eventId: reconcileEventIdentity([raw]),
    raw,
    embeddedLot,
  };
}

export function normalizeAuctioneer2Lot(
  raw: Auctioneer2Record,
  fallback: { sourceKey: string; lotId?: string; submissionId?: string }
): IAuctioneerSourceLot {
  const lotNumberValue = firstValue(raw, ["lotNumber", "lot_number", "number", "contractLotRef"]);
  const yearValue = firstValue(raw, ["year", "manufactureYear", "manufacture_year"]);
  const serialNumber = textValue(raw, [
    "serialNumber",
    "serial_number",
    "serialNo",
    "serial_no",
    "sn_vin",
    "vin",
  ]);
  const explicitYear =
    typeof yearValue === "number"
      ? yearValue
      : typeof yearValue === "string" && yearValue.trim()
        ? yearValue
        : undefined;
  const services = normalizedRecordArray(
    raw,
    ["services", "selectedServices", "submission.selectedServices", "lot.services"],
    "name"
  );
  const sourcePhotos = normalizedRecordArray(
    raw,
    ["photos", "sourcePhotos", "images", "lot.photos"],
    "url"
  );
  const scheduleALineId = textValue(raw, ["scheduleALineId", "schedule_a_line_id"]);
  const scheduleAItemTitle = textValue(raw, ["scheduleAItemTitle", "schedule_a_item_title"]);
  return {
    sourceKey: fallback.sourceKey,
    lotId:
      textValue(raw, [
        "rowGuid",
        "row_guid",
        "lotRowGuid",
        "lot_row_guid",
        "id",
        "lotId",
        "lot_id",
      ]) || fallback.lotId,
    submissionId:
      textValue(raw, ["submissionId", "submission_id", "submissionGuid", "submission_guid"]) ||
      fallback.submissionId,
    lotNumber:
      typeof lotNumberValue === "string" || typeof lotNumberValue === "number"
        ? lotNumberValue
        : undefined,
    title: textValue(raw, ["title", "name", "assetTitle", "asset_title"]),
    description: textValue(raw, ["description", "assetDescription", "asset_description"]),
    details: textValue(raw, ["details", "notes", "specifications"]),
    categories: categoryText(raw),
    serialNumber,
    make: textValue(raw, ["make", "manufacturer"]),
    model: textValue(raw, ["model"]),
    // Keep source provenance intact here. VIN decoding happens later in the
    // report enrichment pipeline, where an authoritative vPIC year can take
    // precedence over the deterministic 10th-character fallback.
    year: explicitYear,
    conditionReport: textValue(raw, [
      "conditionReport",
      "condition_report",
      "condition",
      "conditionNotes",
    ]),
    // Owner 2026-10-28: the lot's Schedule A item and whether it is ticked
    // "Several lots". Absent from an older Auctioneer, which reads as false:
    // only an explicit tick lets an item come back as more than one lot.
    ...(scheduleALineId ? { scheduleALineId } : {}),
    severalLots: booleanValue(raw, ["severalLots", "several_lots"]) === true,
    ...(scheduleAItemTitle ? { scheduleAItemTitle } : {}),
    ...(services.length ? { services } : {}),
    ...(sourcePhotos.length ? { sourcePhotos } : {}),
    raw,
  };
}

function stableHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function incomingAssignment(tasks: NormalizedTask[]) {
  const task = tasks.find((item) => item.assignedUserId);
  return {
    assignedUserId: task?.assignedUserId,
    assignedUserName: task?.assignedUserName,
    assignedUserEmail: task?.assignedUserEmail,
  };
}

function userIdsMatch(first: string, second: string) {
  return first.trim().toLowerCase() === second.trim().toLowerCase();
}

function taskCycleKeyFor(contractId: string, task: NormalizedTask): string {
  const identity = task.lotId
    ? `lot:${task.lotId}`
    : task.id
      ? `task:${task.id}`
      : task.submissionId
        ? `submission:${task.submissionId}`
        : "";
  if (!identity) {
    throw new Auctioneer2ServiceError(
      "Auctioneer 2.0 returned an incoming task without a stable lot, submission, or task ID.",
      502,
      "auctioneer2_invalid_response"
    );
  }
  // Known Auctioneer lots retain the same cycle even if their surrounding task
  // or submission identifiers change. Namespacing also prevents unrelated ID
  // types from colliding when the provider happens to reuse an opaque value.
  return stableHash(`${contractId}:${identity}`);
}

/*
   ── A PROPOSAL SHARED BY SEVERAL PEOPLE (owner 2026-12-11, contract 826182) ──

   "When multi users are assign to Asset, Proposal. When its claimed by first
   person, it seems to lock it for other. We want everyone to be able to claim
   it, another person can still be added later."

   Auctioneer 2.0 keeps one grant per person on a whole-contract Proposal and
   lists it to each of them as their own (assignedUserId is the caller). The
   claim was one per contract, so the first person to open it held it and
   everyone else read "<name> is working on this contract". Each person now
   claims their own work item under their own key, exactly as a Proposal list
   or an Appraisal already does; a person added later simply finds it
   available. A claim made before this change keeps the contract-wide key and
   stays with its person. Sending to the Originator and the merge are in
   auctioneerSharedProposalService.ts (proposalContractCycleKey,
   ownSharedProposalCycleKeys and isProposalContractWorkItem live there too).
*/

function describeAssignedLots(lots: readonly IAuctioneerSourceLot[]): string {
  return scheduleADescriptionFromItems(lots.map((lot) => {
    const number = String(lot.lotNumber ?? "").trim();
    if (!number) return lot;
    const reference = /^lot\b/i.test(number) ? number : `Lot ${number}`;
    const name = lot.title || [lot.year, lot.make, lot.model].filter(Boolean).join(" ");
    return { ...lot, title: name ? `${reference} – ${name}` : reference };
  }));
}

/*
   THE ASSIGNED ITEM COMES FIRST (owner 2026-12-18, contract 826154). A lot
   assigned on its own (one Incoming row per lot) is described by its item:
   lot number, year, make, model and serial. Before, that showed only when
   the contract's description was blank or "See Schedule A"; with the
   office's own description ("Wholesale vehicles") all four rows read the
   same and only "Schedule A" told them apart. The office's description
   still follows the item when it adds anything.
       "Lot 1389 – 2014 Chevrolet Trax (S/N 3GNCJSSB0EL177458) · Wholesale vehicles"
*/
function withAssignedItem(item: string, contractDescription: unknown): string {
  const own = typeof contractDescription === "string" ? contractDescription.trim() : "";
  if (!item) return own;
  if (!own || isScheduleAReference(own) || item.toLowerCase().includes(own.toLowerCase())) return item;
  return `${item} · ${own}`;
}

/** A task can describe its assigned lot without granting access to the rest of the contract. */
function assignedLotDescription(tasks: readonly NormalizedTask[], contractId: string): string {
  const lots = tasks.flatMap((task) => {
    if (!task.lotId || !task.embeddedLot ||
        readAuctioneerContractIdentityCandidates(task.raw).some((id) => id !== contractId)) return [];
    const lot = normalizeAuctioneer2Lot(task.embeddedLot, { sourceKey: "" });
    return lot.lotId === task.lotId ? [lot] : [];
  });
  return describeAssignedLots(lots);
}

function savedAssignedLotDescription(
  workItem?: Pick<IAuctioneerWorkItem, "cycleKey" | "contract" | "snapshot" | "sharedProposal">,
  lotId?: string
): string {
  if (!workItem?.snapshot?.tasks?.length || isProposalContractWorkItem(workItem)) return "";
  const lots = workItem.snapshot.lots || [];
  return describeAssignedLots(lotId ? lots.filter((lot) => lot.lotId === lotId) : lots);
}

function addTaskIdentityCycleKeys(
  keys: Set<string>,
  contractId: string,
  task: Pick<NormalizedTask, "id" | "lotId" | "submissionId" | "raw">
) {
  if (task.lotId) {
    keys.add(taskCycleKeyFor(contractId, { lotId: task.lotId, raw: task.raw }));
  }
  if (task.id) {
    keys.add(taskCycleKeyFor(contractId, { id: task.id, raw: task.raw }));
  }
  if (task.submissionId) {
    keys.add(
      taskCycleKeyFor(contractId, {
        submissionId: task.submissionId,
        raw: task.raw,
      })
    );
  }
}

function snapshotTaskCycleKeys(workItem: any): string[] {
  const contractId = String(workItem?.contract?.id || "").trim();
  const snapshotTasks = Array.isArray(workItem?.snapshot?.tasks)
    ? workItem.snapshot.tasks
    : [];
  if (!contractId) return [];
  const keys = new Set<string>();
  for (const rawTask of snapshotTasks) {
    if (!isRecord(rawTask)) continue;
    const task = normalizeTask(rawTask);
    if (!task.submissionId && !task.id && !task.lotId) continue;
    addTaskIdentityCycleKeys(keys, contractId, task);
  }
  const snapshotLots = Array.isArray(workItem?.snapshot?.lots)
    ? workItem.snapshot.lots
    : [];
  for (const rawLot of snapshotLots) {
    if (!isRecord(rawLot)) continue;
    const lotId = textValue(rawLot, [
      "rowGuid",
      "row_guid",
      "lotRowGuid",
      "lot_row_guid",
      "lotId",
      "lot_id",
      "id",
    ]);
    const submissionId = textValue(rawLot, [
      "submissionId",
      "submission_id",
      "submissionGuid",
      "submission_guid",
    ]);
    if (!lotId && !submissionId) continue;
    addTaskIdentityCycleKeys(keys, contractId, {
      lotId,
      submissionId,
      raw: rawLot,
    });
  }
  const deliveryLots = Array.isArray(workItem?.delivery?.lots)
    ? workItem.delivery.lots
    : [];
  for (const checkpoint of deliveryLots) {
    if (!isRecord(checkpoint)) continue;
    for (const lotId of [checkpoint.sourceLotId, checkpoint.createdLotId]) {
      const normalizedLotId =
        typeof lotId === "string" || typeof lotId === "number"
          ? String(lotId).trim()
          : "";
      if (!normalizedLotId) continue;
      addTaskIdentityCycleKeys(keys, contractId, {
        lotId: normalizedLotId,
        raw: checkpoint,
      });
    }
    for (const submissionId of [
      checkpoint.sourceSubmissionId,
      checkpoint.createdSubmissionId,
    ]) {
      const normalizedSubmissionId =
        typeof submissionId === "string" || typeof submissionId === "number"
          ? String(submissionId).trim()
          : "";
      if (!normalizedSubmissionId) continue;
      addTaskIdentityCycleKeys(keys, contractId, {
        submissionId: normalizedSubmissionId,
        raw: checkpoint,
      });
    }
  }
  return [...keys];
}

function contractCacheKey(userId: string): string {
  return userId.trim().toLowerCase();
}

function taskCacheKey(userId: string, contractId?: string): string {
  return `${userId.trim().toLowerCase()}\u0000${String(contractId || "").trim()}`;
}

// Cache completed reads briefly and coalesce identical in-flight reads. The latter is
// important under dashboard fan-out: a TTL alone would still issue concurrent misses.
async function loadContractsForUser(
  userId: string,
  force = false
): Promise<AdmittedContracts> {
  const key = contractCacheKey(userId);
  const now = Date.now();
  for (const [cachedKey, cachedValue] of contractCaches) {
    if (cachedValue.expiresAt <= now && !contractPromises.has(cachedKey)) {
      contractCaches.delete(cachedKey);
    }
  }
  const cached = contractCaches.get(key);
  if (!force && cached && cached.expiresAt > now) {
    return { records: cached.records, proposalLists: cached.proposalLists };
  }
  const inFlight = contractPromises.get(key);
  if (!force && inFlight) return inFlight;
  const generation = incomingCacheGenerations.get(key) || 0;
  const promise = listIncomingContracts(userId, true)
    .then((contracts) => admitIncomingContracts(contracts, userId, { fresh: force }))
    .then((admitted) => {
      if ((incomingCacheGenerations.get(key) || 0) === generation) contractCaches.set(key, {
        ...admitted,
        expiresAt: Date.now() + 15_000,
      });
      return admitted;
    })
    .finally(() => {
      if (contractPromises.get(key) === promise) contractPromises.delete(key);
    });
  contractPromises.set(key, promise);
  return promise;
}

function validateAssignedContracts(
  records: Auctioneer2Record[],
  requestedUserId: string
): Auctioneer2Record[] {
  for (const record of records) {
    const contract = normalizeAuctioneer2Contract(record);
    if (!contract) {
      throw new Auctioneer2ServiceError(
        "Auctioneer 2.0 returned an incoming contract without a stable ID.",
        502,
        "auctioneer2_invalid_response"
      );
    }
    if (isIncomingProposalContract(contract) && !contract.assignedUserId) {
      throw new Auctioneer2ServiceError(
        "Auctioneer 2.0 returned a proposal contract without an Asset Insight assignee.",
        502,
        "auctioneer2_invalid_response"
      );
    }
    if (
      contract.assignedUserId &&
      !userIdsMatch(contract.assignedUserId, requestedUserId)
    ) {
      throw new Auctioneer2ServiceError(
        "Auctioneer 2.0 returned work assigned to a different Asset Insight user.",
        502,
        "auctioneer2_invalid_response"
      );
    }
  }
  return records;
}

/*
   ── PROPOSAL LISTS (owner 2026-10-28) ─────────────────────────────────────

   A Proposal used to be pushed to ONE Asset Insight user, named on the
   contract (assignedUserId). The office can now upload a Schedule A list onto
   the Proposal and push its items to several users. Auctioneer then returns
   the Proposal to every user who has items pushed to them, still naming only
   the contract-level assignee (or nobody) — so "assigned to someone else" no
   longer proves the record is foreign.

   The proof is Auctioneer's own per-user list, GET
   /contracts/:id/schedule-a-items?userId=: a Proposal is this user's list
   work when it holds items pushed to them. Such a record is admitted with the
   user as its assignee — that is what it is for this user — and its items
   travel beside it. Everything else keeps the earlier rules exactly:
     - assigned to this user, nothing pushed, no list at all: the older
       single-user Proposal, unchanged;
     - assigned to this user, a list exists but none of it is theirs: not
       their work, left out (it can only be returned item by item);
     - not assigned to this user and nothing pushed: foreign, refused as an
       invalid provider response, as before.
   When the list cannot be read, a record assigned to the user stays as the
   older Proposal (claiming re-reads strictly) and any other is left out
   rather than guessed at — it reappears on the next successful read.
*/
type ProposalListRead = { hasScheduleA: boolean; items: Auctioneer2ScheduleAItem[] } | undefined;
const PROPOSAL_LIST_CACHE_MS = 15_000;
const proposalListCaches = new Map<string, { value: ProposalListRead; expiresAt: number }>();
const proposalListPromises = new Map<string, Promise<ProposalListRead>>();

/**
 * One contract's list, for one user or (userId "") everybody. Shared by all
 * callers for a short window like the Incoming reads. With strict, the read
 * is fresh and a failure is thrown, for decisions that create work.
 */
async function readProposalList(
  contractId: string,
  userId: string,
  options: { fresh?: boolean; strict?: boolean } = {}
): Promise<ProposalListRead> {
  const key = `${contractId}\u0000${userId.trim().toLowerCase()}`;
  const now = Date.now();
  for (const [cachedKey, value] of proposalListCaches) {
    if (value.expiresAt <= now && !proposalListPromises.has(cachedKey)) proposalListCaches.delete(cachedKey);
  }
  const reuse = !options.fresh && !options.strict;
  const cached = proposalListCaches.get(key);
  if (reuse && cached && cached.expiresAt > now) return cached.value;
  const inFlight = proposalListPromises.get(key);
  if (reuse && inFlight) return inFlight;
  const read = Promise.resolve()
    .then(() => (userId ? getContractScheduleAItems(contractId, { userId }) : getContractScheduleAItems(contractId)))
    .then(({ hasScheduleA, items }) => ({ hasScheduleA, items: userId ? proposalItemsPushedTo(items, userId) : items }));
  if (options.strict) {
    const value = await read;
    proposalListCaches.set(key, { value, expiresAt: Date.now() + PROPOSAL_LIST_CACHE_MS });
    return value;
  }
  const promise: Promise<ProposalListRead> = read
    .then((value) => {
      if (proposalListPromises.get(key) === promise) {
        proposalListCaches.set(key, { value, expiresAt: Date.now() + PROPOSAL_LIST_CACHE_MS });
      }
      return value;
    })
    .catch((error) => {
      if (proposalListPromises.get(key) === promise) {
        proposalListCaches.set(key, { value: undefined, expiresAt: Date.now() + PROPOSAL_LIST_CACHE_MS });
      }
      console.warn("[Auctioneer2] A Proposal's list could not be read", {
        contractId,
        perUser: Boolean(userId),
        code: error instanceof Auctioneer2ClientError ? error.code : "unexpected",
        upstreamStatus: error instanceof Auctioneer2ClientError ? error.upstreamStatus : undefined,
      });
      return undefined;
    })
    .finally(() => {
      if (proposalListPromises.get(key) === promise) proposalListPromises.delete(key);
    });
  proposalListPromises.set(key, promise);
  return promise;
}

const ASSIGNMENT_KEYS = [
  "assignedTo", "assigned_to", "assignedUserId", "assigned_user_id", "assetInsightUserId",
  "asset_insight_user_id", "assignedUser", "assignee", "assignedUserName", "assigned_user_name",
  "assetInsightUserName", "asset_insight_user_name", "assignedUserEmail", "assigned_user_email",
  "assetInsightUserEmail", "asset_insight_user_email",
];

/** The record as this user's list work: they are its assignee for their items. */
function withProposalListAssignee(record: Auctioneer2Record, userId: string): Auctioneer2Record {
  const admitted: Auctioneer2Record = { ...record };
  for (const key of ASSIGNMENT_KEYS) delete admitted[key];
  admitted.assignedUserId = userId;
  return admitted;
}

async function admitIncomingContracts(
  records: Auctioneer2Record[],
  userId: string,
  options: { fresh?: boolean; freshContractId?: string } = {}
): Promise<AdmittedContracts> {
  const proposalLists = new Map<string, IAuctioneerProposalItem[]>();
  const admitted = await Promise.all(records.map(async (record): Promise<Auctioneer2Record | null> => {
    const contract = normalizeAuctioneer2Contract(record);
    if (!contract || !isIncomingProposalContract(contract)) return record;
    const assignedToUser = Boolean(contract.assignedUserId && userIdsMatch(contract.assignedUserId, userId));
    // A decision about one contract (Continue, Re-Open) reads only that one
    // afresh; the others may answer from the short shared cache.
    const read = { fresh: Boolean(options.fresh || contract.id === options.freshContractId) };
    const mine = await readProposalList(contract.id, userId, read);
    if (mine?.items.length) {
      proposalLists.set(contract.id, proposalItemsFromScheduleAItems(mine.items));
      return withProposalListAssignee(record, userId);
    }
    if (!mine) return assignedToUser ? record : null;
    if (!assignedToUser) return record;
    const whole = await readProposalList(contract.id, "", read);
    return whole && isProposalListResponse(whole.items) ? null : record;
  }));
  return {
    records: validateAssignedContracts(admitted.filter((record): record is Auctioneer2Record => Boolean(record)), userId),
    proposalLists,
  };
}

function validateAssignedTasks(
  records: Auctioneer2Record[],
  requestedUserId: string
): Auctioneer2Record[] {
  // Treat cross-user data as an invalid provider response, never as an item that can be
  // hidden in presentation code; this is an authorization boundary as well as validation.
  for (const record of records) {
    const assignment = normalizeTask(record).assignedUserId;
    if (assignment && !userIdsMatch(assignment, requestedUserId)) {
      throw new Auctioneer2ServiceError(
        "Auctioneer 2.0 returned work assigned to a different Asset Insight user.",
        502,
        "auctioneer2_invalid_response"
      );
    }
  }
  return records;
}

async function loadTasksForUser(
  userId: string,
  force = false,
  contractId?: string
): Promise<Auctioneer2Record[]> {
  const key = taskCacheKey(userId, contractId);
  const now = Date.now();
  for (const [cachedKey, cachedValue] of taskCaches) {
    if (cachedValue.expiresAt <= now && !taskPromises.has(cachedKey)) {
      taskCaches.delete(cachedKey);
    }
  }
  const cached = taskCaches.get(key);
  if (!force && cached && cached.expiresAt > now) return cached.records;
  const inFlight = taskPromises.get(key);
  if (!force && inFlight) return inFlight;
  const generation = incomingCacheGenerations.get(contractCacheKey(userId)) || 0;
  const promise = listIncomingTasks(userId, contractId)
    .then((tasks) => validateAssignedTasks(tasks, userId))
    .then((tasks) => {
      if ((incomingCacheGenerations.get(contractCacheKey(userId)) || 0) === generation) taskCaches.set(key, {
        records: tasks,
        expiresAt: Date.now() + 15_000,
      });
      return tasks;
    })
    .finally(() => {
      if (taskPromises.get(key) === promise) taskPromises.delete(key);
    });
  taskPromises.set(key, promise);
  return promise;
}

async function loadIncomingSource(
  userId: string,
  force = false
): Promise<IncomingSource> {
  // The contracts and the tasks are read at the same time: neither needs the
  // other, and one after the other they pushed Incoming toward the 15-second
  // Auctioneer timeout (2026-12-07: loads took 8–15 s). A task failure is
  // judged below, once the contracts are known.
  const contractsRead = loadContractsForUser(userId, force);
  const tasksRead = loadTasksForUser(userId, force);
  tasksRead.catch(() => undefined);
  return withIncomingTasks(await contractsRead, tasksRead);
}

/*
   ── A CLAIM READS ONLY ITS OWN PROPOSAL (owner 2026-12-08, contract 826109) ──

   Riley's claim on 826109 failed with "Auctioneer 2.0 did not respond before
   the timeout" on the website and the phone. A claim re-read Auctioneer 2.0
   afresh for the contract list, the tasks, and the Schedule A list of EVERY
   Proposal the user has: about 20 calls at once for Riley, at a time its
   reads were already taking 5–15 s. A failed list was ignored, but the claim
   still waited up to the 15 s limit for the slowest one, and the extra calls
   slowed the reads the claim does need.

   When the key asked for is a whole Proposal's (the contract-level cycle),
   only that Proposal is admitted and only its own list is read. The contract
   list and the tasks are still read fresh, and every check that follows is
   unchanged, so the claim still fails closed. Any other key (a lot from a
   Proposal list, an older task-first lot, an Appraisal) reads as before.
*/
async function loadClaimSource(userId: string, cycleKey: string): Promise<IncomingSource> {
  const tasksRead = loadTasksForUser(userId, true);
  tasksRead.catch(() => undefined);
  const records = await listIncomingContracts(userId, true);
  const proposals = records.flatMap((raw) => {
    const contract = normalizeAuctioneer2Contract(raw);
    return contract && isIncomingProposalContract(contract) ? [{ raw, contract }] : [];
  });
  const ownKeys = await ownSharedProposalCycleKeys(proposals.map(({ contract }) => contract.id), userId);
  for (const { raw, contract } of proposals) {
    if (ownKeys.get(contract.id) !== cycleKey) continue;
    const source = await withIncomingTasks(await admitIncomingContracts([raw], userId, { fresh: true }), tasksRead);
    // Only this Proposal's tasks: another contract's tasks, without their
    // contract here, would otherwise read as older task-first work.
    return { ...source, tasks: source.tasks.filter((task) => taskBelongsToContract(normalizeTask(task), contract)) };
  }
  return withIncomingTasks(await admitIncomingContracts(records, userId, { fresh: true }), tasksRead);
}

async function withIncomingTasks(
  { records: contracts, proposalLists }: AdmittedContracts,
  tasksRead: Promise<Auctioneer2Record[]>
): Promise<IncomingSource> {
  // Proposal contracts are the current visibility authority and must remain
  // usable even when the legacy task feed is unavailable. Keep successful
  // task rows additive for older assignments, but never make proposal cards
  // depend on them.
  const hasProposalContracts = contracts.some((raw) => {
    const contract = normalizeAuctioneer2Contract(raw);
    return contract ? isIncomingProposalContract(contract) : false;
  });
  let tasks: Auctioneer2Record[];
  try {
    tasks = await tasksRead;
  } catch (error) {
    // Only tolerate an unavailable/unsupported legacy provider route. Domain
    // validation failures (especially a cross-user task assignment) still fail
    // closed and must never be downgraded to an empty feed.
    if (
      !hasProposalContracts ||
      !(error instanceof Auctioneer2ClientError)
    ) {
      throw error;
    }
    tasks = [];
  }
  return { contracts, tasks, proposalLists };
}

/*
   ── LAST GOOD READS (owner 2026-12-07: "fix it") ───────────────────────────

   Auctioneer 2.0 was slow to answer: fresh Incoming reads took 9.8 s and
   15.1 s against the 15 s limit, and every one over it showed users the red
   "could not connect to Auctioneer" message instead of their list. When a
   read for the Incoming LIST times out, cannot reach Auctioneer 2.0, or is
   refused as busy (429 / 5xx), the list is built from the user's last good
   reads instead, for up to INCOMING_LAST_GOOD_MS, and says since when.

   Only the list does this. Claiming, setup, Re-Open and sending read
   Auctioneer 2.0 fresh and still fail closed, so an old read can show a
   contract but never grant work on it. The rows themselves are still built
   from this server's own claims and reports, so a claim made since shows.
   A reassignment or Re-Open (clearAuctioneer2IncomingCacheForUser) drops
   the user's last good reads, since they no longer match Auctioneer.
*/
const INCOMING_LAST_GOOD_MS = 30 * 60_000;
const lastGoodIncomingSources = new Map<string, { source: IncomingSource; at: number }>();

function isSlowOrUnreachable(error: unknown): boolean {
  if (!(error instanceof Auctioneer2ClientError)) return false;
  if (error.code === "auctioneer2_timeout" || error.code === "auctioneer2_unreachable") return true;
  if (error.code === "auctioneer2_rate_limited" && error.upstreamStatus === 429) return true;
  const upstream = Number(error.upstreamStatus);
  return error.code === "auctioneer2_upstream_error" && upstream >= 500;
}

async function loadIncomingSourceForList(
  userId: string,
  force: boolean
): Promise<{ source: IncomingSource; staleSince?: number }> {
  const key = contractCacheKey(userId);
  const generation = incomingCacheGenerations.get(key) || 0;
  try {
    const source = await loadIncomingSource(userId, force);
    if ((incomingCacheGenerations.get(key) || 0) === generation) {
      const now = Date.now();
      for (const [cachedUser, snapshot] of lastGoodIncomingSources) {
        if (now - snapshot.at > INCOMING_LAST_GOOD_MS) lastGoodIncomingSources.delete(cachedUser);
      }
      lastGoodIncomingSources.set(key, { source: { ...source }, at: now });
    }
    return { source };
  } catch (error) {
    const lastGood = lastGoodIncomingSources.get(key);
    if (!isSlowOrUnreachable(error) || !lastGood) throw error;
    const ageMs = Date.now() - lastGood.at;
    if (ageMs > INCOMING_LAST_GOOD_MS) {
      lastGoodIncomingSources.delete(key);
      throw error;
    }
    console.warn("[Auctioneer2] Incoming built from the last good reads", {
      userId,
      code: (error as Auctioneer2ClientError).code,
      ageMs,
    });
    return { source: lastGood.source, staleSince: lastGood.at };
  }
}

/* Marks a list built from last good reads, without changing its JSON. */
const INCOMING_STALE_SINCE = Symbol("incomingStaleSince");

function withStaleSince<T extends unknown[]>(rows: T, staleSince: number | undefined): T {
  if (staleSince !== undefined) Object.defineProperty(rows, INCOMING_STALE_SINCE, { value: staleSince });
  return rows;
}

/** When an Incoming list was built from last good reads: their time (ms), else undefined. */
export function incomingStaleSince(rows: unknown): number | undefined {
  if (!Array.isArray(rows)) return undefined;
  const value = (rows as unknown as Record<symbol, unknown>)[INCOMING_STALE_SINCE];
  return typeof value === "number" ? value : undefined;
}

export function clearAuctioneer2IncomingCacheForTests() {
  contractCaches.clear();
  contractPromises.clear();
  incomingCacheGenerations.clear();
  taskCaches.clear();
  taskPromises.clear();
  scheduleAChoiceCaches.clear();
  scheduleAChoicePromises.clear();
  proposalListCaches.clear();
  proposalListPromises.clear();
  reassignedAwayCheckedAt.clear();
  reassignedAwayReads.clear();
  proposalHoldersStillOn.clear();
  movedProposalSettles.clear();
  incomingListReads.clear();
  lastGoodIncomingSources.clear();
  reassignedAwayUnavailableUntil = 0;
  clearOnlineLotChecksForTests();
  clearPushedBackLotAnswersForTests();
  clearScheduleADescriptionCacheForTests();
  clearSalvageAppraisalCacheForTests();
}

/*
   ── SCHEDULE A CHOICES (owner 2026-10-28) ─────────────────────────────────

   A work item whose lots must name a Schedule A item keeps the contract's
   choosable items on itself, read from Auctioneer when it is created and
   again whenever its setup is opened — the office may tick "Several lots"
   after the appraiser started. The list is per contract, so several users on
   one contract share a short cache and one in-flight read, exactly like the
   Incoming reads above.

   Reading is best effort. When Auctioneer cannot answer (an older deployment
   without the route, a timeout) the saved list stays as it was: Send and the
   delivery still check every lot, and Auctioneer itself refuses an orphan.
   A failed read is remembered for the same short window, so an outage does
   not make every setup open wait for its own timeout.
*/
const SCHEDULE_A_CHOICES_CACHE_MS = 15_000;
type ContractScheduleA = { hasScheduleA: boolean; choices: IAuctioneerScheduleAChoice[] };
const scheduleAChoiceCaches = new Map<string, { schedule: ContractScheduleA | undefined; expiresAt: number }>();
const scheduleAChoicePromises = new Map<string, Promise<ContractScheduleA | undefined>>();

async function readContractScheduleA(contractId: string): Promise<ContractScheduleA | undefined> {
  const now = Date.now();
  for (const [key, value] of scheduleAChoiceCaches) {
    if (value.expiresAt <= now && !scheduleAChoicePromises.has(key)) scheduleAChoiceCaches.delete(key);
  }
  const cached = scheduleAChoiceCaches.get(contractId);
  if (cached && cached.expiresAt > now) return cached.schedule;
  const inFlight = scheduleAChoicePromises.get(contractId);
  if (inFlight) return inFlight;
  // The same unfiltered read, made moments ago to check for a Proposal list
  // (see PROPOSAL LISTS), answers this too without asking Auctioneer again.
  const shared = proposalListCaches.get(`${contractId}\u0000`);
  if (shared?.value && shared.expiresAt > now) {
    const schedule = { hasScheduleA: shared.value.hasScheduleA, choices: scheduleAChoicesFromItems(shared.value.items) };
    scheduleAChoiceCaches.set(contractId, { schedule, expiresAt: shared.expiresAt });
    return schedule;
  }
  const promise = getContractScheduleAItems(contractId)
    .then(({ hasScheduleA, items }) => {
      const schedule = { hasScheduleA, choices: scheduleAChoicesFromItems(items) };
      scheduleAChoiceCaches.set(contractId, { schedule, expiresAt: Date.now() + SCHEDULE_A_CHOICES_CACHE_MS });
      return schedule;
    })
    .catch((error) => {
      scheduleAChoiceCaches.set(contractId, { schedule: undefined, expiresAt: Date.now() + SCHEDULE_A_CHOICES_CACHE_MS });
      console.warn("[Auctioneer2] Schedule A items could not be read; keeping the saved choices", {
        contractId,
        code: error instanceof Auctioneer2ClientError ? error.code : "unexpected",
        upstreamStatus: error instanceof Auctioneer2ClientError ? error.upstreamStatus : undefined,
      });
      return undefined;
    })
    .finally(() => {
      if (scheduleAChoicePromises.get(contractId) === promise) scheduleAChoicePromises.delete(contractId);
    });
  scheduleAChoicePromises.set(contractId, promise);
  return promise;
}

/** The fields a new successor/Re-Open work item is created with. */
async function initialScheduleAChoices(contract: { id: string; hasScheduleA?: boolean }) {
  if (!requiresScheduleAItem({ kind: "unknown", contract })) return {};
  const schedule = await readContractScheduleA(contract.id);
  if (!schedule) return {};
  // Auctioneer answers about the contract itself, so its "no" ends the matter.
  return schedule.hasScheduleA
    ? { scheduleAChoices: schedule.choices }
    : { scheduleAConfirmed: false, scheduleAChoices: [] };
}

/** Recover the missing Schedule A flag on an existing task-based continuation.
 * Keep the verified result separate from the immutable contract snapshot. */
async function recoverContinuationScheduleA(work: Pick<IAuctioneerWorkItem,
  "_id" | "kind" | "contract" | "claimedBy" | "continuationOfWorkItemId" | "scheduleAChoices" |
  "proposalList" | "status" | "delivery" | "scheduleAConfirmed">): Promise<void> {
  if (work.kind !== "unknown" || !work.continuationOfWorkItemId || work.proposalList ||
      work.contract.hasScheduleA !== undefined || work.scheduleAConfirmed === true ||
      work.status === "sent" || work.delivery.status === "sent") return;
  const parent = await AuctioneerWorkItem.exists({
    _id: work.continuationOfWorkItemId, claimedBy: work.claimedBy, "contract.id": work.contract.id,
    "snapshot.lots.scheduleALineId": { $type: "string", $ne: "" },
  });
  if (!parent) return;
  const schedule = await getContractScheduleAItems(work.contract.id);
  if (!schedule.hasScheduleA) return;
  const choices = scheduleAChoicesFromItems(schedule.items);
  await AuctioneerWorkItem.updateOne({
    _id: work._id, status: { $ne: "sent" }, "delivery.status": { $ne: "sent" },
    scheduleAConfirmed: { $ne: true },
  }, { $set: { scheduleAConfirmed: true, scheduleAChoices: choices } });
  work.scheduleAConfirmed = true;
  work.scheduleAChoices = choices;
}

/**
 * Brings a saved work item's choices up to date and returns the current list.
 * Only an actual change is written, so opening a setup repeatedly costs one
 * cached read and no write. Sent work never changes again and is left alone.
 *
 * A contract Auctioneer says has no Schedule A needs no item (owner
 * 2026-12-23, contract 826131): next forms saved before then asked for one on
 * an "Unknown Number of Lots" contract and could never be sent. It keeps being
 * asked, because the office can still give the contract a Schedule A.
 */
async function refreshScheduleAChoices(workItem: {
  _id: Types.ObjectId;
  kind: IAuctioneerWorkItem["kind"];
  status?: string;
  delivery?: { status?: string };
  contract: { id: string; hasScheduleA?: boolean };
  scheduleAChoices?: IAuctioneerScheduleAChoice[];
  scheduleAConfirmed?: boolean;
}): Promise<IAuctioneerScheduleAChoice[]> {
  const saved = Array.isArray(workItem.scheduleAChoices) ? workItem.scheduleAChoices : [];
  const foundWithout = workItem.scheduleAConfirmed === false;
  if ((!requiresScheduleAItem(workItem) && !foundWithout) ||
      workItem.status === "sent" || workItem.delivery?.status === "sent") {
    return saved;
  }
  const current = await readContractScheduleA(workItem.contract.id);
  if (!current) return saved;
  const changed = {
    ...(sameScheduleAChoices(saved, current.choices) ? {} : { scheduleAChoices: current.choices }),
    ...(current.hasScheduleA === foundWithout ? { scheduleAConfirmed: current.hasScheduleA } : {}),
  };
  if (Object.keys(changed).length) {
    await AuctioneerWorkItem.updateOne({ _id: workItem._id }, { $set: changed });
    Object.assign(workItem, changed);
  }
  return current.choices;
}

export function clearAuctioneer2IncomingCacheForUser(userId: string) {
  const userKey = contractCacheKey(userId);
  incomingCacheGenerations.set(userKey, (incomingCacheGenerations.get(userKey) || 0) + 1);
  contractPromises.delete(userKey);
  contractCaches.delete(contractCacheKey(userId));
  lastGoodIncomingSources.delete(userKey);
  const prefix = `${userId.trim().toLowerCase()}\u0000`;
  for (const key of taskCaches.keys()) {
    if (key.startsWith(prefix)) taskCaches.delete(key);
  }
  for (const key of taskPromises.keys()) if (key.startsWith(prefix)) taskPromises.delete(key);
  for (const key of incomingListReads.keys()) if (key.startsWith(prefix)) incomingListReads.delete(key);
  // The user's own Proposal lists: a not-found return or a delivery changes them.
  const listSuffix = `\u0000${userId.trim().toLowerCase()}`;
  for (const key of proposalListCaches.keys()) if (key.endsWith(listSuffix)) proposalListCaches.delete(key);
  clearSalvageAppraisalCacheForUser(userId);
}
const clearAuctioneer2IncomingCache = clearAuctioneer2IncomingCacheForUser;

function publicClaimedBy(value: unknown): { id: string; name: string } | undefined {
  if (!isRecord(value)) return undefined;
  const rawId = value._id ?? value.id;
  const id =
    typeof rawId === "string" ||
    typeof rawId === "number" ||
    typeof rawId === "bigint"
      ? String(rawId).trim()
      : rawId
        ? String(rawId)
        : "";
  if (!id) return undefined;
  return {
    id,
    name: textValue(value, ["username", "email"]) || "Another user",
  };
}

function isSentWorkItem(workItem: any): boolean {
  return workItem?.status === "sent" || workItem?.delivery?.status === "sent";
}

function publicIncomingStatus(workItem: any): "available" | "claimed" | "report_created" | "sent" {
  if (!workItem) return "available";
  if (isSentWorkItem(workItem)) return "sent";
  if (workItem.status === "report_created" || workItem.linkedReportId) return "report_created";
  return "claimed";
}

type IncomingCycle = {
  cycleKey: string;
  contract: NormalizedContract;
  tasks: NormalizedTask[];
  kind: "scheduleA" | "unknown";
  source: "proposalContract" | "task";
  assignedUserId?: string;
  assignedUserName?: string;
  assignedUserEmail?: string;
  accessRevision?: string | number;
  /** A lot sent before and pushed back by the office: cycleKey is its next round's. */
  pushedBack?: boolean;
};

/**
 * The contract block a task carries, normalised — when it names the task's
 * own contract and nothing else.
 *
 * Auctioneer 2.0 sends one since 2026-09-30 so a lot-level assignment can
 * show its customer, salesperson, event, location and description: such a
 * contract is not in the contract listing, and these rows read "Not
 * supplied" throughout. A block naming another contract is ignored, as a
 * foreign embedded contract's names are. A block whose event data
 * contradicts itself is ignored rather than fatal: the task's own identity
 * already carries the event.
 */
function embeddedTaskContract(source: unknown, contractId: string): NormalizedContract | undefined {
  if (!isRecord(source)) return undefined;
  const block = nestedRecord(source, ["contract", "lot.contract"]);
  if (!block) return undefined;
  const candidates = readAuctioneerContractIdentityCandidates(block, { standaloneContract: true });
  if (candidates.length === 0 || candidates.some((id) => id !== contractId)) return undefined;
  try {
    return normalizeAuctioneer2Contract(block) ?? undefined;
  } catch (error) {
    if (error instanceof Auctioneer2ServiceError || error instanceof AuctioneerEventIdentityError) return undefined;
    throw error;
  }
}

const CONTRACT_DISPLAY_FIELDS = [
  "customerName", "consignorName", "salespersonName", "description", "eventTitle", "eventDate", "location",
] as const;

/** Fill what the primary source left blank from the block, never overriding it. */
function withContractDetails(contract: NormalizedContract, details?: NormalizedContract): NormalizedContract {
  if (!details) return contract;
  // A display fallback must not attach another event's title/date to the
  // primary contract. Claim reconciliation enforces this identity too.
  reconcileEventIdentity([{ eventId: contract.eventId }, { eventId: details.eventId }]);
  const filled: NormalizedContract = { ...contract };
  for (const field of CONTRACT_DISPLAY_FIELDS) {
    if (!filled[field] && details[field]) filled[field] = details[field];
  }
  return filled;
}

function buildTaskFirstCycles(source: IncomingSource): IncomingCycle[] {
  const tasks = source.tasks.map(normalizeTask);
  const contractsById = new Map<string, NormalizedContract>();
  const contractsByNumber = new Map<string, NormalizedContract>();
  source.contracts.forEach((raw) => {
    const contract = normalizeAuctioneer2Contract(raw);
    if (!contract) return;
    contractsById.set(contract.id, contract);
    if (!contractsByNumber.has(contract.contractNo)) {
      contractsByNumber.set(contract.contractNo, contract);
    }
  });

  const cycles = new Map<string, IncomingCycle>();
  tasks.forEach((task) => {
    const enriched =
      (task.contractId ? contractsById.get(task.contractId) : undefined) ||
      (task.contractNo ? contractsByNumber.get(task.contractNo) : undefined);
    const fallbackId = task.contractId || task.contractNo;
    if (!enriched && !fallbackId) {
      throw new Auctioneer2ServiceError(
        "Auctioneer 2.0 returned an incoming task without a contract reference.",
        502,
        "auctioneer2_invalid_response"
      );
    }
    const taskNames = contractContactNames(task.raw, enriched?.id || fallbackId!);
    const embedded = embeddedTaskContract(task.raw, enriched?.id || fallbackId!);
    const contract = withContractDetails(
      enriched
        ? { ...taskNames, ...enriched }
        : ({
          id: fallbackId!,
          contractNo: task.contractNo || fallbackId!,
          eventId: task.eventId,
          ...taskNames,
          raw: {},
        } satisfies NormalizedContract),
      embedded,
    );
    const cycleKey = taskCycleKeyFor(contract.id, task);
    if (cycles.has(cycleKey)) return;
    const scheduleA =
      contract.hasScheduleA === true || Boolean(task.lotId);
    cycles.set(cycleKey, {
      cycleKey,
      contract,
      tasks: [task],
      kind: (scheduleA ? "scheduleA" : "unknown") as "scheduleA" | "unknown",
      source: "task",
      ...incomingAssignment([task]),
    });
  });
  return [...cycles.values()];
}

function taskBelongsToContract(
  task: NormalizedTask,
  contract: NormalizedContract
): boolean {
  return (
    task.contractId === contract.id ||
    (!task.contractId &&
      Boolean(task.contractNo) &&
      task.contractNo === contract.contractNo)
  );
}

async function buildIncomingCycles(source: IncomingSource, userId: string): Promise<IncomingCycle[]> {
  const proposalContracts = new Map<string, NormalizedContract>();
  const legacyContracts: Auctioneer2Record[] = [];
  for (const raw of source.contracts) {
    const contract = normalizeAuctioneer2Contract(raw);
    if (!contract) continue;
    if (isIncomingProposalContract(contract)) {
      proposalContracts.set(contract.id, contract);
    } else {
      legacyContracts.push(raw);
    }
  }

  const normalizedTasks = source.tasks.map(normalizeTask);
  // A Proposal this user works from its list is built per user, not here. A
  // whole-contract Proposal is this user's own claim too (owner 2026-12-11):
  // everyone it was pushed to may claim it.
  const wholeProposals = [...proposalContracts.values()]
    .filter((contract) => !source.proposalLists?.has(contract.id));
  const ownKeys = await ownSharedProposalCycleKeys(wholeProposals.map((contract) => contract.id), userId);
  const proposalCycles = wholeProposals.map((contract) => {
    const contractTasks = normalizedTasks.filter((task) =>
      taskBelongsToContract(task, contract)
    );
    return {
      cycleKey: ownKeys.get(contract.id)!,
      contract,
      tasks: contractTasks,
      kind: (contract.hasScheduleA === true ? "scheduleA" : "unknown") as
        | "scheduleA"
        | "unknown",
      source: "proposalContract" as const,
      assignedUserId: contract.assignedUserId,
      assignedUserName: contract.assignedUserName,
      assignedUserEmail: contract.assignedUserEmail,
    };
  });

  const legacyTasks = source.tasks.filter((raw) => {
    const task = normalizeTask(raw);
    return ![...proposalContracts.values()].some((contract) =>
      taskBelongsToContract(task, contract)
    );
  });
  return [
    ...proposalCycles,
    ...buildTaskFirstCycles({ contracts: legacyContracts, tasks: legacyTasks }),
  ];
}

/**
 * Lots reassigned in Auctioneer 2.0: hand the claim, draft and photos to whoever
 * has them now, BEFORE this read builds the list (owner, 2026-12-03;
 * auctioneerReassignmentService.ts). Two sides, either of which may be first:
 *   - the new holder's tasks name who each lot came from (`reassignedFrom`);
 *     whoever still claims it hands it to them. This is the side that matters
 *     when the first person is off sick and their phone is off.
 *   - the first holder's own lots taken away (GET /tasks/reassigned), so they
 *     are told even before the new holder looks.
 * Never fails the read: an Auctioneer 2.0 without the endpoint, or a hand-over
 * error, is logged and the list is built as before.
 */
const REASSIGNED_AWAY_POLL_MS = 2 * 60 * 1000;
const REASSIGNED_AWAY_UNAVAILABLE_MS = 5 * 60 * 1000;
const reassignedAwayCheckedAt = new Map<string, number>();
let reassignedAwayUnavailableUntil = 0;

function reassignmentDate(value: unknown): Date | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const at = new Date(value);
  return Number.isFinite(at.getTime()) ? at : undefined;
}

/** The new holder's side: their tasks that name who each lot came from. */
function newHolderHandOverCandidates(tasks: Auctioneer2Record[], userId: string): AuctioneerHandOverCandidate[] {
  const candidates: AuctioneerHandOverCandidate[] = [];
  for (const raw of tasks) {
    const from = nestedRecord(raw, ["reassignedFrom"]);
    const priorHolder = from && textValue(from, ["userId"]);
    const at = from && reassignmentDate(firstValue(from, ["at"]));
    if (!priorHolder || !Types.ObjectId.isValid(priorHolder) || userIdsMatch(priorHolder, userId) || !at) continue;
    const task = normalizeTask(raw);
    if (!task.lotId || !task.contractId || !userIdsMatch(String(task.assignedUserId || ""), userId)) continue;
    candidates.push({
      cycleKey: taskCycleKeyFor(task.contractId, { lotId: task.lotId, raw }),
      contractId: task.contractId,
      contractNo: task.contractNo,
      lotId: task.lotId,
      lotNumber: textValue(raw, ["lot.lotNumber", "lotNumber"]),
      toUserId: userId,
      reassignedAt: at,
      trigger: "new_holder",
    });
  }
  return candidates;
}

/**
 * Could handing these lots over change anything? Yes while a claim on one of
 * them has not recorded this reassignment yet, or a hand-over to this user was
 * left half-done; otherwise handOverReassignedAuctioneerLots would do nothing.
 * A lot keeps its reassignedFrom note in Auctioneer 2.0 after the hand-over, and
 * every load used to read the tasks again because of it (2026-12-07: Incoming
 * took 8–15 s). Errs toward true: a contract mismatch still counts as pending.
 */
async function handOverMayBePending(candidates: AuctioneerHandOverCandidate[], userId: string): Promise<boolean> {
  if (!candidates.length) return false;
  const workItems: any[] = await AuctioneerWorkItem.find({ cycleKey: { $in: [...new Set(candidates.map((candidate) => candidate.cycleKey))] } })
    .select("_id cycleKey claimedBy auctioneerReassignedAt")
    .lean();
  const byCycle = new Map(workItems.map((workItem) => [String(workItem.cycleKey), workItem]));
  const heldByUser: Types.ObjectId[] = [];
  for (const candidate of candidates) {
    const workItem = byCycle.get(candidate.cycleKey);
    if (!workItem) continue;
    const eventTime = candidate.reassignedAt?.getTime();
    const recorded = workItem.auctioneerReassignedAt ? new Date(workItem.auctioneerReassignedAt).getTime() : undefined;
    if (eventTime !== undefined && Number.isFinite(eventTime) && (recorded === undefined || eventTime > recorded)) return true;
    if (userIdsMatch(String(workItem.claimedBy), userId)) heldByUser.push(workItem._id);
  }
  return heldByUser.length > 0 &&
    Boolean(await AuctioneerReassignment.exists({ workItem: { $in: heldByUser }, toUser: userId, status: "moving" }));
}

/**
 * The first holder's side: their own lots taken away (GET /tasks/reassigned),
 * asked at most every two minutes and only for a user with a draft claim.
 * Started beside the Incoming reads rather than after them, shared by
 * simultaneous reads, and never rejects: a failure is logged and the list is
 * built as before.
 */
const reassignedAwayReads = new Map<string, Promise<AuctioneerHandOverCandidate[]>>();

function readReassignedAway(userId: string, force: boolean): Promise<AuctioneerHandOverCandidate[]> {
  const userKey = userId.trim().toLowerCase();
  // A forced refresh always asks; an ordinary read may have found it not due.
  const inFlight = reassignedAwayReads.get(userKey);
  if (inFlight && !force) return inFlight;
  const read = (async (): Promise<AuctioneerHandOverCandidate[]> => {
    // Only a user holding a claim that is still a draft has anything to hand
    // over, so nobody else's poll costs Auctioneer 2.0 a request.
    const now = Date.now();
    for (const [key, checkedAt] of reassignedAwayCheckedAt) {
      if (now - checkedAt >= REASSIGNED_AWAY_POLL_MS) reassignedAwayCheckedAt.delete(key);
    }
    const lastAway = reassignedAwayCheckedAt.get(userKey) ?? 0;
    const due = now >= reassignedAwayUnavailableUntil && (force || now - lastAway >= REASSIGNED_AWAY_POLL_MS);
    if (!due || !await AuctioneerWorkItem.exists({ claimedBy: userId, status: "claimed", linkedReportId: { $exists: false } })) return [];
    reassignedAwayCheckedAt.set(userKey, Date.now());
    const candidates: AuctioneerHandOverCandidate[] = [];
    try {
      for (const lot of await listReassignedAwayTasks(userId)) {
        const lotId = textValue(lot, ["lotId"]);
        const contractId = textValue(lot, ["contractId"]);
        const holder = textValue(lot, ["currentHolderId"]);
        const eventHolder = textValue(lot, ["toUserId"]);
        const at = reassignmentDate(firstValue(lot, ["reassignedAt"]));
        // The event timestamp belongs to the named recipient. A later holder
        // must be confirmed through their own Incoming task.
        if (!lotId || !contractId || !holder || !eventHolder || !at ||
          !userIdsMatch(holder, eventHolder) || userIdsMatch(holder, userId)) continue;
        candidates.push({
          cycleKey: taskCycleKeyFor(contractId, { lotId, raw: lot }),
          contractId,
          lotId,
          lotNumber: textValue(lot, ["lotNumber"]),
          toUserId: holder,
          toUserName: textValue(lot, ["toUserName"]),
          fromUserId: userId,
          reassignedAt: at,
          trigger: "first_holder",
        });
      }
    } catch (error) {
      // Older Auctioneer 2.0 (no endpoint yet) or a passing outage: the new
      // holder's side still hands the lot over.
      if (!(error instanceof Auctioneer2ClientError)) throw error;
      if (error.upstreamStatus === 404 || error.upstreamStatus === 405 ||
        (error.code === "auctioneer2_invalid_response" && error.upstreamStatus === 200)) {
        reassignedAwayUnavailableUntil = now + REASSIGNED_AWAY_UNAVAILABLE_MS;
      }
      console.warn("[Auctioneer2] lots reassigned away could not be read", { code: error.code });
    }
    return candidates;
  })()
    .catch((error) => {
      console.error("[Auctioneer2] reassignment hand-over skipped for this read", { userId, error });
      return [];
    })
    .finally(() => {
      if (reassignedAwayReads.get(userKey) === read) reassignedAwayReads.delete(userKey);
    });
  reassignedAwayReads.set(userKey, read);
  return read;
}

async function settleAuctioneerReassignments(
  userId: string,
  source: IncomingSource,
  force: boolean,
  reassignedAway: Promise<AuctioneerHandOverCandidate[]>
) {
  let candidates = await inCurrentRound(newHolderHandOverCandidates(source.tasks, userId));
  // Cached tasks can render Incoming, but cannot authorize a hand-over: read
  // them afresh, but only when a hand-over could still change something.
  if (!force && candidates.length) {
    if (await handOverMayBePending(candidates, userId)) {
      source.tasks = await loadTasksForUser(userId, true);
      candidates = await inCurrentRound(newHolderHandOverCandidates(source.tasks, userId));
    } else {
      candidates = [];
    }
  }
  candidates.push(...await inCurrentRound(await reassignedAway));
  if (!candidates.length) return;
  const { affectedUserIds } = await handOverReassignedAuctioneerLots(candidates);
  for (const affected of affectedUserIds) {
    if (!userIdsMatch(affected, userId)) clearAuctioneer2IncomingCacheForUser(affected);
  }
}

/*
   ── A PROPOSAL MOVED TO SOMEONE ELSE (owner 2026-12-08, contract 826105) ───

   A Proposal pushed to one person was one claim for the whole contract
   (proposalContractCycleKey): whoever opened it first held it, and anyone
   else saw "Capture in progress". Breanna pushed 826105 to Shane, Shane
   opened it, and she then took Shane off and gave it to Tanner: Tanner could
   see it but not open it, because the claim stayed Shane's. Since 2026-12-11
   everyone claims their own (sharedProposalCycleKey), so this hand-over is
   only for a draft whose person was taken off, and only to someone with no
   claim of their own on the Proposal yet. The moved claim keeps its key; the
   first person, put back on later, claims under their next one
   (ownSharedProposalCycleKeys).

   Auctioneer 2.0 does not say who a Proposal came from, so the difference
   between the office ADDING someone (shared: whoever has it open keeps it)
   and REPLACING them (moved: the work follows) is read from Auctioneer 2.0's
   own lists, afresh, when the new person loads Incoming. The claim moves only
   when both hold:
     - Auctioneer 2.0 gives this user the Proposal as its Asset Insight user
       (the whole contract, not items of a Schedule A list), and
     - it no longer lists the Proposal at all for the person whose claim
       holds it.
   It then moves exactly as a reassigned lot's does
   (auctioneerReassignmentService.ts, subject "contract"): the same work
   item, the draft and its saved photos, a notice to each person, and the
   first person's phone refused with "This contract was reassigned to …". A
   claim past the draft stage stays with its person
   (auctioneerClaimHandOverRefusal), as does any claim on a Proposal list.

   Cost: nothing is asked of Auctioneer 2.0 unless a Proposal given to this
   user is held by someone else. A person found still on it (shared) is not
   asked about again for two minutes. The list waits at most five seconds for
   a hand-over; a slower one finishes on its own and the notices tell both.
   A read that fails moves nothing.
*/
const PROPOSAL_HOLDER_RECHECK_MS = 2 * 60_000;
const PROPOSAL_HAND_OVER_WAIT_MS = 5_000;
/** `${contractId}\0${holderId}` → when Auctioneer 2.0 last still listed the Proposal for them. */
const proposalHoldersStillOn = new Map<string, number>();
const movedProposalSettles = new Map<string, Promise<void>>();

/** Does Auctioneer 2.0 still list this Proposal for this person? Asked afresh; a failed read counts as yes. */
async function proposalStillListedFor(contractId: string, holderId: string): Promise<boolean> {
  const key = `${contractId}\u0000${holderId.trim().toLowerCase()}`;
  const now = Date.now();
  for (const [cachedKey, at] of proposalHoldersStillOn) {
    if (now - at >= PROPOSAL_HOLDER_RECHECK_MS) proposalHoldersStillOn.delete(cachedKey);
  }
  if (proposalHoldersStillOn.has(key)) return true;
  let listed: boolean;
  try {
    listed = (await listIncomingContracts(holderId, true))
      .some((raw) => textValue(raw, CONTRACT_ID_KEYS) === contractId);
  } catch (error) {
    console.warn("[Auctioneer2] could not check whether a Proposal is still with the person holding it; nothing moved", {
      contractId,
      code: error instanceof Auctioneer2ClientError ? error.code : "unexpected",
    });
    return true;
  }
  if (listed) proposalHoldersStillOn.set(key, Date.now());
  return listed;
}

/** The Proposals Auctioneer 2.0, asked afresh, gives this user as the whole contract. */
async function proposalsGivenTo(userId: string, contractIds: ReadonlySet<string>): Promise<Set<string>> {
  const given = new Set<string>();
  for (const raw of await listIncomingContracts(userId, true)) {
    const id = textValue(raw, CONTRACT_ID_KEYS) || "";
    if (!id || !contractIds.has(id)) continue;
    let contract: NormalizedContract | null;
    try {
      contract = normalizeAuctioneer2Contract(raw);
    } catch {
      continue;
    }
    if (contract && isIncomingProposalContract(contract) &&
        userIdsMatch(String(contract.assignedUserId || ""), userId)) given.add(id);
  }
  return given;
}

async function settleMovedProposals(userId: string, source: IncomingSource): Promise<void> {
  const givenByContract = new Map<string, NormalizedContract>();
  for (const raw of source.contracts) {
    const contract = normalizeAuctioneer2Contract(raw);
    if (!contract || !isIncomingProposalContract(contract) || source.proposalLists?.has(contract.id) ||
        !userIdsMatch(String(contract.assignedUserId || ""), userId)) continue;
    givenByContract.set(contract.id, contract);
  }
  if (!givenByContract.size) return;
  const contractIds = [...givenByContract.keys()];
  const user = new Types.ObjectId(userId);
  // A whole-contract Proposal claim: the older contract-wide key, or a
  // person's own (owner 2026-12-11).
  const proposalClaim = {
    proposalList: { $exists: false },
    kind: { $ne: SALVAGE_APPRAISAL_KIND },
    $or: [
      { cycleKey: { $in: contractIds.map(proposalContractCycleKey) } },
      { sharedProposal: true },
    ],
  };
  const [heldByOthers, unfinished, ownOpen] = await Promise.all([
    AuctioneerWorkItem.find({
      ...proposalClaim,
      "contract.id": { $in: contractIds },
      claimedBy: { $ne: user },
      status: "claimed",
      linkedReportId: { $exists: false },
    }).select("_id cycleKey claimedBy contract.id").lean(),
    AuctioneerReassignment.find({ contractId: { $in: contractIds }, toUser: user, status: "moving", subject: "contract" })
      .select("cycleKey contractId reassignedAt").lean(),
    AuctioneerWorkItem.find({
      ...proposalClaim,
      "contract.id": { $in: contractIds },
      claimedBy: user,
      status: { $in: ["claimed", "report_created"] },
    }).select("contract.id").lean(),
  ]);
  const candidate = (contract: NormalizedContract, cycleKey: string, extra: Partial<AuctioneerHandOverCandidate>): AuctioneerHandOverCandidate => ({
    cycleKey,
    contractId: contract.id,
    contractNo: contract.contractNo,
    subject: "contract",
    lotId: "",
    toUserId: userId,
    ...(contract.assignedUserName ? { toUserName: contract.assignedUserName } : {}),
    trigger: "new_holder",
    ...extra,
  });
  const candidates: AuctioneerHandOverCandidate[] = [];
  // A hand-over to this user that was cut off half way: finish it. The same
  // moment as before, so it only completes; nothing moves again.
  const receiving = new Set<string>();
  for (const record of unfinished) {
    const contract = givenByContract.get(String(record.contractId));
    if (!contract) continue;
    receiving.add(contract.id);
    candidates.push(candidate(contract, String(record.cycleKey), { reassignedAt: record.reassignedAt }));
  }
  // Someone who already has their own claim on the Proposal keeps it: another
  // person's draft never moves onto it (owner 2026-12-11, everyone claims).
  const hasOwn = new Set(ownOpen.map((workItem: any) => String(workItem.contract?.id || "")));
  const eligible = heldByOthers.filter((workItem: any) =>
    !hasOwn.has(String(workItem.contract?.id || "")) && !receiving.has(String(workItem.contract?.id || "")));
  if (eligible.length) {
    const verdicts = await Promise.all(eligible.map(async (workItem: any) => {
      const contract = givenByContract.get(String(workItem.contract.id))!;
      const holderId = String(workItem.claimedBy);
      return { contract, cycleKey: String(workItem.cycleKey), holderId, stillOn: await proposalStillListedFor(contract.id, holderId) };
    }));
    // One claim per person and contract: at most one draft moves to them.
    const moved = verdicts
      .filter((verdict) => !verdict.stillOn)
      .filter((verdict, index, all) => all.findIndex((other) => other.contract.id === verdict.contract.id) === index);
    if (moved.length) {
      // The list may be up to 15 seconds old; only a fresh read authorizes a move.
      const confirmed = await proposalsGivenTo(userId, new Set(moved.map((verdict) => verdict.contract.id)));
      for (const { contract, cycleKey, holderId } of moved) {
        if (confirmed.has(contract.id)) {
          candidates.push(candidate(contract, cycleKey, { fromUserId: holderId, reassignedAt: new Date() }));
        }
      }
    }
  }
  if (!candidates.length) return;
  const { affectedUserIds } = await handOverReassignedAuctioneerLots(candidates);
  for (const affected of affectedUserIds) {
    if (!userIdsMatch(affected, userId)) clearAuctioneer2IncomingCacheForUser(affected);
  }
}

/** Run settleMovedProposals for this read, sharing one already under way; wait for it at most a few seconds. Never rejects. */
async function settleMovedProposalsWithin(userId: string, source: IncomingSource): Promise<void> {
  const key = contractCacheKey(userId);
  let settle = movedProposalSettles.get(key);
  if (!settle) {
    const started: Promise<void> = settleMovedProposals(userId, source)
      .catch((error) => {
        console.error("[Auctioneer2] Proposal hand-over skipped for this read", { userId, error });
      })
      .finally(() => {
        if (movedProposalSettles.get(key) === started) movedProposalSettles.delete(key);
      });
    movedProposalSettles.set(key, started);
    settle = started;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    settle,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, PROPOSAL_HAND_OVER_WAIT_MS);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

type IncomingListOptions = { describeScheduleA?: boolean; includeSalvage?: boolean };
type IncomingListRows = Awaited<ReturnType<typeof buildAuctioneerIncoming>>;

/*
   The website asks for the Incoming list and its count at the same moment, and
   each used to build the whole list (2026-12-07: Incoming took 8–15 s). An
   ordinary (not forced) read now shares a list already being built for the same
   user and options, and the count shares the list with descriptions. Rows are
   only read by callers, never changed. A change to the user's work
   (clearAuctioneer2IncomingCacheForUser) drops the shared read.
*/
const incomingListReads = new Map<string, Promise<IncomingListRows>>();

function incomingListKey(userId: string, options: IncomingListOptions): string {
  return [contractCacheKey(userId), options.includeSalvage === true ? "salvage" : "", options.describeScheduleA === false ? "bare" : "described"].join("\u0000");
}

export function listAuctioneerIncoming(
  force: boolean,
  userId: string,
  options: IncomingListOptions = {}
): Promise<IncomingListRows> {
  if (force) return buildAuctioneerIncoming(true, userId, options);
  const key = incomingListKey(userId, options);
  const inFlight = incomingListReads.get(key);
  if (inFlight) return inFlight;
  const read = buildAuctioneerIncoming(false, userId, options).finally(() => {
    if (incomingListReads.get(key) === read) incomingListReads.delete(key);
  });
  incomingListReads.set(key, read);
  return read;
}

/**
 * The assigned lots among these rows whose report was already sent, each with
 * the key of its next round and whether that round is open already. One that
 * other unfinished work was claimed for is left out: that work will send it.
 */
function sentLotRows(rows: readonly IncomingCycle[], workItems: readonly any[]): Array<SentLot & { row: IncomingCycle; open: boolean }> {
  const sentAt = new Map<string, number>();
  const unfinished = new Set<string>();
  const unfinishedLots = new Set<string>();
  for (const workItem of workItems) {
    if (isSentWorkItem(workItem)) {
      const at = new Date(workItem.delivery?.completedAt ?? 0).getTime() || 0;
      for (const key of [String(workItem.cycleKey), ...snapshotTaskCycleKeys(workItem)]) {
        sentAt.set(key, Math.max(at, sentAt.get(key) ?? 0));
      }
    } else {
      unfinished.add(String(workItem.cycleKey));
      snapshotTaskCycleKeys({ contract: workItem.contract, snapshot: { tasks: workItem.snapshot?.tasks } })
        .forEach((key) => unfinishedLots.add(key));
    }
  }
  const sentCycleKeys = new Set(sentAt.keys());
  return rows.flatMap((row) => {
    const [task] = row.tasks;
    if (row.source !== "task" || !task?.lotId || !sentCycleKeys.has(row.cycleKey)) return [];
    const cycleKey = nextRoundCycleKey(row.contract.id, task.lotId, sentCycleKeys);
    const open = unfinished.has(cycleKey);
    if (!open && unfinishedLots.has(row.cycleKey)) return [];
    const assignedAt = Date.parse(textValue(task.raw, ["assetInsightAssignedAt"]) || "");
    return [{ row, cycleKey, lotId: task.lotId, open, assignedSinceSent: assignedAt > sentAt.get(row.cycleKey)! }];
  });
}

/** The lots Auctioneer lists as this user's, for a report whose own lot was deleted. */
function assignedLots(tasks: readonly Auctioneer2Record[], userId: string): AssignedLot[] {
  return tasks.flatMap((raw) => {
    const task = normalizeTask(raw);
    if (!task.lotId || !task.contractId || (task.assignedUserId && !userIdsMatch(String(task.assignedUserId), userId))) return [];
    return [{
      cycleKey: taskCycleKeyFor(task.contractId, task),
      contractId: task.contractId,
      lot: normalizeAuctioneer2Lot({ ...raw, ...(task.embeddedLot || {}) },
        { sourceKey: "", lotId: task.lotId, submissionId: task.submissionId }),
      task: raw,
    }];
  });
}

/** What Incoming says about a report whose lot was deleted, or deleted and pushed again. */
function removedLotRowFields(workItem: any) {
  if (onlyRemovedLotsLeft(workItem)) return { lotRemoved: { message: String(workItem.delivery.lastError || "") } };
  return waitsToBeSentAgain(workItem) ? { lotPushedAgain: true as const } : {};
}

async function buildAuctioneerIncoming(
  force: boolean,
  userId: string,
  options: IncomingListOptions = {}
) {
  if (!userId || !Types.ObjectId.isValid(userId)) {
    throw new Auctioneer2ServiceError(
      "The authenticated user is invalid.",
      401,
      "invalid_user"
    );
  }
  // Read beside the ordinary contracts; it never rejects, so a Salvage
  // Appraisal problem can never change or fail the rest of the list.
  const salvageRowsRead = options.includeSalvage === true ? salvageAppraisalIncomingRows(userId, force) : Promise.resolve([]);
  // Asked beside the contracts and tasks, not after them; it never rejects.
  const reassignedAwayRead = readReassignedAway(userId, force);
  const { source, staleSince } = await loadIncomingSourceForList(userId, force);
  // A hand-over compares Auctioneer's current assignments with saved work, so
  // it never runs on last good reads; nor does any further fresh read.
  if (staleSince === undefined) {
    try {
      await settleAuctioneerReassignments(userId, source, force, reassignedAwayRead);
    } catch (error) {
      console.error("[Auctioneer2] reassignment hand-over skipped for this read", { userId, error });
    }
    // A Proposal the office moved to this user from someone else (owner 2026-12-08).
    await settleMovedProposalsWithin(userId, source);
    // A failed send whose lot the office has since put online (owner 2026-12-22, 826110).
    await finishFailedSendsAlreadyOnline(
      userId, new Set(source.tasks.map((raw) => String(normalizeTask(raw).lotId || "")).filter(Boolean)), force);
    // A report whose lot was deleted and pushed again as a new one (owner 2026-12-26).
    await moveReportsToLotsPushedAgain(userId, () => assignedLots(source.tasks, userId));
  }
  const contracts = source.contracts.map(normalizeAuctioneer2Contract).filter((c): c is NormalizedContract => Boolean(c));
  const captureStates = await AuctioneerContractClose.find({ user: userId, contractId: { $in: contracts.map(c => c.id) } }).lean();
  const stateByContract = new Map(captureStates.map(state => [state.contractId, state]));
  const rows: IncomingCycle[] = (await buildIncomingCycles(source, userId)).filter(row => !stateByContract.has(row.contract.id));
  for (const contract of contracts) {
    const state = stateByContract.get(contract.id);
    if (state?.status === "open" && state.reopenCycleKey) rows.push({ cycleKey: state.reopenCycleKey,
      contract, tasks: [], kind: "unknown", source: "proposalContract", assignedUserId: userId,
      accessRevision: state.accessRevision });
  }
  const liveContractIds = [
    ...new Set(rows.map((row) => String(row.contract.id))),
  ];
  const workItemClauses: Record<string, unknown>[] = [
    {
      claimedBy: userId,
      activeContractKey: { $type: "string" },
      status: { $in: ["claimed", "report_created"] },
    },
  ];
  if (rows.length) {
    workItemClauses.push({
      cycleKey: { $in: rows.map((row) => row.cycleKey) },
    });
    // Canonical per-lot cycle keys intentionally differ from the historical
    // submission-first and aggregate keys. Inspect blocking snapshots for the
    // same contracts across all users so a reassigned legacy lot cannot be
    // claimed and reported twice.
    workItemClauses.push({
      "contract.id": { $in: liveContractIds },
      $or: [
        { status: { $in: ["claimed", "report_created", "sent"] } },
        { "delivery.status": "sent" },
      ],
    });
  }
  const workItems = await AuctioneerWorkItem.find({
    $or: workItemClauses,
    // Appraisal work is listed by salvageAppraisalIncomingRows.
    kind: { $ne: SALVAGE_APPRAISAL_KIND },
  })
    .populate("claimedBy", "username email")
    .lean();
  const byCycle = new Map(workItems.map((item: any) => [String(item.cycleKey), item]));
  const blockingCoverageByCycle = new Map<string, any>();
  const sentCoverageCycleKeys = new Set<string>();
  const sentContractIds = new Set<string>();
  workItems
    .filter((item: any) =>
      isSentWorkItem(item) ||
      ["claimed", "report_created"].includes(String(item.status))
    )
    .forEach((workItem: any) => {
      const coveredCycleKeys = snapshotTaskCycleKeys(workItem);
      if (isSentWorkItem(workItem)) {
        sentCoverageCycleKeys.add(String(workItem.cycleKey));
        // Only this user's own sending ends the Proposal for them: everyone it
        // was pushed to claims and sends their own (owner 2026-12-11).
        if (workItem.contract?.id &&
            userIdsMatch(String(workItem.claimedBy?._id || workItem.claimedBy || ""), userId)) {
          sentContractIds.add(String(workItem.contract.id));
        }
        coveredCycleKeys.forEach((coveredCycleKey) =>
          sentCoverageCycleKeys.add(coveredCycleKey)
        );
      }
      coveredCycleKeys.forEach((coveredCycleKey) => {
        const current = blockingCoverageByCycle.get(coveredCycleKey);
        if (!current || String(workItem.cycleKey) === coveredCycleKey) {
          blockingCoverageByCycle.set(coveredCycleKey, workItem);
        }
      });
    });
  // A lot the office pushed back after its report was sent is offered again,
  // as new work (auctioneerPushedBackLotService.ts).
  if (rows.some((row) => row.source === "task" && sentCoverageCycleKeys.has(row.cycleKey))) {
    const sentLots = sentLotRows(rows, workItems);
    const pushedBack = await findPushedBackLots(sentLots.filter((lot) => !lot.open), { force, ask: staleSince === undefined });
    for (const { row, cycleKey, open } of sentLots) {
      if (!open && !pushedBack.has(cycleKey)) continue;
      row.cycleKey = cycleKey;
      row.pushedBack = true;
    }
  }
  // A whole-contract Proposal row shows this user's own claim only. It used to
  // show whoever claimed it first, which locked everyone else out ("<name> is
  // working on this contract"); each person now claims their own (owner
  // 2026-12-11, contract 826182).
  const proposalWorkItemByContract = new Map<string, any>();
  for (const workItem of workItems as any[]) {
    const contractId = String(workItem.contract?.id || "");
    if (!contractId || isSentWorkItem(workItem)) continue;
    if (!userIdsMatch(String(workItem.claimedBy?._id || workItem.claimedBy || ""), userId)) continue;
    if (!proposalWorkItemByContract.has(contractId)) proposalWorkItemByContract.set(contractId, workItem);
  }
  const ownedActiveItems = workItems.filter(
    (item: any) =>
      item.activeContractKey &&
      ["claimed", "report_created"].includes(String(item.status)) &&
      String(item.claimedBy?._id || item.claimedBy) === userId
  );
  // Historical contract-batch items can contain more than one task. Preserve
  // the frozen batch once, suppress only its already-snapshotted task cycles,
  // and leave newly assigned cycles under the same contract visible.
  const legacyCoveredCycleKeys = new Set<string>();
  ownedActiveItems.forEach((workItem: any) => {
    snapshotTaskCycleKeys(workItem).forEach((coveredCycleKey) => {
      if (coveredCycleKey !== String(workItem.cycleKey)) {
        legacyCoveredCycleKeys.add(coveredCycleKey);
      }
    });
  });
  const visibleRows = rows.filter(
    (row) =>
      !(row.source === "proposalContract" && row.accessRevision === undefined
        ? sentContractIds.has(row.contract.id)
        : sentCoverageCycleKeys.has(row.cycleKey)) &&
      (byCycle.has(row.cycleKey) ||
        !legacyCoveredCycleKeys.has(row.cycleKey))
  );

  const matchedWorkItemIds = new Set<string>();
  const liveRows = visibleRows.map(
    ({
      cycleKey,
      contract,
      tasks: contractTasks,
      kind,
      source: cycleSource,
      assignedUserId,
      assignedUserName,
      assignedUserEmail,
      pushedBack,
    }) => {
      const workItem: any =
        byCycle.get(cycleKey) ||
        (cycleSource === "proposalContract" && stateByContract.get(contract.id)?.status !== "open"
          ? proposalWorkItemByContract.get(contract.id)
          : blockingCoverageByCycle.get(cycleKey));
      if (workItem?._id) matchedWorkItemIds.add(String(workItem._id));
      const workItemClaimantId = String(
        workItem?.claimedBy?._id || workItem?.claimedBy || ""
      );
      const belongsToCurrentUser =
        !workItem || userIdsMatch(workItemClaimantId, userId);
      const ownedWorkItem = belongsToCurrentUser ? workItem : undefined;
      const claimedBy = belongsToCurrentUser
        ? publicClaimedBy(workItem?.claimedBy)
        : undefined;
      // Owner 2026-12-08: say who has it, so work the office shared (someone
      // added while the first person is still on it) reads as theirs rather
      // than as an unexplained lock. Only the name: their claim, work item and
      // report type stay theirs.
      const heldByName = !belongsToCurrentUser && isRecord(workItem?.claimedBy)
        ? textValue(workItem.claimedBy, ["username"])
        : "";
      const publicContract = ownedWorkItem?.contract || contract;
      const publicKind = ownedWorkItem?.kind || kind;
      // THE ASSIGNED ITEM COMES FIRST (withAssignedItem).
      const assignedItem = options.describeScheduleA !== false && cycleSource === "task"
        ? savedAssignedLotDescription(ownedWorkItem, contractTasks[0]?.lotId) ||
          assignedLotDescription(contractTasks, contract.id)
        : undefined;
      const description = assignedItem === undefined
        ? publicContract.description
        : withAssignedItem(
          assignedItem && pushedBack ? `${assignedItem} · ${PUSHED_BACK_NOTE}` : assignedItem,
          publicContract.description
        );
      const frozenLotCount = ownedWorkItem
        ? ownedWorkItem.snapshot?.lots?.length ||
          ownedWorkItem.snapshot?.tasks?.length ||
          contractTasks.length ||
          contract.lotCount ||
          0
        : contractTasks.length || contract.lotCount || 0;
      const publicAssignedUserId = ownedWorkItem?.assignmentUserId
        ? String(ownedWorkItem.assignmentUserId)
        : assignedUserId || userId;
      return {
        cycleKey:
          cycleSource === "proposalContract" && ownedWorkItem?.cycleKey
            ? String(ownedWorkItem.cycleKey)
            : cycleKey,
        contractId: publicContract.id,
        contractNo: publicContract.contractNo,
        ...(publicContract.customerName
          ? { customerName: publicContract.customerName }
          : {}),
        ...(description ? { description } : {}),
        ...(ownedWorkItem ? savedContractContactNames(ownedWorkItem) : contractContactNames(publicContract, publicContract.id)),
        ...(publicContract.eventTitle ? { eventTitle: publicContract.eventTitle } : {}),
        ...(publicContract.eventDate ? { eventDate: publicContract.eventDate } : {}),
        ...(contract.reopenUntil ? { reopenUntil: contract.reopenUntil } : {}),
        ...(contract.eventTime ? { eventTime: contract.eventTime } : {}),
        ...(contract.eventClosed !== undefined ? { eventClosed: contract.eventClosed } : {}),
        ...(stateByContract.get(contract.id)?.accessRevision !== undefined ? { accessRevision: stateByContract.get(contract.id)!.accessRevision } : {}),
        ...(publicContract.location ? { location: publicContract.location } : {}),
        kind: publicKind,
        lotCount: frozenLotCount,
        pendingLotCount: 0,
        status: belongsToCurrentUser
          ? publicIncomingStatus(workItem)
          : "claimed",
        // The phone app opens claimed / report-created / re-opened work only
        // when this is true. It was never sent, so every user's own work read
        // as someone else's ("This work is not available to open"; contract
        // 825976, 2026-11-27).
        claimedByMe: Boolean(workItem) && belongsToCurrentUser,
        ...(publicAssignedUserId
          ? {
              assignedUser: {
                id: publicAssignedUserId,
                ...(assignedUserName ? { name: assignedUserName } : {}),
                ...(assignedUserEmail ? { email: assignedUserEmail } : {}),
              },
              assignedToCurrentUser: userIdsMatch(publicAssignedUserId, userId),
            }
          : {}),
        ...(claimedBy ? { claimedBy } : {}),
        ...(heldByName ? { heldBy: { name: heldByName } } : {}),
        ...(belongsToCurrentUser && workItem?._id
          ? { workItemId: String(workItem._id) }
          : {}),
        ...(belongsToCurrentUser && workItem?.selectedReportType
          ? { selectedReportType: workItem.selectedReportType as AuctioneerReportType }
          : {}),
        ...(ownedWorkItem ? removedLotRowFields(ownedWorkItem) : {}),
      };
    }
  );
  const liveCycleKeys = new Set(rows.map((row) => row.cycleKey));
  const frozenRows = ownedActiveItems
    .filter(
      (workItem: any) =>
        !liveCycleKeys.has(String(workItem.cycleKey)) &&
        !matchedWorkItemIds.has(String(workItem._id))
    )
    .map((workItem: any) => {
      const claimedBy = publicClaimedBy(workItem.claimedBy);
      const contract = workItem.contract;
      const description = options.describeScheduleA !== false
        ? withAssignedItem(savedAssignedLotDescription(workItem), contract.description)
        : contract.description;
      const assignmentUserId = workItem.assignmentUserId
        ? String(workItem.assignmentUserId)
        : userId;
      return {
        cycleKey: String(workItem.cycleKey),
        contractId: String(contract.id),
        contractNo: String(contract.contractNo),
        ...(contract.customerName ? { customerName: contract.customerName } : {}),
        ...(description ? { description } : {}),
        ...savedContractContactNames(workItem),
        ...(contract.eventTitle ? { eventTitle: contract.eventTitle } : {}),
        ...(contract.eventDate ? { eventDate: contract.eventDate } : {}),
        ...(contract.location ? { location: contract.location } : {}),
        kind: workItem.kind as "scheduleA" | "unknown",
        lotCount:
          workItem.snapshot?.lots?.length ||
          workItem.snapshot?.tasks?.length ||
          // A Proposal list keeps its items beside the snapshot (owner 2026-10-28).
          workItem.proposalList?.items?.length ||
          0,
        pendingLotCount: 0,
        status: publicIncomingStatus(workItem),
        // Only this user's own open work items reach this list.
        claimedByMe: true,
        ...(isProposalListWorkItem(workItem) ? { proposalList: true } : {}),
        assignedUser: {
          id: assignmentUserId,
          ...(claimedBy?.name ? { name: claimedBy.name } : {}),
        },
        assignedToCurrentUser: userIdsMatch(assignmentUserId, userId),
        ...(claimedBy ? { claimedBy } : {}),
        workItemId: String(workItem._id),
        selectedReportType: workItem.selectedReportType as AuctioneerReportType,
        ...removedLotRowFields(workItem),
      };
    });
  // A Proposal shared by several people names its Originator, and what each
  // person may do about it (owner 2026-12-11). Asked of Auctioneer 2.0 only on
  // a fresh read, and then for at most a few seconds.
  {
    const proposalRowContracts = new Set(visibleRows
      .filter((row) => row.source === "proposalContract" && row.accessRevision === undefined)
      .map((row) => String(row.contract.id)));
    const frozenProposalItems = new Set(ownedActiveItems
      .filter((workItem: any) => isProposalContractWorkItem(workItem))
      .map((workItem: any) => String(workItem._id)));
    const sharedRows = [
      ...liveRows.filter((row) => proposalRowContracts.has(String(row.contractId))),
      ...frozenRows.filter((row) => frozenProposalItems.has(String(row.workItemId))),
    ];
    if (sharedRows.length) {
      const details = await describeSharedProposals(userId, sharedRows.map((row) => ({
        contractId: String(row.contractId),
        ...(row.salespersonName ? { salespersonName: String(row.salespersonName) } : {}),
        ...(row.workItemId ? { workItemId: String(row.workItemId) } : {}),
      })), { askAuctioneer: staleSince === undefined });
      for (const row of sharedRows) {
        const shared = details.get(String(row.contractId));
        if (shared) (row as typeof row & { sharedProposal?: typeof shared }).sharedProposal = shared;
      }
    }
  }
  // Completed-contract visibility follows Auctioneer's includeCompleted feed
  // (seven days). Historical local reports never extend this listing window.
  const completedRows = contracts.filter(contract => {
    const state = stateByContract.get(contract.id);
    return (Boolean(state) || userIdsMatch(String(contract.assignedUserId || ""), userId)) &&
      state?.status !== "open" && (Boolean(state) || contract.raw.assetInsightTaskCompleted === true ||
      ["completed", "closed"].includes(String(contract.raw.userStatus || contract.raw.assignmentStatus || "").toLowerCase()));
  }).map(contract => {
    const own = (workItems as any[]).find(w => w.contract.id === contract.id && String(w.claimedBy?._id || w.claimedBy) === userId && isSentWorkItem(w));
    return { cycleKey: `completed-${stableHash(`${contract.id}:${userId}`)}`, contractId: contract.id, contractNo: contract.contractNo,
      customerName: contract.customerName || "", ...contractContactNames(contract, contract.id), description: contract.description || "",
      eventTitle: contract.eventTitle || "", eventDate: contract.eventDate, eventTime: contract.eventTime, eventClosed: contract.eventClosed,
      reopenUntil: contract.reopenUntil, location: contract.location || "", kind: "unknown" as const, lotCount: 0, pendingLotCount: 0,
      status: "sent" as const, claimedByMe: Boolean(own), assignedToCurrentUser: true, assignedUser: { id: userId },
      ...(own ? { claimedBy: publicClaimedBy(own.claimedBy), workItemId: String(own._id), selectedReportType: own.selectedReportType as AuctioneerReportType } : {}) };
  });
  const completedIds = new Set(completedRows.map(row => row.contractId));
  const listContracts = contracts.filter((contract) =>
    source.proposalLists?.has(contract.id) && !stateByContract.has(contract.id) && !completedIds.has(contract.id));
  const proposalListRows = (await availableProposalListCycles(listContracts, source.proposalLists, userId))
    .map(({ row }) => row);
  const activeRows = [...liveRows.filter(row => !completedIds.has(row.contractId)), ...proposalListRows];
  const salvageRows = await salvageRowsRead;
  // An old assignment cannot authorize a new read of current inventory.
  if (options.describeScheduleA === false || staleSince !== undefined) {
    return withStaleSince([...activeRows, ...frozenRows, ...completedRows, ...salvageRows], staleSince);
  }

  // A historical work item or an individual incoming task does not authorize
  // reading the contract's current inventory. Require the scoped contract feed.
  const admittedContractIds = new Set(contracts.map((contract) => contract.id));
  // A blank description on a Schedule A contract is described as well as
  // "See Schedule A" (owner 2026-12-04, contract 826082). Saved and sent rows
  // still keep their saved text (see the test "does not enrich saved or
  // completed rows with live contract inventory").
  const scheduleAContractIds = new Set(contracts.filter((contract) => contract.hasScheduleA === true).map((contract) => contract.id));
  const eligible = activeRows.filter((row) => admittedContractIds.has(row.contractId) && row.assignedToCurrentUser &&
    (row.status === "available" || ("claimedByMe" in row && row.claimedByMe)));
  const described = await withScheduleADescriptions(eligible, userId, (contractId, scope) => {
    // Proposal list admission already refreshed the scoped read, but the
    // description may be the first whole-contract read on this refresh.
    return readProposalList(contractId, scope, { fresh: force && !scope });
  }, { fresh: force, scheduleAContractIds });
  const replacement = new Map(eligible.map((row, index) => [row, described[index]]));
  return withStaleSince(
    [...activeRows.map((row) => replacement.get(row) ?? row), ...frozenRows, ...completedRows, ...salvageRows],
    staleSince
  );
}

/*
   ── A PROPOSAL LIST IN INCOMING (owner 2026-10-28) ────────────────────────

   Several users work one list, so a list Proposal is offered per user, never
   per contract: one user's claim or delivery must not hide it from another,
   which the contract-level Proposal cycle above would do.

   While the user has an open list work item on the Proposal, that work item
   is what Incoming shows (it is listed with the user's other open work). With
   none open, the Proposal is offered again whenever the user still has an
   outstanding item — one pushed after their last delivery, or one they left
   out of it. Each such offer is a new cycle: its key counts the user's
   earlier claims on the Proposal, so a delivered work item's key is never
   reused and a double claim of the same offer still meets the unique index.
*/
type ProposalListOwnWork = {
  _id: Types.ObjectId;
  cycleKey: string;
  contract: { id: string };
  status: string;
  selectedReportType: AuctioneerReportType;
  delivery?: { status?: string };
  continuationOfWorkItemId?: Types.ObjectId;
  proposalCapturedLineIds?: string[];
  proposalNotFound?: Array<{ lineId: string }>;
};

function proposalListCycleKey(contractId: string, userId: string, round: number): string {
  return stableHash(`${contractId}:proposal-list:${userId.trim().toLowerCase()}:${round}`);
}

function isOpenProposalListWork(work: ProposalListOwnWork): boolean {
  return ["claimed", "report_created"].includes(work.status) && work.delivery?.status !== "sent";
}

async function ownProposalListWork(contractIds: string[], userId: string): Promise<ProposalListOwnWork[]> {
  if (!contractIds.length) return [];
  return AuctioneerWorkItem.find({
    claimedBy: userId,
    "contract.id": { $in: contractIds },
    proposalList: { $exists: true },
  })
    .select("cycleKey contract.id status selectedReportType delivery.status continuationOfWorkItemId proposalCapturedLineIds proposalNotFound")
    .lean() as unknown as Promise<ProposalListOwnWork[]>;
}

/** The user's items with their state, given their own list work on the contract. */
function proposalListItemStates(
  items: readonly IAuctioneerProposalItem[],
  own: readonly ProposalListOwnWork[],
  exceptWorkItemId?: string
) {
  const notFoundLineIds = new Set(own.flatMap((work) => (work.proposalNotFound || []).map((entry) => entry.lineId)));
  const otherReportLineIds = new Set(own
    .filter((work) => String(work._id) !== exceptWorkItemId && isOpenProposalListWork(work))
    .flatMap((work) => work.proposalCapturedLineIds || []));
  return proposalItemStates({ items, notFoundLineIds, otherReportLineIds });
}

async function availableProposalListCycles(
  contracts: NormalizedContract[],
  lists: Map<string, IAuctioneerProposalItem[]> | undefined,
  userId: string
) {
  const own = await ownProposalListWork(contracts.map((contract) => contract.id), userId);
  return contracts.flatMap((contract) => {
    const mine = own.filter((work) => work.contract.id === contract.id);
    if (mine.some(isOpenProposalListWork)) return [];
    const outstanding = proposalListItemStates(lists?.get(contract.id) || [], mine)
      .filter((item) => item.state === "outstanding").length;
    if (!outstanding) return [];
    const round = mine.filter((work) => !work.continuationOfWorkItemId).length;
    const cycleKey = proposalListCycleKey(contract.id, userId, round);
    return [{
      contract,
      cycleKey,
      row: {
        cycleKey,
        contractId: contract.id,
        contractNo: contract.contractNo,
        ...(contract.customerName ? { customerName: contract.customerName } : {}),
        ...(contract.description ? { description: contract.description } : {}),
        ...contractContactNames(contract, contract.id),
        ...(contract.eventTitle ? { eventTitle: contract.eventTitle } : {}),
        ...(contract.eventDate ? { eventDate: contract.eventDate } : {}),
        ...(contract.eventTime ? { eventTime: contract.eventTime } : {}),
        ...(contract.eventClosed !== undefined ? { eventClosed: contract.eventClosed } : {}),
        ...(contract.location ? { location: contract.location } : {}),
        kind: "unknown" as const,
        // The user's own items still to capture, not the whole list.
        lotCount: outstanding,
        pendingLotCount: 0,
        status: "available" as const,
        proposalList: true,
        assignedUser: { id: userId },
        assignedToCurrentUser: true,
      },
    }];
  });
}

/** Creates the user's list work item for a Proposal offered by availableProposalListCycles. */
async function claimProposalListWork(
  contract: NormalizedContract,
  cycleKey: string,
  userId: string,
  reportType: AuctioneerReportType
) {
  return withAuctioneerContractOperation(contract.id, userId, async (lease) => {
    await assertAuctioneerContractSendOpen(contract.id, userId);
    // Work is created only from Auctioneer's current answer, never a cached one.
    const read = await readProposalList(contract.id, userId, { strict: true });
    const items = proposalItemsFromScheduleAItems(read?.items || []);
    if (!items.length) {
      throw new Auctioneer2ServiceError(
        "No item of this Proposal is pushed to you any more. Refresh Incoming.",
        409,
        "auctioneer_proposal_list_unavailable"
      );
    }
    const own = await ownProposalListWork([contract.id], userId);
    const open = own.find(isOpenProposalListWork);
    if (open) {
      if (open.cycleKey !== cycleKey) {
        throw new Auctioneer2ServiceError(
          "You already have this Proposal open. Refresh Incoming to continue it.",
          409,
          "auctioneer_already_claimed"
        );
      }
      if (open.selectedReportType !== reportType) {
        throw new Auctioneer2ServiceError(
          "The report type is already locked for this incoming contract.",
          409,
          "auctioneer_report_type_locked"
        );
      }
      const openWork = await AuctioneerWorkItem.findById(open._id);
      if (openWork) return claimPayload(openWork);
    }
    const round = own.filter((work) => !work.continuationOfWorkItemId).length;
    if (proposalListCycleKey(contract.id, userId, round) !== cycleKey) {
      throw new Auctioneer2ServiceError(
        "This incoming contract is no longer available.",
        404,
        "auctioneer_incoming_not_found"
      );
    }
    assertEventContractContext(contract.raw, contract.id, true);
    const eventId = reconcileEventIdentity([contract.raw, { eventId: contract.eventId }]);
    const activeContractKey = auctioneer2ActiveContractKey(contract.id, userId, cycleKey);
    try {
      await lease.assertOwned();
      const created = await AuctioneerWorkItem.create({
        source: "auctioneer2",
        cycleKey,
        activeContractKey,
        assignmentUserId: new Types.ObjectId(userId),
        contract: {
          id: contract.id,
          contractNo: contract.contractNo,
          customerName: contract.customerName,
          description: contract.description,
          ...contractContactNames(contract, contract.id),
          eventId,
          eventTitle: contract.eventTitle,
          eventDate: contract.eventDate,
          location: contract.location,
          categories: contract.categories,
          hasScheduleA: contract.hasScheduleA,
          hasUnknownLots: contract.hasUnknownLots,
        },
        // Lots-free like an Unknown Lots claim: the listed items are offered
        // from proposalList, and the user may add items that were not listed.
        kind: "unknown",
        proposalList: { items, refreshedAt: new Date() },
        snapshot: {
          contract: contract.raw,
          event: {
            ...(nestedRecord(contract.raw, ["event"]) || {}),
            ...(eventId !== undefined ? { id: eventId } : {}),
            ...(contract.eventTitle ? { title: contract.eventTitle } : {}),
            ...(contract.eventDate ? { date: contract.eventDate } : {}),
            ...(contract.location ? { location: contract.location } : {}),
          },
          customer: nestedRecord(contract.raw, ["customer", "client", "owner"]) ||
            (contract.customerName ? { name: contract.customerName } : {}),
          tasks: [],
          lots: [],
          capturedAt: new Date(),
        },
        claimedBy: new Types.ObjectId(userId),
        claimedAt: new Date(),
        selectedReportType: reportType,
        clientSubmissionId: `auctioneer2-${stableHash(`${cycleKey}:${reportType}`).slice(0, 40)}`,
        status: "claimed",
        delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [], reconciliation: { required: false } },
      });
      clearAuctioneer2IncomingCache(userId);
      return claimPayload(created);
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      const winner = await AuctioneerWorkItem.findOne({ $or: [{ cycleKey }, { activeContractKey }] });
      if (winner && winner.cycleKey === cycleKey && String(winner.claimedBy) === userId) {
        if (winner.selectedReportType !== reportType) {
          throw new Auctioneer2ServiceError(
            "The report type is already locked for this incoming contract.",
            409,
            "auctioneer_report_type_locked"
          );
        }
        return claimPayload(winner);
      }
      throw new Auctioneer2ServiceError("This incoming contract is already claimed.", 409, "auctioneer_already_claimed");
    }
  });
}

/**
 * The user's listed items for a list work item's setup, refreshed from
 * Auctioneer (the office may push more after the claim) and with each item's
 * state. Only a real change is written; sent work is never rewritten.
 */
async function proposalListSetup(
  workItem: {
    _id: Types.ObjectId;
    contract: { id: string };
    status?: string;
    delivery?: { status?: string };
    proposalList?: { items: IAuctioneerProposalItem[] };
  },
  userId: string,
  options: { strict?: boolean } = {}
) {
  let items = workItem.proposalList?.items || [];
  if (!isSentWorkItem(workItem)) {
    const read = await readProposalList(workItem.contract.id, userId, options.strict ? { strict: true } : {});
    if (read) {
      const current = proposalItemsFromScheduleAItems(read.items);
      if (!sameProposalItems(items, current)) {
        await AuctioneerWorkItem.updateOne(
          { _id: workItem._id, status: { $in: ["claimed", "report_created"] } },
          { $set: { proposalList: { items: current, refreshedAt: new Date() } } }
        );
      }
      items = current;
    }
  }
  const own = await ownProposalListWork([workItem.contract.id], userId);
  return proposalListItemStates(items, own, String(workItem._id)).map((item) => ({
    lineId: item.lineId,
    sourceKey: proposalItemSourceKey(item.lineId),
    title: item.title,
    ...(item.lotNumber ? { lotNumber: item.lotNumber } : {}),
    ...(item.serialNumber ? { serialNumber: item.serialNumber } : {}),
    ...(item.year ? { year: item.year } : {}),
    ...(item.make ? { make: item.make } : {}),
    ...(item.model ? { model: item.model } : {}),
    ...(item.description ? { description: item.description } : {}),
    state: item.state,
  }));
}

/*
   ── NOT FOUND (owner 2026-10-28) ───────────────────────────────────────────

   "Part of the proposal but not done in Asset Insight because it wasn't found
   by the user." A listed item the user cannot find is returned to Auctioneer
   at once, as not found, instead of being captured: it needs no report, and a
   user who finds none of their items can still finish. Auctioneer shows it
   red, and the Proposal leaves the queue once every listed item is back.

   Returned under the item's own proposalItemRef, so a repeat is harmless and
   a later capture of the same item, if it turns up, replaces the red return.
   An item already returned, or waiting in one of the user's submitted
   reports, is refused: marking it here would contradict what that report
   will send.
*/
export async function markAuctioneerProposalItemsNotFound(
  workItemId: string,
  userId: string,
  input: unknown
) {
  const lineIds = isRecord(input) && Array.isArray(input.lineIds) &&
    Object.keys(input).every((key) => key === "lineIds")
    ? input.lineIds.map((value) => (typeof value === "string" ? value.trim() : ""))
    : [];
  if (!lineIds.length || lineIds.length > 500 || lineIds.some((lineId) => !lineId || lineId.length > 200) ||
      new Set(lineIds).size !== lineIds.length) {
    throw new Auctioneer2ServiceError(
      "Choose the listed items to return as not found.",
      400,
      "invalid_proposal_not_found_request"
    );
  }
  const owner = Types.ObjectId.isValid(workItemId)
    ? await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).select("contract.id").lean()
    : null;
  if (!owner) throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  return withAuctioneerContractOperation(owner.contract.id, userId, async (lease) => {
    const workItem = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).lean();
    if (!workItem) throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
    if (!isProposalListWorkItem(workItem) || String(workItem.assignmentUserId || "") !== userId) {
      throw new Auctioneer2ServiceError(
        "Only a Proposal's listed items can be returned as not found.",
        409,
        "auctioneer_not_a_proposal_list"
      );
    }
    if (isSentWorkItem(workItem) || !["claimed", "report_created"].includes(workItem.status)) {
      throw new Auctioneer2ServiceError(
        "This work was already sent. Open the Proposal again from Incoming.",
        409,
        "auctioneer_work_item_closed"
      );
    }
    const items = await proposalListSetup(workItem, userId, { strict: true });
    const byLine = new Map(items.map((item) => [item.lineId, item]));
    const submittedHere = workItem.status === "report_created"
      ? new Set(workItem.proposalCapturedLineIds || [])
      : new Set<string>();
    const toReturn: string[] = [];
    for (const lineId of lineIds) {
      const item = byLine.get(lineId);
      if (!item) {
        throw new Auctioneer2ServiceError(PROPOSAL_ITEM_INVALID_MESSAGE, 409, PROPOSAL_ITEM_INVALID_CODE);
      }
      if (item.state === "not_found") continue;
      if (item.state !== "outstanding" || submittedHere.has(lineId)) {
        throw new Auctioneer2ServiceError(
          "This item was already returned, or is in a report you submitted. It cannot also be returned as not found.",
          409,
          "auctioneer_proposal_item_not_outstanding"
        );
      }
      toReturn.push(lineId);
    }
    let remainsInAssetInsight: boolean | null = null;
    if (toReturn.length) {
      const user = await User.findById(userId).select("username email").lean();
      const completedBy = String((user as any)?.username || "").trim() ||
        String((user as any)?.email || "").trim() || `Asset Insight user ${userId}`;
      await lease.assertOwned();
      // No description: Auctioneer fills in the listed title. An Auctioneer
      // that predates not-found refuses an item without one rather than
      // recording it as captured.
      const outcome = await returnProposalReviewItems(workItem.contract.id, {
        completedBy,
        completedByUserId: userId,
        items: toReturn.map((lineId) => ({
          proposalItemRef: proposalListedItemRef(workItem.contract.id, lineId),
          scheduleALineId: lineId,
          notFound: true as const,
        })),
      });
      remainsInAssetInsight = outcome.remainsInAssetInsight;
      const returnedAt = new Date();
      await AuctioneerWorkItem.updateOne(
        { _id: workItem._id },
        { $push: { proposalNotFound: { $each: toReturn.map((lineId) => ({ lineId, returnedAt })) } } }
      );
    }
    clearAuctioneer2IncomingCache(userId);
    return {
      notFound: toReturn,
      remainsInAssetInsight,
      setup: await getAuctioneerWorkItemSetup(workItemId, userId),
    };
  });
}

export async function getAuctioneerIncomingSummary(userId: string, options: { includeSalvage?: boolean } = {}) {
  // Counts only: the list being built for the same page is shared when there
  // is one; otherwise no Schedule A reads for descriptions nobody sees.
  const listing = incomingListReads.get(incomingListKey(userId, options));
  const incoming = await (listing ?? listAuctioneerIncoming(false, userId, { ...options, describeScheduleA: false }));
  return {
    availableCount: incoming.reduce(
      (count, item) => count + (item.status === "available" ? 1 : 0),
      0
    ),
  };
}

async function findIncomingCycle(
  source: IncomingSource,
  requestedCycleKey: string,
  userId: string
): Promise<{
  contract: NormalizedContract;
  tasks: NormalizedTask[];
  kind: "scheduleA" | "unknown";
  source: "proposalContract" | "task";
} | null> {
  const cycles = await buildIncomingCycles(source, userId);
  const cycle = cycles.find((candidate) => candidate.cycleKey === requestedCycleKey) ??
    await findPushedBackCycle(cycles, requestedCycleKey);
  return cycle
    ? { contract: cycle.contract, tasks: cycle.tasks, kind: cycle.kind, source: cycle.source }
    : null;
}

/**
 * The assigned lot whose next round this key is (auctioneerPushedBackLotService.ts).
 * Auctioneer is asked afresh, so a row still on screen after the office has
 * finished the lot cannot start a second report on it.
 */
async function findPushedBackCycle(cycles: IncomingCycle[], requestedCycleKey: string): Promise<IncomingCycle | undefined> {
  const contractIds = [...new Set(cycles.filter((cycle) => cycle.source === "task").map((cycle) => cycle.contract.id))];
  if (!contractIds.length) return undefined;
  const workItems = await AuctioneerWorkItem.find({
    "contract.id": { $in: contractIds },
    kind: { $ne: SALVAGE_APPRAISAL_KIND },
    $or: [{ status: { $in: ["claimed", "report_created", "sent"] } }, { "delivery.status": "sent" }],
  })
    .select("cycleKey status contract.id snapshot.tasks snapshot.lots.lotId snapshot.lots.submissionId delivery.status delivery.completedAt delivery.lots")
    .lean();
  const lot = sentLotRows(cycles, workItems).find((candidate) => candidate.cycleKey === requestedCycleKey);
  if (!lot) return undefined;
  if (!await isLotPushedBack(lot.lotId)) {
    throw new Auctioneer2ServiceError(
      "This lot is no longer waiting for a new report. The office has finished it or moved it on. Refresh Incoming.",
      409,
      "auctioneer_lot_not_pushed_back"
    );
  }
  return lot.row;
}

// Capture the provider data used to create the report. Delivery later re-reads remote
// state, but setup must remain reproducible even if the incoming task disappears.
async function hydrateSourceLots(
  contract: NormalizedContract,
  tasks: NormalizedTask[]
): Promise<IAuctioneerSourceLot[]> {
  let contractLots: Auctioneer2Record[] = [];
  if (!tasks.length) {
    // A genuine empty response represents an unknown-lot contract. A provider
    // failure is different: abort the claim instead of freezing a fabricated
    // blank lot into the immutable work-item snapshot.
    contractLots = await getContractLots(contract.id);
  }
  const detailedLots = new Map<string, Auctioneer2Record>();
  const contractLotIds = contractLots
    .map((raw) =>
      textValue(raw, [
        "rowGuid",
        "row_guid",
        "lotRowGuid",
        "lot_row_guid",
        "id",
        "lotId",
        "lot_id",
      ])
    )
    .filter((id): id is string => Boolean(id));
  await Promise.all(
    [
      ...tasks
        .filter(
          (task): task is NormalizedTask & { lotId: string } =>
            Boolean(task.lotId)
        )
        .map((task) => task.lotId),
      ...contractLotIds,
    ].map(async (lotId) => {
        try {
          detailedLots.set(lotId, await getLot(lotId));
        } catch {
          // The immutable task snapshot is still sufficient to start the form;
          // delivery will re-read authoritative lot state.
        }
      })
  );

  // Check each original response before merging: a correct detail must not hide
  // a foreign summary (or vice versa) when it supplies the missing event.
  for (const raw of [...tasks.map((task) => task.raw), ...contractLots, ...detailedLots.values()]) {
    assertEventContractContext(raw, contract.id);
  }

  const sources: Array<{
    raw: Auctioneer2Record;
    lotId?: string;
    submissionId?: string;
    discriminator: string;
  }> = tasks.length
    ? tasks.map((task, index) => ({
        raw: {
          ...task.raw,
          ...(task.embeddedLot || {}),
          ...(task.lotId ? detailedLots.get(task.lotId) || {} : {}),
          ...(Array.isArray((task.raw as any)?.services)
            ? { services: (task.raw as any).services }
            : {}),
          ...(Array.isArray((task.raw as any)?.submission?.selectedServices)
            ? {
                selectedServices: (task.raw as any).submission.selectedServices,
              }
            : {}),
        },
        lotId: task.lotId,
        submissionId: task.submissionId,
        discriminator: task.submissionId || task.lotId || task.id || String(index),
      }))
    : contractLots.map((raw, index) => {
        const lotId = textValue(raw, [
          "rowGuid",
          "row_guid",
          "lotRowGuid",
          "lot_row_guid",
          "id",
          "lotId",
          "lot_id",
        ]);
        const detail = lotId ? detailedLots.get(lotId) : undefined;
        const eventId = reconcileEventIdentity([raw, detail]);
        return {
          raw: { ...(detail || raw), ...(eventId !== undefined ? { eventId } : {}) },
          lotId,
          submissionId: textValue(raw, [
            "submissionId",
            "submission_id",
            "submissionGuid",
            "submission_guid",
          ]),
          discriminator: lotId || String(index),
        };
      });

  if (!sources.length) {
    sources.push({ raw: {}, discriminator: "unknown-0" });
  }
  return sources.map((source) => {
    const sourceKey = stableHash(
      `${contract.id}:${source.submissionId || ""}:${source.lotId || ""}:${source.discriminator}`
    ).slice(0, 24);
    return normalizeAuctioneer2Lot(source.raw, {
      sourceKey,
      lotId: source.lotId,
      submissionId: source.submissionId,
    });
  });
}

function claimPayload(workItem: IAuctioneerWorkItem) {
  return {
    workItemId: String(workItem._id),
    cycleKey: workItem.cycleKey,
    kind: workItem.kind,
    reportType: workItem.selectedReportType,
    clientSubmissionId: workItem.clientSubmissionId,
    status: "claimed" as const,
  };
}

async function findBlockingAuctioneerWorkItem(
  contractId: string,
  canonicalCycleKey: string,
  contractLevel: boolean,
  userId: string
) {
  const candidates = await AuctioneerWorkItem.find({
    "contract.id": contractId,
    $or: [
      { status: { $in: ["claimed", "report_created", "sent"] } },
      { "delivery.status": "sent" },
    ],
  }).lean();
  // A whole-contract Proposal is claimed per person (owner 2026-12-11): only
  // this user's own work on it stands in their way, never another person's.
  if (contractLevel) {
    const own = candidates.filter((workItem: any) => userIdsMatch(String(workItem.claimedBy || ""), userId));
    return own.find((workItem: any) => String(workItem.cycleKey) === canonicalCycleKey) || own[0];
  }
  return candidates.find(
    (workItem: any) =>
      String(workItem.cycleKey) === canonicalCycleKey ||
      snapshotTaskCycleKeys(workItem).includes(canonicalCycleKey)
  );
}

// `cycleKey` and `activeContractKey` are uniqueness guards in MongoDB. The pre-read gives
// friendly errors; duplicate-key recovery below is the authoritative race resolution.
export async function claimAuctioneerIncoming(
  cycleKey: string,
  userId: string,
  reportType: AuctioneerReportType
) {
  // Owner 2026-12-03: only an Appraisal is claimed with "salvage". Since
  // 2026-12-04 ("Just Appraisal, remove salvage") an Appraisal is an Asset
  // report; since 2026-12-19 one pushed to one person may be claimed as
  // Salvage again (claimSalvageAppraisal decides).
  if (reportType === "salvage") return claimSalvageAppraisal(cycleKey, userId, reportType);
  if (!["asset", "lotListing"].includes(reportType)) {
    throw new Auctioneer2ServiceError(
      "Report type must be asset or lotListing.",
      400,
      "invalid_report_type"
    );
  }
  if (!Types.ObjectId.isValid(userId)) {
    throw new Auctioneer2ServiceError("The authenticated user is invalid.", 401, "invalid_user");
  }
  const assignableUser = await User.exists({
    _id: userId,
    role: "user",
    isVerified: true,
    isBlocked: { $ne: true },
  });
  if (!assignableUser) {
    throw new Auctioneer2ServiceError(
      "The assigned Asset Insight user is no longer available.",
      409,
      "auctioneer_assignee_unavailable"
    );
  }

  const existing = await AuctioneerWorkItem.findOne({ cycleKey });
  // An Appraisal (listed by its own module) is claimed there, as an Asset
  // report; Lot listing is refused there with the reason.
  if (existing?.kind === SALVAGE_APPRAISAL_KIND || (!existing && isKnownSalvageAppraisalCycle(cycleKey, userId))) {
    return claimSalvageAppraisal(cycleKey, userId, reportType);
  }
  if (existing && String(existing.claimedBy) === userId) {
    // An assigned lot's own claim always opens again, as before it named an opening; its send still checks.
    if (existing.contractAccessRevision !== undefined && !isAssignedLotCapture(existing)) {
      await assertAuctioneerContractSendOpen(existing.contract.id, userId, existing.contractAccessRevision);
    }
    if (
      !["claimed", "report_created"].includes(existing.status) ||
      existing.delivery?.status === "sent" ||
      !existing.activeContractKey
    ) {
      throw new Auctioneer2ServiceError(
        "This Auctioneer work item has already been sent and cannot be claimed again.",
        409,
        "auctioneer_work_item_closed"
      );
    }
    if (existing.selectedReportType !== reportType) {
      throw new Auctioneer2ServiceError(
        "The report type is already locked for this incoming contract.",
        409,
        "auctioneer_report_type_locked"
      );
    }
    return claimPayload(existing);
  }

  // A Re-Open capture reads its own contract below, so it is looked up before
  // the Incoming read, which it never used.
  const reopenState = await AuctioneerContractClose.findOne({ user: userId, status: "open", reopenCycleKey: cycleKey }).lean();
  if (reopenState) return withAuctioneerContractOperation(reopenState.contractId, userId, async lease => {
    await assertAuctioneerContractSendOpen(reopenState.contractId, userId, reopenState.accessRevision);
    const currentContracts = (await admitIncomingContracts(await listIncomingContracts(userId, true), userId,
      { freshContractId: reopenState.contractId })).records;
    const contract = currentContracts.map(normalizeAuctioneer2Contract).find(c => c && c.id === reopenState.contractId &&
      userIdsMatch(String(c.assignedUserId || ""), userId));
    if (!contract) throw new Auctioneer2ServiceError("This contract is no longer assigned to you. Refresh Incoming.", 409, "auctioneer_continuation_assignment_unavailable");
    assertEventContractContext(contract.raw, contract.id, true);
    await lease.assertOwned();
    const saved = await AuctioneerWorkItem.findOne({ cycleKey });
    if (saved) {
      if (String(saved.claimedBy) !== userId || saved.selectedReportType !== reportType || saved.contractAccessRevision !== reopenState.accessRevision ||
          saved.status !== "claimed" || saved.linkedReportId) throw new Auctioneer2ServiceError("This capture has already started. Refresh Incoming to open its current report.", 409, "auctioneer_work_item_closed");
      return claimPayload(saved);
    }
    // Owner 2026-10-28: a Re-Open capture on a Schedule A contract must link
    // each lot to a Schedule A item; keep the choosable ones with it.
    const scheduleAChoiceFields = await initialScheduleAChoices(contract);
    await lease.assertOwned();
    const created = await AuctioneerWorkItem.create({ source: "auctioneer2", cycleKey,
      activeContractKey: auctioneer2ActiveContractKey(contract.id, userId, cycleKey), assignmentUserId: userId,
      contractAccessRevision: reopenState.accessRevision, contract, kind: "unknown", ...scheduleAChoiceFields,
      snapshot: { contract: contract.raw, event: { id: contract.eventId, title: contract.eventTitle, date: contract.eventDate },
        customer: { name: contract.customerName }, tasks: [], lots: [], capturedAt: new Date() },
      claimedBy: userId, claimedAt: new Date(), selectedReportType: reportType,
      clientSubmissionId: `auctioneer2-${stableHash(`${cycleKey}:${reportType}`).slice(0, 40)}`, status: "claimed",
      delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [], reconciliation: { required: false } } });
    return claimPayload(created);
  });
  const source = await loadClaimSource(userId, cycleKey);
  // Owner 2026-10-28: a Proposal worked from its list is offered per user.
  if (source.proposalLists?.size) {
    const listContracts = source.contracts
      .map(normalizeAuctioneer2Contract)
      .filter((contract): contract is NormalizedContract => Boolean(contract && source.proposalLists?.has(contract.id)));
    const offered = (await availableProposalListCycles(listContracts, source.proposalLists, userId))
      .find((candidate) => candidate.cycleKey === cycleKey);
    if (offered) return claimProposalListWork(offered.contract, cycleKey, userId, reportType);
  }
  const cycle = await findIncomingCycle(source, cycleKey, userId);
  if (!cycle) {
    // Not an ordinary contract: it may be an Appraisal offered longer ago
    // than its list is cached. That module reads Auctioneer afresh and claims
    // it (as Asset) or refuses it with the reason; anything it does not know
    // is simply no longer available.
    if (!existing) {
      try {
        return await claimSalvageAppraisal(cycleKey, userId, reportType);
      } catch (error) {
        // Only its refusals of a known Appraisal (409) are passed on; not
        // found, or Auctioneer's Appraisal list unavailable, reads as below.
        if (!(error instanceof Auctioneer2ClientError) || error.statusCode === 409) throw error;
      }
    }
    throw new Auctioneer2ServiceError(
      "This incoming contract is no longer available.",
      404,
      "auctioneer_incoming_not_found"
    );
  }
  if (existing) {
    throw new Auctioneer2ServiceError(
      "This incoming contract is already claimed.",
      409,
      "auctioneer_already_claimed"
    );
  }
  return withAuctioneerContractOperation(cycle.contract.id, userId, async lease => {
  // An old cycle cannot hydrate the original lots after its report was deleted
  // or its user's part was closed/reopened. Serialize this admission with close.
  // A lot assigned on its own starts in the current opening (A LOT ASSIGNED
  // AFTER A CLOSE OR RE-OPEN, auctioneerContractCloseService.ts).
  const opening = cycle.source === "task" && cycle.tasks.length > 0 && cycle.tasks.every((task) => task.lotId)
    ? await openingForAssignedLot(cycle.contract.id, userId)
    : undefined;
  if (!opening) await assertAuctioneerContractSendOpen(cycle.contract.id, userId);
  const blockingWorkItem = await findBlockingAuctioneerWorkItem(
    cycle.contract.id,
    cycleKey,
    cycle.source === "proposalContract",
    userId
  );
  if (blockingWorkItem) {
    if (String(blockingWorkItem.cycleKey) === cycleKey && String(blockingWorkItem.claimedBy) === userId &&
        blockingWorkItem.activeContractKey && ["claimed", "report_created"].includes(blockingWorkItem.status) &&
        blockingWorkItem.delivery?.status !== "sent") {
      if (blockingWorkItem.selectedReportType !== reportType) throw new Auctioneer2ServiceError(
        "The report type is already locked for this incoming contract.", 409, "auctioneer_report_type_locked");
      return claimPayload(blockingWorkItem as IAuctioneerWorkItem);
    }
    const closed =
      blockingWorkItem.status === "sent" ||
      blockingWorkItem.delivery?.status === "sent";
    throw new Auctioneer2ServiceError(
      closed
        ? "This Auctioneer work item has already been sent and cannot be claimed again."
        : cycle.source === "proposalContract"
          ? "This incoming contract is already covered by an existing Auctioneer work item."
          : "This incoming lot is already covered by an existing Auctioneer work item.",
      409,
      closed ? "auctioneer_work_item_closed" : "auctioneer_already_claimed"
    );
  }
  assertEventContractContext(cycle.contract.raw, cycle.contract.id, true);
  const lots = await hydrateSourceLots(cycle.contract, cycle.tasks);
  const eventId = reconcileEventIdentity([
    cycle.contract.raw,
    { eventId: cycle.contract.eventId },
    ...cycle.tasks.map((task) => task.raw),
    ...lots.map((lot) => lot.raw),
  ]);
  const clientSubmissionId = `auctioneer2-${stableHash(`${cycleKey}:${reportType}`).slice(0, 40)}`;
  const activeContractKey = auctioneer2ActiveContractKey(
    cycle.contract.id,
    userId,
    cycleKey
  );
  try {
    await lease.assertOwned();
    if (opening?.openedByOffice) await recordOpeningByOffice(cycle.contract.id, userId, opening.accessRevision!);
    const created = await AuctioneerWorkItem.create({
      source: "auctioneer2",
      cycleKey,
      activeContractKey,
      assignmentUserId: new Types.ObjectId(userId),
      ...(opening?.accessRevision !== undefined ? { contractAccessRevision: opening.accessRevision } : {}),
      contract: {
        id: cycle.contract.id,
        contractNo: cycle.contract.contractNo,
        customerName: cycle.contract.customerName,
        description: cycle.contract.description,
        ...contractContactNames(cycle.contract, cycle.contract.id),
        eventId,
        eventTitle: cycle.contract.eventTitle,
        eventDate: cycle.contract.eventDate,
        location: cycle.contract.location,
        currency: cycle.contract.currency,
        categories: cycle.contract.categories,
        hasScheduleA: cycle.contract.hasScheduleA,
        hasUnknownLots: cycle.contract.hasUnknownLots,
      },
      kind: cycle.kind,
      ...(cycle.source === "proposalContract" ? { sharedProposal: true } : {}),
      snapshot: {
        contract: cycle.contract.raw,
        event:
          {
            ...(nestedRecord(cycle.contract.raw, ["event"]) || {}),
            ...(eventId !== undefined ? { id: eventId } : {}),
            ...(cycle.contract.eventTitle
              ? { title: cycle.contract.eventTitle }
              : {}),
            ...(cycle.contract.eventDate
              ? { date: cycle.contract.eventDate }
              : {}),
            ...(cycle.contract.location
              ? { location: cycle.contract.location }
              : {}),
          },
        customer:
          nestedRecord(cycle.contract.raw, ["customer", "client", "owner"]) ||
          {
            ...(cycle.contract.customerName
              ? { name: cycle.contract.customerName }
              : {}),
          },
        tasks: cycle.tasks.map((task) => task.raw),
        lots,
        capturedAt: new Date(),
      },
      claimedBy: new Types.ObjectId(userId),
      claimedAt: new Date(),
      selectedReportType: reportType,
      clientSubmissionId,
      status: "claimed",
      delivery: {
        status: "not_ready",
        completeContract: false,
        attempts: 0,
        lots: lots.map((lot) => ({
          sourceKey: lot.sourceKey,
          sourceLotId: lot.lotId,
          sourceSubmissionId: lot.submissionId,
          status: "pending",
        })),
        reconciliation: { required: false },
      },
    });
    return claimPayload(created);
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    const winner = await AuctioneerWorkItem.findOne({
      $or: [{ cycleKey }, { activeContractKey }],
    });
    if (winner && winner.cycleKey === cycleKey && String(winner.claimedBy) === userId) {
      if (winner.selectedReportType !== reportType) {
        throw new Auctioneer2ServiceError(
          "The report type is already locked for this incoming contract.",
          409,
          "auctioneer_report_type_locked"
        );
      }
      return claimPayload(winner);
    }
    throw new Auctioneer2ServiceError(
      "This incoming contract is already claimed.",
      409,
      "auctioneer_already_claimed"
    );
  }
  });
}

type AuctioneerReportRef = Pick<IAuctioneerWorkItem, "_id" | "linkedReportId" | "selectedReportType" | "clientSubmissionId" | "claimedBy">;

async function loadAuctioneerAcceptanceReport(work: AuctioneerReportRef) {
  // Read only receipt fields, never image arrays or the queued provider payload.
  const projection = {
    status: 1, job_status: 1, job_id: 1, adminArchivedAt: 1, user: 1,
    auctioneerWorkItem: 1, client_submission_id: 1, processing_started_at: 1,
    "report_job_outbox.token": 1, "report_job_outbox.idempotencyKey": 1,
    "report_job_outbox.type": 1, "report_job_outbox.reportId": 1, "report_job_outbox.progressId": 1,
  };
  const report = work.selectedReportType === "asset"
    ? await AssetReport.findById(work.linkedReportId).select(projection).lean()
    : await LotListing.findById(work.linkedReportId).select(projection).lean();
  return report && String(report.user) === String(work.claimedBy) &&
    String(report.auctioneerWorkItem) === String(work._id) &&
    report.client_submission_id === work.clientSubmissionId ? report : null;
}

function hasContinuationAcceptedState(report: { job_id?: unknown; status?: unknown; job_status?: unknown }): boolean {
  return Boolean(report.job_id)
    && ["processing", "preview", "pending_approval", "approved", "declined", "completed", "error"].includes(String(report.status))
    && ["queued", "processing", "done", "error"].includes(String(report.job_status));
}

async function hasAcceptedAuctioneerJob(
  report: { job_id?: unknown; report_job_outbox?: unknown },
  work: AuctioneerReportRef,
) {
  const jobTypes = work.selectedReportType === "asset"
    ? ["asset-preview", "asset-preview-files", "asset-excel-cr-files"]
    : ["lot-listing-preview", "lot-listing-files", "lot-listing-excel-cr-files"];
  const outbox = report.report_job_outbox;
  if (isRecord(outbox) && Boolean(outbox.token && outbox.idempotencyKey) &&
      outbox.reportId === String(work.linkedReportId) && outbox.progressId === report.job_id &&
      jobTypes.includes(String(outbox.type))) return true;
  return Boolean(await ReportJob.exists({
    type: { $in: jobTypes }, reportId: String(work.linkedReportId), progressId: String(report.job_id || ""),
  }));
}

async function canResumeAuctioneerUpload(work: AuctioneerReportRef) {
  const report = await loadAuctioneerAcceptanceReport(work);
  if (!report || report.adminArchivedAt || report.processing_started_at || !report.job_id ||
      !["processing", "error"].includes(report.status) ||
      !["uploading", "error"].includes(String(report.job_status)) ||
      await hasAcceptedAuctioneerJob(report, work)) return false;
  // A legacy worker may have lost its job receipt, but a saved preview must
  // still open for review, never resume capture as an unaccepted placeholder.
  const filter = { _id: work.linkedReportId, "preview_data.lots.0": { $exists: true } };
  const hasPreview = work.selectedReportType === "asset"
    ? await AssetReport.exists(filter) : await LotListing.exists(filter);
  return !hasPreview;
}

/**
 * Explicitly continue an assigned contract AFTER upload/analysis acceptance.
 * One deterministic successor per work item/report retains exact retry identity;
 * it never resubmits, modifies or waits for the preceding report's paid analysis.
 */
/*
   An Appraisal is one report per person, merged in Reports when several
   people work it (owner 2026-12-04); it never starts a "Create Lot &
   Continue" successor, whose report would have no way back to Auctioneer.
*/
function refuseAppraisalContinuation(work: { kind?: string } | null | undefined) {
  if (work?.kind === SALVAGE_APPRAISAL_KIND) {
    throw new Auctioneer2ServiceError(
      "An Appraisal is one report. Add the lots to this report, or merge the people's reports in Reports.",
      409,
      "auctioneer_appraisal_single_report"
    );
  }
}

export async function continueAuctioneerWorkItem(
  workItemId: string,
  userId: string,
  input: unknown
) {
  const owner = Types.ObjectId.isValid(workItemId) ? await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).select("contract.id kind").lean() : null;
  if (!owner) throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  refuseAppraisalContinuation(owner);
  return withAuctioneerContractOperation(owner.contract.id, userId, lease => continueAuctioneerWorkItemLocked(workItemId, userId, input, lease));
}

async function continueAuctioneerWorkItemLocked(workItemId: string, userId: string, input: unknown, lease: ReportSubmissionAdmissionLease) {
  if (!isRecord(input) || Object.keys(input).some((key) => key !== "reportId") ||
      typeof input.reportId !== "string" || !Types.ObjectId.isValid(input.reportId)) {
    throw new Auctioneer2ServiceError(
      "Provide the accepted reportId only.", 400, "invalid_continuation_request"
    );
  }
  if (!Types.ObjectId.isValid(workItemId) || !Types.ObjectId.isValid(userId)) {
    throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  }
  const parent = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).select("+queuedContinuation").lean();
  if (!parent) {
    throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  }
  if (!["report_created", "sent"].includes(parent.status) ||
      String(parent.linkedReportId || "") !== input.reportId ||
      String(parent.assignmentUserId || "") !== userId) {
    throw new Auctioneer2ServiceError(
      "Submit this assigned contract's current report before starting new lots.",
      409, "auctioneer_continuation_not_ready"
    );
  }
  const report = await loadAuctioneerAcceptanceReport(parent);
  if (!report || report.adminArchivedAt) {
    throw new Auctioneer2ServiceError("The accepted report is unavailable for continuation.", 409, "auctioneer_continuation_not_ready");
  }
  if (parent.queuedContinuation) {
    // A reserved successor is not acceptance evidence for this legacy route.
    if (!hasContinuationAcceptedState(report) || ((report.status === "error" || report.job_status === "error") && !await hasAcceptedAuctioneerJob(report, parent))) {
      throw new Auctioneer2ServiceError("Wait for this upload's confirmed acceptance before using report continuation.", 409, "auctioneer_continuation_not_ready");
    }
    const result = await materializeQueuedContinuation(parent, userId, lease);
    return { created: result.created, setup: result.setup };
  }
  const cycleKey = stableHash(`continuation:${String(parent._id)}:${input.reportId}`);
  const existing = await AuctioneerWorkItem.findOne({ cycleKey, claimedBy: userId }).lean();
  // The successor itself is a durable receipt of prior acceptance. Replaying
  // this read must still work after that accepted job fails or is pruned.
  if (existing) {
    return { created: false, setup: await getAuctioneerWorkItemSetup(String(existing._id), userId) };
  }
  // Upload-session placeholders link early with job_status=uploading. A link by
  // itself is NOT server acceptance and must never clear the current capture.
  if (!hasContinuationAcceptedState(report)) {
    throw new Auctioneer2ServiceError(
      "Wait until the current upload has been accepted before starting new lots.",
      409, "auctioneer_continuation_not_ready"
    );
  }
  if (report.status === "error" || report.job_status === "error") {
    // Queue insertion can fail after a placeholder was linked and assigned a
    // job_id. Generic error/error is not acceptance. A matching durable intent
    // or job proves this report entered the workflow, even if analysis failed.
    if (!await hasAcceptedAuctioneerJob(report, parent)) {
      throw new Auctioneer2ServiceError(
        "The upload has no accepted processing receipt. Retry its original submission before starting new lots.",
        409, "auctioneer_continuation_not_ready"
      );
    }
  }

  const contract = await freshContinuationContract(parent, userId);
  await assertAuctioneerContractSendOpen(parent.contract.id, userId, parent.contractAccessRevision);
  await lease.assertOwned();
  // Provider reads can take time. Recheck local authority immediately before a
  // new child is persisted, without fencing ordinary worker progress/updatedAt.
  const [currentParent, currentReport, currentUser] = await Promise.all([
    AuctioneerWorkItem.exists({
      _id: parent._id, source: parent.source, claimedBy: userId, assignmentUserId: userId,
      linkedReportId: parent.linkedReportId, linkedReportModel: parent.linkedReportModel,
      selectedReportType: parent.selectedReportType, clientSubmissionId: parent.clientSubmissionId,
      "contract.id": parent.contract.id, status: { $in: ["report_created", "sent"] },
    }),
    loadAuctioneerAcceptanceReport(parent),
    User.exists({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } }),
  ]);
  if (!currentUser) throw new Auctioneer2ServiceError("The assigned user is no longer available.", 409, "auctioneer_assignee_unavailable");
  if (!currentParent || !currentReport || currentReport.adminArchivedAt || !hasContinuationAcceptedState(currentReport)
      || ((currentReport.status === "error" || currentReport.job_status === "error") && !await hasAcceptedAuctioneerJob(currentReport, parent))) {
    throw new Auctioneer2ServiceError("The accepted report is unavailable for continuation.", 409, "auctioneer_continuation_not_ready");
  }
  return createContinuationChild(parent, contract, cycleKey, userId);
}

async function freshContinuationContract(parent: any, userId: string) {
  const assignableUser = await User.exists({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } });
  if (!assignableUser) {
    throw new Auctioneer2ServiceError("The assigned user is no longer available.", 409, "auctioneer_assignee_unavailable");
  }
  // A frozen lot-level assignment must not grant perpetual permission to create
  // other lots. New work requires a freshly confirmed Incoming assignment.
  // Do not join an Incoming read that began before this accepted handoff: even a
  // forced shared read can contain an assignment that was since removed/restored.
  const currentContracts = (await admitIncomingContracts(await listIncomingContracts(userId), userId,
    { freshContractId: String(parent.contract.id) })).records;
  let live = currentContracts.map(normalizeAuctioneer2Contract).find(
    (contract) => contract && isIncomingProposalContract(contract) && contract.id === parent.contract.id &&
      userIdsMatch(String(contract.assignedUserId || ""), userId)
  );
  let tasksSay: boolean | undefined;
  if (!live) {
    // Incoming also admits assigned Operations tasks, not only Proposals.
    // Check that same live authority using an independent, contract-scoped read.
    // Do not authorize from the old snapshot or from contract-number coincidence.
    const tasks = validateAssignedTasks(await listIncomingTasks(userId, parent.contract.id), userId)
      .map(normalizeTask)
      .filter((task) => task.contractId === parent.contract.id &&
        userIdsMatch(String(task.assignedUserId || ""), userId));
    if (tasks.length) {
      const eventId = reconcileEventIdentity(tasks.map((task) => task.raw));
      live = { ...parent.contract, assignedUserId: userId, eventId, raw: { id: parent.contract.id } };
      tasksSay = tasksHaveScheduleA(tasks.map((task) => task.raw));
    }
  }
  if (!live) {
    throw new Auctioneer2ServiceError(
      "This contract is no longer assigned to you in Incoming. Your accepted report is unchanged.",
      409, "auctioneer_continuation_assignment_unavailable"
    );
  }
  const canonicalParentEventId = normalizeAuctioneerEventId(parent.contract.eventId);
  let parentEventId = canonicalParentEventId;
  if (parentEventId === undefined) {
    // Legacy imports can have a saved event without the canonical projection.
    // Reconcile that frozen evidence before accepting fresh metadata for a new
    // child; never rewrite the accepted parent or an already-created successor.
    const savedSources = [
      parent.snapshot?.contract, parent.snapshot?.event,
      ...(parent.snapshot?.tasks || []),
      ...(parent.snapshot?.lots?.map((lot: IAuctioneerSourceLot) => lot.raw) || []),
    ];
    assertEventContractContext(live.raw, parent.contract.id, true);
    assertEventContractContext(parent.snapshot?.contract, parent.contract.id, true);
    for (const source of savedSources) assertEventContractContext(source, parent.contract.id);
    parentEventId = reconcileEventIdentity(savedSources, [parent.snapshot?.event]);
  }
  if (live.eventId !== undefined && parentEventId !== undefined && live.eventId !== parentEventId) {
    throw new Auctioneer2ServiceError(
      "The auction event changed. Refresh Incoming before starting more lots.",
      409, "auctioneer_continuation_event_changed"
    );
  }
  const contract = { ...parent.contract, ...savedContractContactNames(parent) };
  // What the tasks say about their contract now wins over what the parent saved.
  if (tasksSay !== undefined) contract.hasScheduleA = tasksSay;
  else if (contract.hasScheduleA === undefined && live.hasScheduleA === true) contract.hasScheduleA = true;
  if (canonicalParentEventId === undefined && (parentEventId ?? live.eventId) !== undefined) {
    contract.eventId = parentEventId ?? live.eventId;
  }
  return contract;
}

async function createContinuationChild(parent: any, contract: any, cycleKey: string, userId: string) {
  let created = true;
  let successor;
  // Owner 2026-10-28: the successor has no Schedule A lines of its own, so on a
  // Schedule A contract each of its lots must name one of these items. A
  // Proposal worked from its list is the exception: its successor keeps
  // returning listed items (the ones the parent's report did not capture)
  // and items that were not listed, never creating lots.
  const proposalListFields = parent.proposalList
    ? { proposalList: { items: parent.proposalList.items || [], refreshedAt: new Date() } }
    : undefined;
  // Task-based claims can omit hasScheduleA. Their tasks say it; only when they
  // do not does an assigned lot that names a Schedule A line decide, because
  // lots of an "Unknown Number of Lots" contract can name a line too.
  if (!proposalListFields && contract.hasScheduleA === undefined) {
    const hasScheduleA = savedContractHasScheduleA(parent) ??
      (requiresScheduleAItem(parent) || parent.snapshot?.lots?.some((lot: IAuctioneerSourceLot) => lot.scheduleALineId) || undefined);
    if (hasScheduleA !== undefined) contract = { ...contract, hasScheduleA };
  }
  const scheduleAChoiceFields = proposalListFields || await initialScheduleAChoices(contract);
  try {
    successor = await AuctioneerWorkItem.create({
      ...scheduleAChoiceFields,
      // An unused claim can be released. Retrying this exact continuation must
      // still recover its original identity, including any saved local draft.
      _id: new Types.ObjectId(stableHash(`continuation-work-item:${cycleKey}`).slice(0, 24)),
      source: "auctioneer2", cycleKey,
      activeContractKey: auctioneer2ActiveContractKey(contract.id, userId, cycleKey),
      assignmentUserId: parent.assignmentUserId,
      contractAccessRevision: parent.contractAccessRevision,
      continuationOfWorkItemId: parent._id,
      contract, kind: "unknown",
      snapshot: {
        contract,
        event: { id: contract.eventId, title: contract.eventTitle, date: contract.eventDate, location: contract.location },
        customer: { name: contract.customerName },
        tasks: [], lots: [], capturedAt: new Date(),
      },
      claimedBy: parent.claimedBy, claimedAt: new Date(),
      selectedReportType: parent.selectedReportType,
      clientSubmissionId: `auctioneer2-${stableHash(`${cycleKey}:${parent.selectedReportType}`).slice(0, 40)}`,
      status: "claimed",
      delivery: { status: "not_ready", completeContract: false, attempts: 0, lots: [], reconciliation: { required: false } },
    });
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    successor = await AuctioneerWorkItem.findOne({ cycleKey, claimedBy: userId });
    if (!successor) throw error;
    created = false;
  }
  clearAuctioneer2IncomingCache(userId);
  return { created, setup: await getAuctioneerWorkItemSetup(String(successor._id), userId) };
}

function continuationUnavailable(message = "This saved upload cannot reserve more lots. Keep it and retry the same continuation."): never {
  throw new Auctioneer2ServiceError(message, 409, "auctioneer_upload_continuation_unavailable");
}

async function continuationSession(parent: any, userId: string, sessionId: string) {
  const session = await ReportUploadSession.findOne({ _id: sessionId, user: userId, type: parent.selectedReportType }).lean();
  if (!session || session.smartUpload || session.cleanupStartedAt || session.details?.draft_preview ||
      session.clientSubmissionId !== parent.clientSubmissionId || session.details?.auctioneer_work_item_id !== String(parent._id) ||
      !session.manifestHash || !session.capture_id ||
      (parent.linkedReportId && String(parent.linkedReportId) !== String(session.reportId || ""))) continuationUnavailable();
  if (session.reportId) {
    const report = await loadAuctioneerAcceptanceReport({ ...parent, linkedReportId: session.reportId });
    if (!report || report.adminArchivedAt) continuationUnavailable("The original report is unavailable. Its saved upload and continuation are retained.");
  }
  return session;
}

/** The parent intent is the singleton reservation authority; the session CAS
 * freezes edits without altering the native grant's details/manifest hash.
 * Interrupted writes recover forward using these same identities, never expire. */
async function materializeQueuedContinuation(parent: any, userId: string, lease: ReportSubmissionAdmissionLease,
  checked?: { contract: any; req: AuthRequest }) {
  const intent = parent.queuedContinuation;
  if (!intent?.id || !Types.ObjectId.isValid(intent.sessionId)) continuationUnavailable();
  let session = await continuationSession(parent, userId, intent.sessionId);
  if (reportTransferSnapshotHash(session) !== intent.snapshotHash) continuationUnavailable("The queued upload snapshot changed. Keep the original queued capture; no new lots were created.");
  let existing = await AuctioneerWorkItem.findOne({ cycleKey: intent.cycleKey, claimedBy: userId }).lean();
  if (existing && (String(existing._id) !== intent.successorWorkItemId || String(existing.continuationOfWorkItemId) !== String(parent._id) || existing.selectedReportType !== parent.selectedReportType)) continuationUnavailable();
  // Used successor is a navigation receipt, never permission for a blank form.
  // An editable/recreated successor needs fresh assignment and an open contract.
  if (!existing || (existing.status === "claimed" && !existing.linkedReportId)) {
    await assertAuctioneerContractSendOpen(parent.contract.id, userId, parent.contractAccessRevision);
    const currentContract = checked?.contract || await freshContinuationContract(parent, userId);
    if (intent.contract.eventId && currentContract.eventId && intent.contract.eventId !== currentContract.eventId) {
      throw new Auctioneer2ServiceError("The auction event changed. The queued capture is unchanged.", 409, "auctioneer_continuation_event_changed");
    }
  }
  if (checked) await verifyForegroundTransferDevice(checked.req);
  const currentParent = await AuctioneerWorkItem.exists({ _id: parent._id, claimedBy: userId, assignmentUserId: userId,
    selectedReportType: parent.selectedReportType, clientSubmissionId: parent.clientSubmissionId, "contract.id": parent.contract.id,
    "queuedContinuation.id": intent.id, status: { $in: ["claimed", "report_created", "sent"] } });
  if (!currentParent || !await User.exists({ _id: userId, role: "user", isVerified: true, isBlocked: { $ne: true } })) continuationUnavailable();
  // Re-read after the provider/device calls; normal upload progress is allowed.
  session = await continuationSession(await AuctioneerWorkItem.findById(parent._id).select("+queuedContinuation").lean(), userId, intent.sessionId);
  if (reportTransferSnapshotHash(session) !== intent.snapshotHash) continuationUnavailable();
  if (session.continuationFreeze) {
    if (session.continuationFreeze.reservationId !== intent.id || session.continuationFreeze.snapshotHash !== intent.snapshotHash) continuationUnavailable();
  } else {
    await lease.assertOwned();
    const frozen = await ReportUploadSession.updateOne({ _id: session._id, user: userId, updatedAt: (session as any).updatedAt,
      cleanupStartedAt: { $exists: false }, continuationFreeze: { $exists: false } },
    { $set: { continuationFreeze: { reservationId: intent.id, workItemId: String(parent._id), snapshotHash: intent.snapshotHash } } });
    if (frozen.matchedCount !== 1) throw new Auctioneer2ServiceError("Upload progress changed while reserving. Retry this same next-lot request.", 409, "auctioneer_upload_continuation_pending");
  }
  await lease.assertOwned();
  const result = existing ? { created: false, setup: await getAuctioneerWorkItemSetup(String(existing._id), userId) }
    : await createContinuationChild(parent, intent.contract, intent.cycleKey, userId);
  await AuctioneerWorkItem.updateOne({ _id: parent._id, "queuedContinuation.id": intent.id }, { $set: { "queuedContinuation.state": "reserved" } });
  return { ...result, reservation: { id: intent.id, status: "reserved" as const, ownerId: userId,
    parentWorkItemId: String(parent._id), parentSessionId: intent.sessionId, parentClientSubmissionId: parent.clientSubmissionId,
    parentCaptureId: intent.captureId, successorWorkItemId: intent.successorWorkItemId } };
}

export async function continueQueuedAuctioneerUpload(workItemId: string, req: AuthRequest) {
  const userId = String(req.userId || ""), input = req.body;
  if (!isRecord(input) || Object.keys(input).some(key => key !== "sessionId") || typeof input.sessionId !== "string" || !Types.ObjectId.isValid(input.sessionId)) {
    throw new Auctioneer2ServiceError("Provide the exact queued upload sessionId only.", 400, "invalid_upload_continuation_request");
  }
  const sessionId = input.sessionId;
  const device = await verifyForegroundTransferDevice(req);
  const parent = Types.ObjectId.isValid(workItemId) ? await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).lean() : null;
  if (!parent) throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  refuseAppraisalContinuation(parent);
  return withAuctioneerContractOperation(parent.contract.id, userId, async lease => {
    const current = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, assignmentUserId: userId,
      status: { $in: ["claimed", "report_created", "sent"] } }).select("+queuedContinuation").lean();
    if (!current) continuationUnavailable();
    if (current.queuedContinuation) {
      if (current.queuedContinuation.sessionId !== sessionId) continuationUnavailable("This parent already reserved its next capture using another upload identity.");
      // Durable receipt recovery uses current bearer/device authority, never the
      // old raw grant; pause, rotation and expiry do not invent another child.
      return materializeQueuedContinuation(current, userId, lease, { req, contract: undefined });
    }
    let session = await continuationSession(current, userId, sessionId);
    if (!await hasCurrentTransferGrant(session, device, userId)) throw new Auctioneer2ServiceError(
      "Queue this exact capture on the approved device before starting more lots.", 409, "auctioneer_upload_transfer_required");
    await assertAuctioneerContractSendOpen(current.contract.id, userId, current.contractAccessRevision);
    const contract = await freshContinuationContract(current, userId);
    const refreshedDevice = await verifyForegroundTransferDevice(req);
    const latest = await AuctioneerWorkItem.findOne({ _id: current._id, claimedBy: userId, assignmentUserId: userId,
      selectedReportType: current.selectedReportType, clientSubmissionId: current.clientSubmissionId,
      "contract.id": current.contract.id, status: { $in: ["claimed", "report_created", "sent"] } }).lean();
    if (!latest) continuationUnavailable();
    session = await continuationSession(latest, userId, sessionId);
    if (!await hasCurrentTransferGrant(session, refreshedDevice, userId)) continuationUnavailable("Upload authorization changed. Reopen the queued capture before retrying next lot.");
    const children = await AuctioneerWorkItem.find({ continuationOfWorkItemId: current._id, claimedBy: userId }).limit(2).lean();
    if (children.length > 1) continuationUnavailable("This parent has conflicting continuation history. Keep the queued capture and ask support to review it.");
    // Preserve old accepted-continuation identities even after an unused child
    // was released. A pending upload has no reportId and uses its frozen submit ID.
    const cycleKey = children[0]?.cycleKey || stableHash(session.reportId ? `continuation:${current._id}:${session.reportId}` : `upload-continuation:${current._id}:${current.clientSubmissionId}`);
    const intent = { id: stableHash(`continuation-reservation:${current._id}:${current.clientSubmissionId}`), state: "pending",
      sessionId: String(session._id), snapshotHash: reportTransferSnapshotHash(session), captureId: session.capture_id,
      deviceId: String(refreshedDevice._id), cycleKey, contract: children[0]?.contract || contract,
      successorWorkItemId: String(children[0]?._id || new Types.ObjectId(stableHash(`continuation-work-item:${cycleKey}`).slice(0, 24))), reservedAt: new Date() };
    await lease.assertOwned();
    const pinned = await AuctioneerWorkItem.findOneAndUpdate({ _id: current._id, claimedBy: userId, assignmentUserId: userId,
      clientSubmissionId: current.clientSubmissionId, queuedContinuation: { $exists: false }, status: { $in: ["claimed", "report_created", "sent"] } },
    { $set: { queuedContinuation: intent } }, { returnDocument: "after" }).select("+queuedContinuation").lean();
    if (!pinned) throw new Auctioneer2ServiceError("Another continuation is being reserved. Retry this same request.", 409, "auctioneer_upload_continuation_pending");
    return materializeQueuedContinuation(pinned, userId, lease, { req, contract });
  });
}

async function rejectMissingOwnedWorkItem(workItemId: string, userId: string): Promise<never> {
  const handedOver = await findAuctioneerHandOverAwayFrom(userId, { workItemId });
  if (handedOver) {
    throw new Auctioneer2ServiceError(auctioneerLotReassignedMessage(handedOver.toUserName, handedOver.subject), 409, AUCTIONEER_LOT_REASSIGNED);
  }
  throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
}

export async function getAuctioneerWorkItemSetup(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  }
  const workItem = await AuctioneerWorkItem.findOne({
    _id: workItemId,
    claimedBy: userId,
  }).lean();
  if (!workItem) {
    return rejectMissingOwnedWorkItem(workItemId, userId);
  }
  if (workItem.kind === SALVAGE_APPRAISAL_KIND) {
    // Asset appraisals resume interrupted uploads through the Asset workflow.
    const hasLinkedAsset = workItem.selectedReportType === "asset"
      && workItem.status === "report_created"
      && Boolean(workItem.linkedReportId);
    return salvageAppraisalSetup(workItem, {
      canResumeUpload: hasLinkedAsset && await canResumeAuctioneerUpload(workItem),
    });
  }
  // Owner 2026-10-28: read afresh on every open, because the office may have
  // ticked "Several lots" since the work item was created.
  await recoverContinuationScheduleA(workItem);
  const scheduleAChoices = await refreshScheduleAChoices(workItem);
  const uncountedLots = acceptsUncountedLots(workItem);
  return {
    workItemId: String(workItem._id),
    cycleKey: workItem.cycleKey,
    kind: workItem.kind,
    reportType: workItem.selectedReportType,
    clientSubmissionId: workItem.clientSubmissionId,
    status: workItem.status,
    reportId: workItem.linkedReportId ? String(workItem.linkedReportId) : null,
    /*
       Owner 2026-10-28: no lot on a Schedule A contract is sent until the
       appraiser has chosen its Schedule A item. True for this contract's
       lines-free work ("Create Lot & Continue", Re-Open); every lot the form
       submits then carries schedule_a_parent_lot_id = one choice's
       parentLotId. Both fields are always present so a client can rely on them.
    */
    requiresScheduleAItem: requiresScheduleAItem(workItem),
    scheduleAChoices: requiresScheduleAItem(workItem)
      ? scheduleAChoices.map(({ lineId, title, parentLotId }) => ({ lineId, title, parentLotId }))
      : [],
    // An assigned lot on an "Unknown Number of Lots" contract: its form may
    // add lots (acceptsUncountedLots). Only ever true.
    ...(uncountedLots ? { unknownNumberOfLots: true } : {}),
    /*
       Owner 2026-10-28: present only for a Proposal worked from its list. The
       user's listed items, each with the source key its lot carries and its
       state; the form seeds one lot per "outstanding" item, may add items
       that were not listed, and returns an item as not found through
       POST /work-items/:id/proposal-items/not-found. A client that does not
       know this field sees an ordinary lots-free work item, whose lots can
       only come back as items that were not listed — never against the
       wrong listed item.
    */
    ...(isProposalListWorkItem(workItem)
      ? { proposalList: { items: await proposalListSetup(workItem, userId) } }
      : {}),
    canResumeUpload: workItem.status === "report_created" && Boolean(workItem.linkedReportId)
      ? await canResumeAuctioneerUpload(workItem) : false,
    ...(workItem.continuationOfWorkItemId
      ? { continuationOfWorkItemId: String(workItem.continuationOfWorkItemId) }
      : {}),
    contract: {
      id: workItem.contract.id,
      contractNo: workItem.contract.contractNo,
      ...(workItem.contract.customerName
        ? { customerName: workItem.contract.customerName }
        : {}),
      ...(workItem.contract.description ? { description: workItem.contract.description } : {}),
      ...savedContractContactNames(workItem),
      ...(workItem.contract.eventId ? { eventId: workItem.contract.eventId } : {}),
      ...(workItem.contract.eventTitle ? { eventTitle: workItem.contract.eventTitle } : {}),
      ...(workItem.contract.eventDate ? { eventDate: workItem.contract.eventDate } : {}),
      ...(workItem.contract.location ? { location: workItem.contract.location } : {}),
      // Items claimed before the currency was saved still carry it in their
      // raw contract copy, when Auctioneer 2.0 sent one.
      ...(savedContractCurrency(workItem) ? { currency: savedContractCurrency(workItem) } : {}),
      ...(workItem.contract.categories
        ? { categories: workItem.contract.categories }
        : {}),
    },
    lots: workItem.snapshot.lots.map((lot) => ({
      sourceKey: lot.sourceKey,
      ...(lot.lotId ? { lotId: lot.lotId } : {}),
      ...(lot.submissionId ? { submissionId: lot.submissionId } : {}),
      ...(lot.lotNumber !== undefined ? { lotNumber: lot.lotNumber } : {}),
      ...(lot.title ? { title: lot.title } : {}),
      ...(lot.description ? { description: lot.description } : {}),
      ...(lot.details ? { details: lot.details } : {}),
      ...(lot.categories ? { categories: lot.categories } : {}),
      ...(lot.serialNumber ? { serialNumber: lot.serialNumber } : {}),
      ...(lot.make ? { make: lot.make } : {}),
      ...(lot.model ? { model: lot.model } : {}),
      ...(lot.year !== undefined ? { year: lot.year } : {}),
      ...(lot.conditionReport ? { conditionReport: lot.conditionReport } : {}),
      ...(lot.scheduleALineId ? { scheduleALineId: lot.scheduleALineId } : {}),
      // Always a boolean: snapshots taken before 2026-10-28 have no value,
      // which means not ticked. An unknown number of lots needs no tick; the
      // saved lot keeps its own, which the reconnect and send checks read.
      severalLots: uncountedLots || lot.severalLots === true,
      ...(lot.scheduleAItemTitle ? { scheduleAItemTitle: lot.scheduleAItemTitle } : {}),
      ...(lot.services?.length
        ? {
            services: lot.services
              .map((service) =>
                textValue(service, [
                  "name",
                  "title",
                  "serviceName",
                  "service_name",
                  "code",
                ])
              )
              .filter((service): service is string => Boolean(service)),
          }
        : {}),
      ...(lot.sourcePhotos?.length
        ? { sourcePhotoCount: lot.sourcePhotos.length }
        : {}),
    })),
  };
}

export async function releaseAuctioneerClaim(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  }
  const released = await AuctioneerWorkItem.findOneAndDelete({
    _id: workItemId,
    claimedBy: userId,
    status: "claimed",
    linkedReportId: { $exists: false },
    queuedContinuation: { $exists: false },
  });
  if (!released) {
    const exists = await AuctioneerWorkItem.exists({ _id: workItemId, claimedBy: userId });
    throw new Auctioneer2ServiceError(
      exists
        ? "A claim cannot be released after its report has been created."
        : "Work item not found.",
      exists ? 409 : 404,
      exists ? "auctioneer_claim_locked" : "work_item_not_found"
    );
  }
  clearAuctioneer2IncomingCache(userId);
  return { released: true as const, workItemId };
}

/**
 * Takes a report whose lot was deleted in Auctioneer out of its person's
 * Incoming (auctioneerRemovedLotService.ts). The report and its photos stay in
 * Reports, and nothing in Auctioneer changes. If the office pushes the lot
 * again, the report comes back to Incoming for the new one.
 */
export async function removeDeletedLotFromIncoming(workItemId: string, userId: string) {
  const work = Types.ObjectId.isValid(workItemId)
    ? await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId, linkedReportId: { $exists: true } })
      .select("status updatedAt delivery.status delivery.lots").lean()
    : null;
  if (!work) throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  if (work.status !== "abandoned") {
    // Only as it was read: a report moved to a lot pushed again meanwhile stays.
    const removed = work.status === "report_created" && onlyRemovedLotsLeft(work) && (await AuctioneerWorkItem.updateOne(
      { _id: work._id, claimedBy: userId, status: "report_created", "delivery.status": "failed", updatedAt: work.updatedAt },
      { $set: { status: "abandoned" }, $unset: { activeContractKey: 1 } }
    )).modifiedCount === 1;
    if (!removed) {
      throw new Auctioneer2ServiceError("This lot can still be sent. Refresh Incoming to see it.", 409, "auctioneer_lot_not_removed");
    }
    clearAuctioneer2IncomingCache(userId);
  }
  return getAuctioneerDeliverySummary(workItemId, userId);
}

export async function resolveAuctioneerWorkItemForSubmission(input: {
  workItemId: string;
  userId: string;
  reportType: AuctioneerReportType;
}) {
  if (!Types.ObjectId.isValid(input.workItemId)) {
    throw new Auctioneer2ServiceError("Work item not found.", 404, "work_item_not_found");
  }
  const workItem = await AuctioneerWorkItem.findOne({
    _id: input.workItemId,
    claimedBy: input.userId,
  });
  if (!workItem) {
    return rejectMissingOwnedWorkItem(input.workItemId, input.userId);
  }
  if (workItem.selectedReportType !== input.reportType) {
    throw new Auctioneer2ServiceError(
      "This work item is linked to a different report type.",
      409,
      "auctioneer_report_type_mismatch"
    );
  }
  if (workItem.status !== "claimed" && workItem.status !== "report_created") {
    throw new Auctioneer2ServiceError(
      "This work item is no longer available for report creation.",
      409,
      "auctioneer_work_item_closed"
    );
  }
  return workItem;
}

export async function linkAuctioneerWorkItemToReport(input: {
  workItemId: string;
  userId: string;
  reportType: AuctioneerReportType;
  reportId: string;
}) {
  if (!Types.ObjectId.isValid(input.reportId)) {
    throw new Auctioneer2ServiceError("The linked report is invalid.", 400, "invalid_report_id");
  }
  const workItem = await resolveAuctioneerWorkItemForSubmission(input);
  if (workItem.linkedReportId) {
    if (String(workItem.linkedReportId) !== input.reportId) {
      throw new Auctioneer2ServiceError(
        "This incoming contract already has a report.",
        409,
        "auctioneer_report_already_linked"
      );
    }
    return workItem;
  }
  // Linking is compare-and-set: only the still-claimed, unlinked row can transition.
  // Reading the winner makes an exact client retry idempotent after a lost response.
  const linked = await AuctioneerWorkItem.findOneAndUpdate(
    {
      _id: workItem._id,
      claimedBy: input.userId,
      selectedReportType: input.reportType,
      linkedReportId: { $exists: false },
      status: "claimed",
    },
    {
      $set: {
        linkedReportId: new Types.ObjectId(input.reportId),
        linkedReportModel: input.reportType === "asset" ? "AssetReport" : input.reportType === "salvage" ? "SalvageReport" : "LotListing",
        status: "report_created",
      },
    },
    { returnDocument: "after" }
  );
  if (linked) return linked;
  const winner = await AuctioneerWorkItem.findById(workItem._id);
  if (winner?.linkedReportId && String(winner.linkedReportId) === input.reportId) return winner;
  throw new Auctioneer2ServiceError(
    "This incoming contract already has a report.",
    409,
    "auctioneer_report_already_linked"
  );
}

async function loadLinkedReport(workItem: {
  linkedReportId?: Types.ObjectId;
  selectedReportType: AuctioneerReportType;
}) {
  if (!workItem.linkedReportId) return null;
  // A Salvage report is never a lot delivery; its user sends it as one PDF from Incoming.
  if (workItem.selectedReportType === "salvage") return null;
  return workItem.selectedReportType === "asset"
    ? AssetReport.findById(workItem.linkedReportId).select("+youtube_submission").lean()
    : LotListing.findById(workItem.linkedReportId).select("+youtube_submission").lean();
}

function linkedReportEligibility(
  reportType: AuctioneerReportType,
  report: Record<string, any> | null
) {
  if (!report) {
    return {
      eligible: false,
      reportStatus: null,
      releaseStatus: null,
      filesReady: false,
    };
  }
  const profile = reportType === "asset" ? "asset" : "lotListing";
  const generation = resolveReportGenerationStateForProfile(
    profile,
    report,
    report.preview_files,
    report.files
  );
  // Older artifact URLs can remain during a failed or active regeneration.
  // They must not admit a delivery the worker's current-generation guard rejects.
  const filesReady = generation.files_ready && generation.generation_state === "ready";
  const reportStatus = String(report.status || "");
  const releaseStatus = String(report.release_status || "");
  const hasRequiredAssetApproval =
    reportStatus === "approved" && releaseStatus === "released";
  return {
    eligible:
      filesReady &&
      (reportType === "lotListing" || hasRequiredAssetApproval),
    reportStatus,
    releaseStatus,
    filesReady,
  };
}

function effectiveDeliveryState(
  workItem: Pick<IAuctioneerWorkItem, "delivery">,
  eligible: boolean
) {
  const stored = workItem.delivery?.status || "not_ready";
  if (stored === "not_ready" || stored === "ready") return eligible ? "ready" : "not_ready";
  return stored;
}

/*
   CLOSE MY PART GOES ON THE LAST REPORT (owner 2026-12-17). One person may
   have several reports on one contract. They send them in any order, and no
   send waits for or blocks another. Closing a part stops any further send on
   that contract, so the close (the box on a send, and Close my part on a sent
   report) is offered only once every other report of theirs on the contract,
   in the same opening, is in Auctioneer. Until then the summary names those
   reports' lot numbers so the screen can say why. A deleted report no longer
   counts. A failed send that was set to close keeps that choice: a retry must
   keep its original settings.
*/
type UnsentReportsOnContract = { count: number; lotNumbers: string[] };
type DeliveryCandidate = { workItem: any; report: Record<string, any> | null };

function reportLotNumbers(report: Record<string, any> | null): string[] {
  const lots = Array.isArray(report?.preview_data?.lots) ? report!.preview_data.lots : Array.isArray(report?.lots) ? report!.lots : [];
  return lots.map((lot: any) => {
    const value = lot?.lot_number ?? lot?.lotNumber;
    return typeof value === "string" ? value.trim() : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  }).filter(Boolean);
}

function unsentReportsBesides(
  workItem: any,
  revisionOf: (item: any) => unknown,
  candidates: ReadonlyArray<DeliveryCandidate>
): UnsentReportsOnContract {
  const opening = String(revisionOf(workItem) ?? "");
  const unsent = candidates.filter(({ workItem: other, report }) =>
    String(other._id) !== String(workItem._id) &&
    other.contract?.id === workItem.contract?.id &&
    String(revisionOf(other) ?? "") === opening &&
    other.status !== "abandoned" &&
    // Its lot was deleted, so it cannot be sent and holds nothing up.
    !onlyRemovedLotsLeft(other) &&
    other.delivery?.status !== "sent" &&
    Boolean(report));
  const lotNumbers = [...new Set(unsent.flatMap(({ report }) => reportLotNumbers(report)))];
  return { count: unsent.length, lotNumbers };
}

/** The user's other linked reports on this work item's contract (not Salvage), with their reports. */
async function otherDeliveriesOnContract(workItem: any, userId: string): Promise<DeliveryCandidate[]> {
  const others = await AuctioneerWorkItem.find({
    _id: { $ne: workItem._id },
    claimedBy: userId,
    "contract.id": workItem.contract.id,
    linkedReportId: { $exists: true },
    selectedReportType: { $ne: "salvage" },
    kind: { $ne: SALVAGE_APPRAISAL_KIND },
    status: { $ne: "abandoned" },
    "delivery.status": { $ne: "sent" },
  }).lean();
  const reports = await Promise.all(others.map((other) => loadLinkedReport(other)));
  return others.map((other, index) => ({ workItem: other, report: reports[index] as Record<string, any> | null }));
}

/**
 * What went differently so a send could go through (A SEND GOES THROUGH,
 * auctioneer2DeliveryService.ts, owner 2026-12-19), in words for the person
 * who sent it. Lots are named by the report's lot number where it has one.
 */
export function deliveryNotes(workItem: IAuctioneerWorkItem | any): string[] {
  const notes: string[] = [];
  const reportLots = Array.isArray(workItem.delivery?.manifest?.previewData?.lots)
    ? workItem.delivery.manifest.previewData.lots : [];
  const lots = Array.isArray(workItem.delivery?.lots) ? workItem.delivery.lots : [];
  lots.forEach((checkpoint: any, index: number) => {
    const reportNumber = String(reportLots[index]?.lot_number ?? "").trim();
    const name = reportNumber ? `Lot ${reportNumber}` : lots.length > 1 ? `Lot ${index + 1} of this report` : "The lot";
    const requested = String(checkpoint?.lotNumberKept?.requested ?? "").trim();
    if (requested) {
      notes.push(`Lot number ${requested} is already used by another lot in Auctioneer, so this lot went in under Auctioneer's own number. Ask the office if it should be renumbered.`);
    }
    if (checkpoint?.videoSkipped?.reason) {
      notes.push(`${name} went without its video. ${String(checkpoint.videoSkipped.reason).trim()}`);
    }
    const finishedThere = String(checkpoint?.finishedInAuctioneer?.status ?? "").trim();
    if (finishedThere) {
      const photos = workItem.delivery.manifest?.photoUrlsByLot?.[index];
      const hadPhotos = !Array.isArray(photos) || photos.length > 0;
      notes.push(finishedInAuctioneerNote(name, finishedThere, hadPhotos && !checkpoint.photosUploadedAt));
    }
  });
  const leftOpen = workItem.delivery?.closeLeftOpen;
  if (leftOpen?.reason && !workItem.delivery?.contractClose && !workItem.delivery?.contractCompletedAt) {
    notes.push(`Your part of the contract is still open. ${String(leftOpen.reason).trim()} Use Close my part when you're ready.`);
  }
  return [...new Set(notes)].slice(0, 10);
}

/**
 * `captureState` is the contract's capture state for the work item's user, when
 * read: a never-sent capture from an earlier opening then reports the current
 * opening it carries into on send (reportedCaptureRevision). `unsentReports`,
 * when read, holds back the close until the user's other reports on the
 * contract are in (CLOSE MY PART GOES ON THE LAST REPORT).
 */
function publicDeliverySummary(
  workItem: IAuctioneerWorkItem | any,
  report: Record<string, any> | null,
  captureState?: { status?: string | null; accessRevision?: string | number | null } | null,
  unsentReports?: UnsentReportsOnContract
) {
  const accessRevision = captureState === undefined
    ? workItem.contractAccessRevision
    : reportedCaptureRevision(workItem, captureState);
  const readiness = linkedReportEligibility(workItem.selectedReportType, report);
  const state = effectiveDeliveryState(workItem, readiness.eligible);
  const lotRemoved = onlyRemovedLotsLeft(workItem);
  const closeWaitsForOtherReports = Boolean(unsentReports?.count) &&
    !(state === "failed" && workItem.delivery?.completeContract === true);
  /*
     What "complete the contract" means for this delivery. Assigned work closes
     the user's OWN part — Auctioneer completes the contract once every
     assigned user has closed theirs — so the client words the choice that way.
     Only older, unassigned work still closes the contract itself.
  */
  const contractCompletionScope: "user" | "contract" = workItem.assignmentUserId
    ? "user"
    : "contract";
  const contractClose = workItem.delivery?.contractClose;
  const proposalList = isProposalListWorkItem(workItem);
  const proposalReturn = workItem.delivery?.proposalReturn;
  return {
    workItemId: String(workItem._id),
    reportId: workItem.linkedReportId ? String(workItem.linkedReportId) : null,
    reportModel: workItem.linkedReportModel || null,
    reportType: workItem.selectedReportType,
    // Needed by "Close my part of this contract", which is contract-scoped.
    contractId: workItem.contract.id,
    ...(accessRevision !== undefined && accessRevision !== null ? { accessRevision } : {}),
    contractNo: workItem.contract.contractNo,
    state,
    canSend:
      readiness.eligible && !lotRemoved && (state === "ready" || state === "failed"),
    // The report's lot was deleted in Auctioneer (auctioneerRemovedLotService.ts):
    // whether it is still in Incoming, or the office has pushed it again.
    ...(lotRemoved ? { lotRemoved: { inIncoming: Boolean(workItem.activeContractKey) } } : {}),
    ...(waitsToBeSentAgain(workItem) ? { lotPushedAgain: true } : {}),
    reportStatus: readiness.reportStatus,
    releaseStatus: readiness.releaseStatus,
    filesReady: readiness.filesReady,
    destination: workItem.delivery?.destination || null,
    opTaskDescription: workItem.delivery?.opTaskDescription || null,
    // A Proposal list leaves the queue by itself once every listed item is
    // back (owner 2026-10-28); nobody closes it, so the choice is not offered.
    canCompleteContract: !proposalList && !closeWaitsForOtherReports,
    ...(closeWaitsForOtherReports && !proposalList ? {
      closeAfterOtherReports: { count: unsentReports!.count, lotNumbers: unsentReports!.lotNumbers.slice(0, 5) },
    } : {}),
    ...(proposalList ? { proposalList: true } : {}),
    ...(proposalReturn ? {
      proposalReturn: {
        returnedAt: proposalReturn.returnedAt,
        itemCount: proposalReturn.itemCount,
        remainsInAssetInsight: proposalReturn.remainsInAssetInsight,
      },
    } : proposalList ? { proposalReturn: null } : {}),
    contractCompletionScope,
    completeContract: Boolean(workItem.delivery?.completeContract),
    // Set once Auctioneer confirmed the close: this user's part for assigned
    // work, the contract itself for unassigned work.
    contractClosedAt:
      contractClose?.closedAt || workItem.delivery?.contractCompletedAt || null,
    // Whether the WHOLE contract was complete at that moment. Unknown (null)
    // until a close is confirmed; always true for an unassigned close.
    contractTaskCompleted: contractClose
      ? contractClose.taskCompleted
      : workItem.delivery?.contractCompletedAt && contractCompletionScope === "contract"
        ? true
        : null,
    contractCloseUserStatus: contractClose?.userStatus || null,
    // A sent delivery whose Close my part could not be done yet (A SEND GOES
    // THROUGH, auctioneer2DeliveryService.ts); Close my part closes it later.
    partLeftOpen: state === "sent" && Boolean(workItem.delivery?.closeLeftOpen) &&
      !contractClose && !workItem.delivery?.contractCompletedAt,
    notes: state === "sent" ? deliveryNotes(workItem) : [],
    attempts: Number(workItem.delivery?.attempts || 0),
    queuedAt: workItem.delivery?.queuedAt || null,
    completedAt: workItem.delivery?.completedAt || null,
    sentAt: workItem.delivery?.completedAt || null,
    updatedAt: workItem.updatedAt || null,
    error:
      state === "failed" || state === "needs_reconciliation"
        ? workItem.delivery?.lastError || null
        : null,
    // A send waiting to try again by itself after Auctioneer 2.0 did not
    // answer in time (A SEND TRIES AGAIN BY ITSELF, auctioneer2DeliveryError.ts).
    ...(state === "queued" && workItem.delivery?.retryAt
      ? { retryAt: workItem.delivery.retryAt, retryReason: workItem.delivery?.lastError || null }
      : {}),
    reconciliation:
      state === "needs_reconciliation"
        ? {
            sourceKey: workItem.delivery?.reconciliation?.sourceKey || null,
            reason: workItem.delivery?.reconciliation?.reason || null,
          }
        : null,
  };
}

export async function listAuctioneerDeliveries(userId: string) {
  const workItems = await AuctioneerWorkItem.find({
    claimedBy: userId,
    linkedReportId: { $exists: true },
    // An Appraisal's report goes back as one PDF, sent from Incoming once
    // approved and released (owner 2026-12-05), whatever its report type.
    selectedReportType: { $ne: "salvage" },
    kind: { $ne: SALVAGE_APPRAISAL_KIND },
  })
    .sort({ updatedAt: -1 })
    .lean();
  const [reports, states] = await Promise.all([
    Promise.all(workItems.map((workItem) => loadLinkedReport(workItem))),
    getAuctioneerContractCaptureStates(workItems.map((workItem) => ({ contractId: workItem.contract.id, userId }))),
  ]);
  const stateOf = (item: any) => states.get(auctioneerContractStateId(item.contract.id, userId)) ?? null;
  const openingOf = (item: any) => reportedCaptureRevision(item, stateOf(item));
  const candidates = workItems.map((workItem, index) => ({ workItem, report: reports[index] as Record<string, any> | null }));
  return workItems.map((workItem, index) =>
    publicDeliverySummary(
      workItem,
      reports[index] as Record<string, any> | null,
      stateOf(workItem),
      unsentReportsBesides(workItem, openingOf, candidates)
    )
  );
}

export async function getAuctioneerDeliverySummary(workItemId: string, userId: string) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  const workItem = await AuctioneerWorkItem.findOne({
    _id: workItemId,
    claimedBy: userId,
  });
  if (!workItem || !workItem.linkedReportId || workItem.selectedReportType === "salvage" || workItem.kind === SALVAGE_APPRAISAL_KIND) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  const [report, captureState, others] = await Promise.all([
    loadLinkedReport(workItem) as Promise<Record<string, any> | null>,
    getAuctioneerContractCaptureState(workItem.contract.id, userId),
    otherDeliveriesOnContract(workItem, userId),
  ]);
  const openingOf = (item: any) => reportedCaptureRevision(item, captureState ?? null);
  return publicDeliverySummary(workItem, report, captureState ?? null, unsentReportsBesides(workItem, openingOf, others));
}

function validateDestination(
  destination: unknown,
  opTaskDescription: unknown
): { destination: AuctioneerDeliveryDestination; opTaskDescription?: string } {
  if (destination !== "LottingBoard" && destination !== "OpToDoBoard") {
    throw new Auctioneer2ServiceError(
      "Destination must be LottingBoard or OpToDoBoard.",
      400,
      "invalid_destination"
    );
  }
  const note = typeof opTaskDescription === "string" ? opTaskDescription.trim() : "";
  if (destination === "OpToDoBoard" && !note) {
    throw new Auctioneer2ServiceError(
      "A note is required for OpToDoBoard.",
      400,
      "op_task_description_required"
    );
  }
  if (note.length > 2_000) {
    throw new Auctioneer2ServiceError(
      "The OpToDoBoard note cannot exceed 2,000 characters.",
      400,
      "op_task_description_too_long"
    );
  }
  return {
    destination,
    ...(note ? { opTaskDescription: note } : {}),
  };
}

export async function queueAuctioneerDelivery(
  workItemId: string,
  userId: string,
  input: {
    destination: unknown;
    opTaskDescription?: unknown;
    completeContract?: unknown;
  },
  recoverySend?: RecoverySend,
) {
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  const work = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId }).select("contract.id selectedReportType kind").lean();
  if (!work) throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  // Auctioneer takes no lots for an Appraisal (SALVAGE_APPRAISAL_NO_LOTS).
  if (work.selectedReportType === "salvage" || work.kind === SALVAGE_APPRAISAL_KIND) {
    throw new Auctioneer2ServiceError(
      "Send an Appraisal's report from Incoming once it is approved and released. It goes back to Auctioneer 2.0 as one PDF.",
      409,
      "auctioneer_salvage_returns_on_approval"
    );
  }
  return withAuctioneerContractOperation(work.contract.id, userId, (lease) =>
    queueAuctioneerDeliveryLocked(workItemId, userId, input, lease, recoverySend));
}

async function queueAuctioneerDeliveryLocked(
  workItemId: string,
  userId: string,
  input: { destination: unknown; opTaskDescription?: unknown; completeContract?: unknown },
  lease: ReportSubmissionAdmissionLease,
  recoverySend?: RecoverySend,
) {
  const requested = validateDestination(input.destination, input.opTaskDescription);
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  let initial = await AuctioneerWorkItem.findOne({
    _id: workItemId,
    claimedBy: userId,
  });
  if (!initial || !initial.linkedReportId) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  if (recoverySend && (!initial.reportRecovery || recoverySend.reportId !== String(initial.linkedReportId)
    || recoverySend.reportType !== initial.selectedReportType || input.completeContract !== false
    || !["not_ready", "ready"].includes(initial.delivery.status))) {
    throw new Auctioneer2ServiceError("Review the current delivery status first.", 409, "auctioneer_recovery_changed");
  }
  /*
     Assigned work may now ask to close the contract: the worker closes only
     the assigned user's own part, by name, and Auctioneer completes the
     contract once every assigned user has closed theirs. What is still refused
     is closing on somebody else's behalf — work whose assignment names a user
     other than the one sending it.
  */
  /*
     Owner 2026-10-28: a Proposal worked from its list is never closed from
     Asset Insight. Auctioneer takes it out of the queue once every listed item
     is returned or not found; a close by one user would end the others' work.
  */
  if (input.completeContract === true && isProposalListWorkItem(initial)) {
    throw new Auctioneer2ServiceError(
      "A Proposal list leaves Asset Insight by itself once every listed item is returned or marked not found. Send without closing the contract.",
      409,
      "auctioneer_proposal_list_no_close"
    );
  }
  if (
    input.completeContract === true &&
    initial.assignmentUserId &&
    String(initial.assignmentUserId) !== userId
  ) {
    throw new Auctioneer2ServiceError(
      "Only the user assigned to this work can close their part of the contract.",
      409,
      "auctioneer_contract_completion_not_allowed"
    );
  }
  if (["queued", "sending", "sent"].includes(initial.delivery.status)) {
    const existingReport = (await loadLinkedReport(initial)) as Record<string, any> | null;
    return publicDeliverySummary(initial, existingReport);
  }
  if (initial.delivery.status === "needs_reconciliation") {
    throw new Auctioneer2ServiceError(
      "This delivery must be reconciled before it can be retried.",
      409,
      "delivery_needs_reconciliation"
    );
  }
  if (onlyRemovedLotsLeft(initial)) {
    throw new Auctioneer2ServiceError(String(initial.delivery.lastError), 409, LOT_REMOVED_CODE);
  }
  // A Proposal shared by several people goes back once, as the Originator's
  // merged report (owner 2026-12-11).
  await assertSharedProposalSendAllowed(initial, userId);
  // A capture made before the contract was re-opened, and never sent, moves
  // into the current opening here instead of being refused (owner,
  // 2026-10-29; carryUnsentCaptureIntoCurrentOpening). Read back so every
  // check below, and the delivery itself, sees the opening it now belongs to.
  if (!initial.reportRecovery && await carryUnsentCaptureIntoCurrentOpening(initial, userId)) {
    initial = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId });
    if (!initial || !initial.linkedReportId) {
      throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
    }
  }
  const retryingCloseOnly = initial.delivery.status === "failed" &&
    initial.delivery.completeContract === true && initial.delivery.lots.length > 0 &&
    initial.delivery.lots.every((lot) => lot.status === "sent");
  await assertAuctioneerContractCaptureRevision(initial.contract.id, userId, initial.contractAccessRevision);
  if (!retryingCloseOnly) await assertAuctioneerContractSendOpen(initial.contract.id, userId, initial.contractAccessRevision);
  const report = (await loadLinkedReport(initial)) as Record<string, any> | null;
  const readiness = linkedReportEligibility(initial.selectedReportType, report);
  if (!readiness.eligible) {
    throw new Auctioneer2ServiceError(
      initial.selectedReportType === "asset"
        ? "The Asset Listing must be approved, released, and have all required files before sending."
        : "The Lot Listing must have all required generated files before sending.",
      409,
      "delivery_not_ready"
    );
  }

  // A failed delivery resumes against its original immutable manifest. Rebuilding from
  // a newly edited report would invalidate already-persisted upstream checkpoints.
  const savedManifest = isRecord(initial.delivery.manifest)
    ? initial.delivery.manifest
    : null;
  const resumesCheckpoints =
    initial.delivery.status === "failed" && Boolean(savedManifest);
  const validated = resumesCheckpoints
    ? validateDestination(
        savedManifest?.destination || initial.delivery.destination,
        savedManifest?.opTaskDescription ||
          initial.delivery.opTaskDescription
      )
    : requested;
  const completeContract = resumesCheckpoints
    ? savedManifest?.completeContract === true ||
      initial.delivery.completeContract === true
    : input.completeContract === true;
  if (
    resumesCheckpoints &&
    (requested.destination !== validated.destination ||
      (requested.opTaskDescription || "") !==
        (validated.opTaskDescription || "") ||
      input.completeContract === true !== completeContract)
  ) {
    throw new Auctioneer2ServiceError(
      "A retry must use the original delivery settings so completed lot checkpoints remain consistent.",
      409,
      "delivery_retry_settings_locked"
    );
  }
  const previewData = report?.preview_data || {
    lots: Array.isArray(report?.lots) ? report.lots : [],
    contract_no: report?.contract_no,
    location: report?.location,
  };
  const imageUrls = firstReportImageManifest(previewData.imageUrls, previewData.image_urls, report?.imageUrls, report?.image_urls);
  const resolvePhotos = createLotPhotoResolver(imageUrls, previewData.deleted_image_indexes, previewData.deleted_image_urls);
  const manifest = resumesCheckpoints
    ? withCorrectedLotNumbers({
        ...savedManifest!,
        completeContract,
      }, initial.delivery.lots as any, previewData.lots)
    : {
        workItemId,
        reportId: String(initial.linkedReportId),
        reportType: initial.selectedReportType,
        reportUpdatedAt: report?.updatedAt || null,
        previewData,
        photoOrderVersion: 2,
        photoUrlsByLot: (Array.isArray(previewData.lots) ? previewData.lots : []).map((lot: any) => resolvePhotos(lot).map((photo) => photo.url)),
        videoOrderVersion: 1,
        // queueAuctioneerDelivery refused a Salvage Appraisal before this point.
        ...await buildAuctioneerVideoManifest(report, initial.selectedReportType as AuctioneerLotReportType, Array.isArray(previewData.lots) ? previewData.lots : []),
        destination: validated.destination,
        opTaskDescription: validated.opTaskDescription || "",
        completeContract,
      };
  /*
     Owner 2026-10-28: no lot on a Schedule A contract is sent until it names
     its Schedule A item. Refuse here so Send fails at once with something the
     appraiser can act on, instead of in the background job after other lots
     were created. The check reads the lots this delivery will actually send
     (a resumed delivery's frozen manifest) and skips any a failed attempt
     already created in Auctioneer, since those are never submitted again.
  */
  const lotsToSend = isRecord((manifest as any).previewData) && Array.isArray((manifest as any).previewData.lots)
    ? (manifest as any).previewData.lots
    : Array.isArray(previewData.lots) ? previewData.lots : [];
  const checkpoints = resumesCheckpoints ? initial.delivery.lots || [] : [];
  if (!retryingCloseOnly) await recoverContinuationScheduleA(initial);
  // A rejected legacy create can predate the parent picker. Accept only an
  // explicit link on the same approved lot; retain the frozen photos, values,
  // destination and all other fields. Never change an accepted or uncertain lot.
  let repairedParent = false;
  if (resumesCheckpoints && initial.scheduleAConfirmed && Array.isArray(previewData.lots) &&
      !initial.delivery.reconciliation?.required) {
    const missing = lotsToSend.filter((lot: any) => !scheduleAParentLotId(lot));
    const replacements = new Map<string, string>();
    for (const lot of missing) {
      const key = lot.auctioneer_source_key;
      if (!key || !lot.lot_id || lotsToSend.filter((l: any) => l.auctioneer_source_key === key).length !== 1) continue;
      const check = checkpoints.find(cp => cp.sourceKey === key);
      // Until 2026-12-17 Auctioneer's refusal reached here only as "status 409";
      // since then it reads as its SCHEDULE_A_ITEM_REQUIRED explanation.
      if (!check || check.status !== "failed" || check.step !== "pending" || check.createdLotId || check.createdSubmissionId ||
          (check.lastError !== "Auctioneer 2.0 rejected the request with status 409." &&
            !String(check.lastError || "").startsWith("SCHEDULE_A_ITEM_REQUIRED:"))) continue;
      const matches = previewData.lots.filter((l: any) => l.auctioneer_source_key === key && l.lot_id === lot.lot_id);
      const link = matches.length === 1 ? scheduleAParentLotId(matches[0]) : "";
      if (link) replacements.set(key, link);
    }
    if (replacements.size) {
      const current = await getContractScheduleAItems(initial.contract.id);
      initial.scheduleAChoices = scheduleAChoicesFromItems(current.items);
      if (!current.hasScheduleA || [...replacements.values()].some(id => !initial.scheduleAChoices!.some(item => item.parentLotId === id))) {
        throw new Auctioneer2ServiceError(SCHEDULE_A_ITEM_REQUIRED_MESSAGE, 409, SCHEDULE_A_ITEM_REQUIRED_CODE);
      }
      for (let i = 0; i < lotsToSend.length; i++) {
        const id = replacements.get(lotsToSend[i].auctioneer_source_key);
        if (id) lotsToSend[i] = { ...lotsToSend[i], schedule_a_parent_lot_id: id };
      }
      repairedParent = true;
    }
  }
  const missesItem = () => lotsMissingScheduleAItem(initial, lotsToSend, (index) =>
    Boolean(checkpoints[index]?.createdLotId) || checkpoints[index]?.status === "sent").length > 0;
  // Before refusing, ask again: the contract may have no Schedule A after all.
  if (missesItem()) await refreshScheduleAChoices(initial);
  if (missesItem()) {
    const message = initial.scheduleAChoices?.length === 0
      ? "Auctioneer has no Schedule A item that accepts additional lots on this contract. Check the item's Several lots setting in Auctioneer before sending."
      : SCHEDULE_A_ITEM_REQUIRED_MESSAGE;
    throw new Auctioneer2ServiceError(message, 409, SCHEDULE_A_ITEM_REQUIRED_CODE);
  }
  if (initial.reportRecovery && !resumesCheckpoints) {
    const { guardRecoveredSend } = await import("./auctioneerReportRecovery.js");
    const verifiedAt = await guardRecoveredSend(workItemId, recoverySend ?? {
      reportId: String(initial.linkedReportId), reportType: initial.selectedReportType as AuctioneerLotReportType, actor: userId,
    }, recoverySend?.revision).catch(error => {
      if (recoverySend) throw error;
      throw new Auctioneer2ServiceError("Check this reconnected assignment again before sending.", 409, "auctioneer_recovery_changed");
    });
    if (verifiedAt.getTime() !== report?.updatedAt?.getTime()) {
      throw new Auctioneer2ServiceError("The report changed. Please review it again.", 409, "auctioneer_recovery_changed");
    }
  }
  const payloadHash =
    (resumesCheckpoints && !repairedParent && initial.delivery.payloadHash) ||
    stableHash(JSON.stringify(manifest));
  const queuedAt = new Date();
  // Persist queued intent before publishing the durable job. This prevents a worker from
  // observing an old manifest and gives queue failure a state that can be safely retried.
  await lease.assertOwned();
  const queued = await AuctioneerWorkItem.findOneAndUpdate(
    {
      _id: initial._id,
      claimedBy: userId,
      ...(initial.reportRecovery ? {
        linkedReportId: initial.linkedReportId, "reportRecovery.reportId": initial.linkedReportId, updatedAt: initial.updatedAt,
      } : {}),
      "delivery.status": { $in: ["not_ready", "ready", "failed"] },
    },
    {
      $set: {
        "delivery.status": "queued",
        ...(recoverySend ? {
          "reportRecovery.sendRequestedBy": recoverySend.actor, "reportRecovery.sendRequestedAt": queuedAt,
        } : {}),
        "delivery.destination": validated.destination,
        "delivery.opTaskDescription": validated.opTaskDescription,
        "delivery.completeContract": completeContract,
        "delivery.payloadHash": payloadHash,
        "delivery.manifest": manifest,
        "delivery.queuedAt": queuedAt,
        "delivery.lastError": null,
        "delivery.reconciliation.required": false,
      },
      $unset: {
        "delivery.failedAt": 1,
        "delivery.startedAt": 1,
        "delivery.completedAt": 1,
        // A send that was waiting to try again by itself starts afresh now.
        "delivery.retryAt": 1,
      },
      $inc: { "delivery.attempts": 1 },
    },
    { returnDocument: "after" }
  );
  if (!queued) {
    const winner = await AuctioneerWorkItem.findById(initial._id);
    if (!winner) {
      throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
    }
    return publicDeliverySummary(
      winner,
      (await loadLinkedReport(winner)) as Record<string, any> | null
    );
  }

  try {
    // The payload hash is part of the idempotency key: identical retries converge, while
    // a genuinely new manifest produces a distinct job identity.
    await createMongoReportJob({
      type: "auctioneer-delivery" as any,
      reportId: String(queued.linkedReportId),
      payload: { workItemId: String(queued._id) },
      idempotencyKey: `auctioneer-delivery:${queued._id}:${payloadHash}`,
      maxAttempts: 1,
      priority: 5,
    });
  } catch {
    await AuctioneerWorkItem.updateOne(
      { _id: queued._id, "delivery.status": "queued", "delivery.payloadHash": payloadHash },
      {
        $set: {
          "delivery.status": "failed",
          "delivery.failedAt": new Date(),
          "delivery.lastError": "The delivery could not be queued. Please retry.",
        },
      }
    );
    throw new Auctioneer2ServiceError(
      "The delivery could not be queued. Please retry.",
      503,
      "delivery_queue_failed"
    );
  }
  return publicDeliverySummary(queued, report);
}

export async function reconcileAuctioneerDelivery(
  workItemId: string,
  userId: string,
  input: {
    sourceKey?: unknown;
    existingLotId?: unknown;
    externalLotId?: unknown;
    confirmNoLot?: unknown;
    confirmNotCreated?: unknown;
  }
) {
  // Unknown-lot creation is the one provider action whose timeout cannot prove whether a
  // side effect occurred. Human reconciliation resolves that ambiguity before retry.
  if (!Types.ObjectId.isValid(workItemId)) {
    throw new Auctioneer2ServiceError("Delivery not found.", 404, "delivery_not_found");
  }
  const workItem = await AuctioneerWorkItem.findOne({
    _id: workItemId,
    claimedBy: userId,
  });
  if (!workItem || workItem.delivery.status !== "needs_reconciliation") {
    throw new Auctioneer2ServiceError(
      "This delivery does not require reconciliation.",
      409,
      "delivery_reconciliation_not_required"
    );
  }
  const sourceKey =
    (typeof input.sourceKey === "string" && input.sourceKey.trim()) ||
    workItem.delivery.reconciliation?.sourceKey;
  if (!sourceKey) {
    throw new Auctioneer2ServiceError(
      "A source lot is required.",
      400,
      "reconciliation_source_required"
    );
  }
  const checkpoint = workItem.delivery.lots.find((lot) => lot.sourceKey === sourceKey);
  if (!checkpoint) {
    throw new Auctioneer2ServiceError("Source lot not found.", 404, "source_lot_not_found");
  }
  const existingLotValue =
    typeof input.existingLotId === "string"
      ? input.existingLotId
      : typeof input.externalLotId === "string"
        ? input.externalLotId
        : "";
  const existingLotId = existingLotValue.trim();
  const confirmNoLot =
    input.confirmNoLot === true || input.confirmNotCreated === true;
  if (Boolean(existingLotId) === confirmNoLot) {
    throw new Auctioneer2ServiceError(
      "Provide an existing lot ID or confirm that no lot was created.",
      400,
      "invalid_reconciliation_choice"
    );
  }

  if (existingLotId) {
    const existingLot = await getLot(existingLotId);
    const contractId = textValue(existingLot, [
      "contractId",
      "contract_id",
      "contract.id",
    ]);
    if (contractId !== workItem.contract.id) {
      throw new Auctioneer2ServiceError(
        "The supplied lot does not belong to this contract.",
        400,
        "reconciliation_contract_mismatch"
      );
    }
    checkpoint.createdLotId = existingLotId;
    checkpoint.createdSubmissionId = textValue(existingLot, [
      "submissionId",
      "submission_id",
      "submissionGuid",
      "submission_guid",
    ]);
    checkpoint.status = "pending";
    checkpoint.step = "submitted";
    checkpoint.lastError = undefined;
  } else {
    checkpoint.createdLotId = undefined;
    checkpoint.createdSubmissionId = undefined;
    checkpoint.status = "pending";
    checkpoint.step = "pending";
    checkpoint.lastError = undefined;
  }
  workItem.delivery.status = "failed";
  workItem.delivery.lastError = "Reconciliation completed. Retry the delivery when ready.";
  workItem.delivery.reconciliation = {
    required: false,
    sourceKey,
    ...(existingLotId ? { existingLotId } : { confirmedNoLot: true }),
    requestedAt: workItem.delivery.reconciliation?.requestedAt,
    resolvedAt: new Date(),
  };
  workItem.markModified("delivery");
  await workItem.save();
  return publicDeliverySummary(
    workItem,
    (await loadLinkedReport(workItem)) as Record<string, any> | null
  );
}

/*
   ── CLOSE MY PART OF THIS CONTRACT, WITHOUT SENDING ANYTHING ──────────────

   A delivery can close the user's part once its lots land, but a person may
   have nothing left to send — their lots went in earlier deliveries, or
   another assigned person covered them. This closes their part directly.

   Scope: only the signed-in user, and only on a contract where they hold their
   OWN Auctioneer work (a work item claimed by them and assigned to them). The
   close always names that user, so it can never finish somebody else's part,
   and a contract they have no work on is refused before Auctioneer is asked —
   on a contract nobody was assigned per user, Auctioneer treats any close as
   closing the whole contract, so the local proof of assignment matters.

   Refused while one of their deliveries for the contract is still moving or
   stopped part-way (queued, sending, failed, awaiting reconciliation): closing
   then would mark the contract finished before those lots arrive. Finish or
   retry that delivery first — with the close box ticked, it closes the part
   itself.

   Idempotent: Auctioneer answers a repeat with the first outcome and changes
   nothing, so a double click or a retry after a lost response is harmless. The
   outcome is recorded on each of the user's work items for the contract, the
   same record a delivery's close writes, so the delivery summaries My Reports
   reads can show it.
*/
const CLOSE_BLOCKING_DELIVERY_STATES = ["queued", "sending", "failed", "needs_reconciliation"];
const CLOSE_ELIGIBLE_WORK_STATES = ["claimed", "report_created", "sent"];

export async function closeAuctioneerContractPart(contractId: unknown, userId: string, accessRevision?: unknown) {
  if (!userId || !Types.ObjectId.isValid(userId)) {
    throw new Auctioneer2ServiceError("The authenticated user is invalid.", 401, "invalid_user");
  }
  const normalizedContractId = typeof contractId === "string" ? contractId.trim() : "";
  if (!normalizedContractId || normalizedContractId.length > 200) {
    throw new Auctioneer2ServiceError(
      "You have no Auctioneer work on this contract to close.",
      404,
      "auctioneer_contract_assignment_not_found"
    );
  }
  return withAuctioneerContractOperation(normalizedContractId, userId, (lease) =>
    closeAuctioneerContractPartLocked(normalizedContractId, userId, lease, accessRevision));
}

async function closeAuctioneerContractPartLocked(normalizedContractId: string, userId: string, lease: ReportSubmissionAdmissionLease, accessRevision?: unknown) {
  const captureState = await getAuctioneerContractCaptureState(normalizedContractId, userId);
  if (captureState?.status === "reopen_pending") throw new Auctioneer2ServiceError(
    "Re-Open is awaiting confirmation. Check the same Re-Open request before closing your part.", 409, "auctioneer_contract_reopen_pending");
  if (captureState?.accessRevision !== undefined && captureState.accessRevision !== accessRevision) throw new Auctioneer2ServiceError(
    "This contract was reopened after the close action was prepared. Refresh Incoming before closing its current capture.", 409, "auctioneer_contract_capture_changed");
  await assertNoQueuedContinuationUpload(normalizedContractId, userId);
  const ownWorkFilter = {
    "contract.id": normalizedContractId,
    claimedBy: new Types.ObjectId(userId),
    assignmentUserId: new Types.ObjectId(userId),
    status: { $in: CLOSE_ELIGIBLE_WORK_STATES },
  };
  const ownWork = await AuctioneerWorkItem.find(ownWorkFilter)
    .select({ "contract.contractNo": 1, "delivery.status": 1, contractAccessRevision: 1, proposalList: 1 })
    .lean();
  // Owner 2026-10-28: on a Proposal worked from its list, Auctioneer treats a
  // close as closing the whole Proposal for every user; the list ends itself.
  if (ownWork.some((item: any) => isProposalListWorkItem(item))) {
    throw new Auctioneer2ServiceError(
      "A Proposal list leaves Asset Insight by itself once every listed item is returned or marked not found. Return your remaining items, or mark them not found.",
      409,
      "auctioneer_proposal_list_no_close"
    );
  }
  if (!ownWork.length) {
    // The same answer whether the contract exists, belongs to somebody else
    // or was never assigned: none of those is this user's to close.
    throw new Auctioneer2ServiceError(
      "You have no Auctioneer work on this contract to close.",
      404,
      "auctioneer_contract_assignment_not_found"
    );
  }
  if (ownWork.some((item: any) => (captureState?.accessRevision === undefined || item.contractAccessRevision === captureState.accessRevision) &&
      CLOSE_BLOCKING_DELIVERY_STATES.includes(String(item.delivery?.status)))) {
    throw new Auctioneer2ServiceError(
      "One of your deliveries for this contract has not finished. Let it finish, or retry it, before closing your part.",
      409,
      "auctioneer_contract_delivery_unfinished"
    );
  }

  const user = await User.findById(userId).select("username email").lean();
  const completedBy =
    String((user as any)?.username || "").trim() ||
    String((user as any)?.email || "").trim() ||
    `Asset Insight user ${userId}`;
  let outcome: Awaited<ReturnType<typeof closeContractPartForUser>>;
  await lease.assertOwned();
  await beginAuctioneerContractClose(normalizedContractId, userId);
  try {
    outcome = await closeContractPartForUser(normalizedContractId, {
      completedBy,
      completedByUserId: userId,
    });
  } catch (error) {
    if (error instanceof Auctioneer2ClientError && error.upstreamStatus === 404) {
      throw new Auctioneer2ServiceError(
        "Auctioneer no longer recognises this contract. Ask the auction team to check it.",
        404,
        "auctioneer_contract_not_found"
      );
    }
    throw error;
  }

  const closedAt = new Date();
  await lease.assertOwned();
  await confirmAuctioneerContractClose(normalizedContractId, userId, outcome, closedAt);
  // Never touch a delivery that started moving after the check above: a write
  // to it would collide with the worker's own checkpoint saves.
  await AuctioneerWorkItem.updateMany(
    { ...ownWorkFilter, "delivery.status": { $nin: ["queued", "sending"] },
      ...(captureState?.accessRevision !== undefined ? { contractAccessRevision: captureState.accessRevision } : {}) },
    {
      $set: {
        "delivery.contractClose": {
          userId,
          closedAt,
          taskCompleted: outcome.taskCompleted,
          ...(outcome.userStatus ? { userStatus: outcome.userStatus } : {}),
          via: "manual",
        },
      },
    }
  );
  clearAuctioneer2IncomingCache(userId);
  return {
    contractId: normalizedContractId,
    contractNo: String((ownWork[0] as any)?.contract?.contractNo || ""),
    closedAt,
    // The whole contract is complete: every assigned person has closed theirs.
    taskCompleted: outcome.taskCompleted,
    alreadyCompleted: outcome.alreadyCompleted,
    // "completed" for a closed part; "revoked" when Auctioneer shows the user
    // was taken off the contract, so there was nothing of theirs to close.
    userStatus: outcome.userStatus,
  };
}

export async function refreshAuctioneerDeliveryReadinessForReport(
  reportId: string
): Promise<void> {
  if (!Types.ObjectId.isValid(reportId)) return;
  const workItem = await AuctioneerWorkItem.findOne({ linkedReportId: reportId });
  // An Appraisal never becomes a lot delivery, so it is never "ready" to send.
  if (!workItem || workItem.selectedReportType === "salvage" || workItem.kind === SALVAGE_APPRAISAL_KIND ||
    !["not_ready", "ready"].includes(workItem.delivery.status)) return;
  const report = (await loadLinkedReport(workItem)) as Record<string, any> | null;
  const readiness = linkedReportEligibility(workItem.selectedReportType, report);
  await AuctioneerWorkItem.updateOne(
    { _id: workItem._id, "delivery.status": { $in: ["not_ready", "ready"] } },
    { $set: { "delivery.status": readiness.eligible ? "ready" : "not_ready" } }
  );
}
