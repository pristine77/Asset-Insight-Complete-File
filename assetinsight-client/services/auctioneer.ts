import API, { type RetriableAxiosConfig } from "@/lib/api";

/*
   "salvage" / "salvageAppraisal" (owner 2026-12-03): Auctioneer 2.0's Salvage
   Appraisal contract "goes straight to asset insight" and is worked as a
   Salvage report: "If its sent to asset insight, it will always default the
   option report in asset insight to Salvage." It never becomes lots.

   Owner 2026-12-04: "Just Appraisal, remove salvage." Users read
   "Appraisal"; it is now worked as an Asset report ("salvage" stays only
   for work claimed that way the day before), may be pushed to several
   people (alsoWith), and their reports merge into one that goes back once.
*/
export type AuctioneerReportType = "asset" | "lotListing" | "salvage";
export type AuctioneerIncomingKind = "scheduleA" | "unknown" | "salvageAppraisal";
export type AuctioneerIncomingStatus =
  | "available"
  | "claimed"
  | "report_created"
  | "sent"
  | "abandoned";

export type AuctioneerPersonRef = {
  _id?: string;
  id?: string;
  name?: string;
  username?: string;
  email?: string;
};

export type AuctioneerContractReopenMetadata = {
  reopenUntil?: string | null;
  eventTime?: string;
  eventClosed?: boolean;
  accessRevision?: string | number;
};

export type AuctioneerCapturePermission = AuctioneerContractReopenMetadata & {
  reopen: { allowed: boolean; reason: string | null; reopenUntil: string | null };
  confirmationPending?: boolean;
};

export type AuctioneerContractReopen = {
  contractId: string;
  reopened: boolean;
  alreadyOpen: boolean;
  accessRevision: string | number;
};

/** One open arrival photo request (owner, 2026-11-03), as Auctioneer lists it. */
export type ArrivalPhotoRequest = {
  requestId: string;
  requestedAt: string | null;
  requestedBy: string | null;
  lotId: string;
  lotNumber: string | null;
  description: string | null;
  serialNumber: string | null;
  make: string | null;
  model: string | null;
  year: string | null;
  location: string | null;
  contractId: string | null;
  contractNumber: string | null;
  consignorName: string | null;
  eventNumber: string | null;
  officeOnlyPhotoCount: number;
};

/**
 * A finished arrival photo request: its photos reached Auctioneer. Owner,
 * 2026-11-04: Incoming → Arrival Photo Requests → Completed.
 */
export type CompletedArrivalPhotoRequest = Omit<ArrivalPhotoRequest, "officeOnlyPhotoCount"> & {
  /** When Auctioneer received the first photos. */
  receivedAt: string | null;
  /** Photos Auctioneer stored on the lot from this request. */
  photoCount: number;
};

export type AuctioneerIncomingItem = AuctioneerContractReopenMetadata & {
  cycleKey: string;
  workItemId?: string;
  contractId: string;
  contractNo: string;
  customerName: string;
  consignorName?: string;
  salespersonName?: string;
  /** What the office wrote on the contract, e.g. "Farm equipment". */
  description?: string;
  eventId?: string;
  eventTitle: string;
  eventDate?: string;
  location: string;
  kind: AuctioneerIncomingKind;
  lotCount: number;
  status: AuctioneerIncomingStatus;
  claimedBy?: AuctioneerPersonRef | string | null;
  claimedByMe?: boolean;
  selectedReportType?: AuctioneerReportType;
  /**
   * An available Appraisal's choices (owner 2026-12-19): Asset and Salvage
   * when it was pushed to one person, Asset only when to several (their
   * reports merge). Absent from an older server.
   */
  reportTypes?: AuctioneerReportType[];
  /** A Proposal worked from its list (owner 2026-10-28); lotCount is the user's items to capture. */
  proposalList?: boolean;
  /** The report made for this work, when there is one. */
  reportId?: string;
  /** An Appraisal's approved PDF on its way back to Auctioneer. */
  salvageReturn?: AuctioneerSalvageReturn;
  /** The other people an Appraisal was pushed to (owner 2026-12-04). */
  alsoWith?: AuctioneerAlsoWith[];
  /**
   * Who has this work open when it is someone else (owner 2026-12-08): a
   * Proposal the office shared by adding a person stays with whoever opened
   * it first. Only their name.
   */
  heldBy?: { name: string };
  /**
   * The office deleted the lot in Auctioneer after its report was made (owner
   * 2026-12-26), so it cannot be sent. The user may take it out of Incoming.
   */
  lotRemoved?: { message: string };
  /** The office pushed that lot again: the report is ready to send to it. */
  lotPushedAgain?: true;
  /**
   * A whole-contract Proposal with an Originator (owner 2026-12-11): everyone
   * it was pushed to claims their own copy and sends their report to the
   * Originator, the salesperson named on it, who merges them into the one
   * report that goes back to Auctioneer 2.0.
   */
  sharedProposal?: AuctioneerSharedProposal;
};

/** One report sent to the Originator to merge, as listed on their own row. */
export type AuctioneerSharedProposalReceived = {
  workItemId: string;
  fromName: string;
  reportId: string;
  at: string;
  merged: boolean;
};

export type AuctioneerSharedProposal = {
  originator: { id: string; name: string; isMe: boolean };
  /** "Send to <name>" applies now. The server decides (owner: "only when it is applicable"). */
  canSendToOriginator?: true;
  /** This person's report is with the Originator to merge; they may take it back. */
  sentToOriginator?: {
    at: string;
    /** The Originator has merged it: it can no longer be taken back. */
    merged?: true;
  };
  /** The Originator's own row only: the reports sent to them. */
  received?: AuctioneerSharedProposalReceived[];
  /** The Originator's own row only: their current merged report. */
  merged?: { reportId: string; at: string };
};

/** What merging the reports sent to the Originator made. */
export type AuctioneerOriginatorMerge = {
  workItemId: string;
  reportId: string;
  status: string;
  resumed: boolean;
  sourceCount: number;
  mergedFrom: string[];
  lotCount: number;
};

/** Someone else an Appraisal was pushed to ("Also with: …"). */
export type AuctioneerAlsoWith = { id: string; name?: string };

/**
 * Where a Salvage Appraisal's report stands on its way back to the contract
 * (owner 2026-12-03: "the pdf reports comes back to the contract as others").
 * awaiting_approval: made but not approved and released; ready: the user can
 * send it (owner 2026-12-05, "like lot listing, Asset"); failed: shown with Retry.
 */
export type AuctioneerSalvageReturnState = "awaiting_approval" | "ready" | "pending" | "sending" | "failed" | "sent";
export type AuctioneerSalvageReturn = {
  state: AuctioneerSalvageReturnState;
  error?: string;
  sentAt?: string;
  /** Went back with another report (the merged one, or another person's returned first). */
  withAnotherReport?: true;
};

/** One Schedule A item of a Salvage Appraisal, as Auctioneer pushed it. */
export type AuctioneerSalvageAppraisalItem = {
  id: string;
  itemNumber: number;
  year?: string;
  make?: string;
  model?: string;
  serialNumber?: string;
  description?: string;
  hoursShowing?: string;
  odometerShowing?: string;
};

/** What Auctioneer pushed with an Appraisal; the form is prefilled from it. */
export type AuctioneerSalvageAppraisal = {
  contractNumber?: string;
  description?: string;
  contractDate?: string;
  notes?: string;
  /** e.g. "Regina, Saskatchewan, Canada". */
  taxJurisdiction?: string;
  currency: "CAD" | "USD";
  sentAt?: string;
  sentBy?: string;
  customer?: { name?: string; company?: string; email?: string; phone?: string; address?: string };
  event?: { id?: string; title?: string; eventNumber?: string; eventDate?: string };
  items: AuctioneerSalvageAppraisalItem[];
};

export type AuctioneerSourceLot = {
  sourceKey: string;
  lotId?: string;
  submissionId?: string;
  lotNumber?: string;
  title?: string;
  description?: string;
  details?: string;
  categories?: string;
  serialNumber?: string;
  make?: string;
  model?: string;
  year?: string;
  conditionReport?: string;
  services?: string[];
  sourcePhotoCount?: number;
  /**
   * The office ticked "Several lots" on this Schedule A item in Auctioneer 2.0:
   * it comes back as more than one lot, so the appraiser may split it here.
   * Auctioneer refuses extra lots split off an item that is not ticked (owner
   * 2026-10-28). normalizeSetup always sets it; false when the server omits it.
   */
  severalLots?: boolean;
  /** The Schedule A line this lot was made from, when Auctioneer names it. */
  scheduleALineId?: string;
  /** That Schedule A line's item title, e.g. "2021 Ford F150". */
  scheduleAItemTitle?: string;
};

/**
 * A Schedule A item the lots of a successor ("unknown") work item can be sent
 * against: one the office ticked "Several lots" that already has an Auctioneer
 * lot. parentLotId is that lot, and is what a submission sends back.
 */
export type AuctioneerScheduleAChoice = {
  lineId: string;
  title: string;
  parentLotId: string;
};

export type AuctioneerWorkItemSetup = {
  workItemId: string;
  cycleKey: string;
  kind: AuctioneerIncomingKind;
  reportType: AuctioneerReportType;
  clientSubmissionId?: string;
  status?: AuctioneerIncomingStatus;
  reportId?: string;
  canResumeUpload?: boolean;
  contract: AuctioneerContractReopenMetadata & {
    id: string;
    contractNo: string;
    customerName: string;
    consignorName?: string;
    salespersonName?: string;
    description?: string;
    eventId?: string;
    eventTitle: string;
    eventDate?: string;
    location: string;
    /** The sale's currency from Auctioneer 2.0, e.g. "USD" (owner, 2026-10-31: "US sales come through as USD"). */
    currency?: string;
    categories?: string;
  };
  lots: AuctioneerSourceLot[];
  /*
     Owner 2026-10-28: lots made on a Schedule A contract beyond the lines it
     lists ("Create Lot & Continue", a Re-Open) arrive on an "unknown" work item
     with no lines, and used to reach Auctioneer orphaned. When this is true the
     appraiser must choose which Schedule A item the form's lots belong to, from
     scheduleAChoices (server order, refreshed on every setup request), before
     anything is sent.

     normalizeSetup always sets both. They stay optional because a setup can
     also reach a form from a report-form handoff written before this change;
     readers treat a missing value as false / no choices.
  */
  requiresScheduleAItem?: boolean;
  scheduleAChoices?: AuctioneerScheduleAChoice[];
  /**
   * An assigned lot (kind "scheduleA") whose contract has an "Unknown Number
   * of Lots" in Auctioneer 2.0: the appraiser adds as many lots as there are
   * (owner 2026-12-23, contract 826131). Its lots then read severalLots true.
   */
  unknownNumberOfLots?: true;
  /**
   * Present only on a Proposal worked from its list (owner 2026-10-28): the
   * items the office pushed to this user, each with the source key a lot
   * carries to capture it. The form starts with one lot per "outstanding"
   * item; lots without a listed key go back as items that were not listed.
   */
  proposalList?: { items: AuctioneerProposalItem[] };
  /** Present only on an Appraisal (owner 2026-12-03). */
  salvageAppraisal?: AuctioneerSalvageAppraisal;
  salvageReturn?: AuctioneerSalvageReturn;
  /** The other people the Appraisal was pushed to (owner 2026-12-04). */
  alsoWith?: AuctioneerAlsoWith[];
};

/** Where one of the user's listed Proposal items stands. */
export type AuctioneerProposalItemState =
  | "outstanding"
  | "in_other_report"
  | "returned"
  | "not_found";

export type AuctioneerProposalItem = {
  lineId: string;
  sourceKey: string;
  title: string;
  lotNumber?: string;
  serialNumber?: string;
  year?: string;
  make?: string;
  model?: string;
  description?: string;
  state: AuctioneerProposalItemState;
};

export type AuctioneerDeliveryState =
  | "not_ready"
  | "ready"
  | "queued"
  | "sending"
  | "failed"
  | "needs_reconciliation"
  | "sent";

export type AuctioneerDeliverySummary = {
  workItemId: string;
  reportId?: string;
  reportModel?: "AssetReport" | "LotListing";
  reportType?: AuctioneerReportType;
  /** The Auctioneer contract this delivery belongs to. */
  contractId?: string;
  contractNo?: string;
  /** Access epoch saved with this delivery; never inferred from another report. */
  accessRevision?: string | number;
  state: AuctioneerDeliveryState;
  canSend?: boolean;
  canCompleteContract?: boolean;
  /**
   * What closing means for this delivery. "user": the work is assigned to the
   * signed-in user, and closing closes THEIR part — the contract completes
   * once every assigned person has closed theirs. "contract": older unassigned
   * work, where closing completes the contract task itself. Absent from older
   * servers.
   */
  contractCompletionScope?: "user" | "contract";
  /**
   * The user's other reports on this contract that are not in Auctioneer yet
   * (owner 2026-12-17: close my part goes on the last report). While any is
   * left, canCompleteContract is false and the dialog says why.
   */
  closeAfterOtherReports?: { count: number; lotNumbers: string[] };
  destination?: "LottingBoard" | "OpToDoBoard";
  opTaskDescription?: string;
  completeContract?: boolean;
  /** When Auctioneer confirmed the close (the user's part, or the contract). */
  contractClosedAt?: string;
  /** Whether the whole contract was complete when that close was confirmed. */
  contractTaskCompleted?: boolean;
  contractCloseUserStatus?: "completed" | "revoked";
  /**
   * Sent, but Close my part could not be done yet, so the user's part is still
   * open (owner 2026-12-19, "let the report go through"). Close my part closes it.
   */
  partLeftOpen?: boolean;
  /**
   * What went differently so the send could go through: a lot number already
   * used in the sale, a video left off, the part left open. Sent deliveries only.
   */
  notes?: string[];
  /** The office deleted the lot in Auctioneer; `error` says so. Nothing to retry. */
  lotRemoved?: true;
  /** The office pushed that lot again: the failed send is ready to go to the new one. */
  lotPushedAgain?: true;
  /** Auctioneer acknowledged a Proposal review return instead of a board delivery. */
  proposalReturn?: {
    returnedAt: string;
    itemCount: number;
    remainsInAssetInsight: boolean;
  };
  error?: string;
  /**
   * A queued send that tries again by itself at this time, after Auctioneer
   * 2.0 did not answer in time (owner 2026-12-08, contract 826121).
   */
  retryAt?: string;
  /** Why it is waiting to try again. */
  retryReason?: string;
  sentAt?: string;
  updatedAt?: string;
};

/** Auctioneer's answer when the signed-in user closed their part of a contract. */
export type AuctioneerContractPartClose = {
  contractId: string;
  contractNo?: string;
  closedAt: string;
  /** Every assigned person has now closed theirs: the contract is complete. */
  taskCompleted: boolean;
  /** The contract had already completed before this close. */
  alreadyCompleted: boolean;
  /**
   * The user's assignment as Auctioneer reports it: "completed" for a closed
   * part, "revoked" when they had been taken off the contract (nothing of
   * theirs to close), null when Auctioneer named no status.
   */
  userStatus: string | null;
};

export type AuctioneerSendDeliveryInput = {
  destination: "LottingBoard" | "OpToDoBoard";
  opTaskDescription?: string;
  completeContract?: boolean;
};

export type AuctioneerReconcileDeliveryInput =
  | { externalLotId: string }
  | { confirmNotCreated: true };

type UnknownRecord = Record<string, any>;

function asRecord(value: unknown): UnknownRecord {
  return value && typeof value === "object" ? (value as UnknownRecord) : {};
}

function unwrap(value: unknown): unknown {
  const record = asRecord(value);
  return record.data ?? value;
}

function textValue(...values: unknown[]) {
  for (const value of values) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return "";
}

// Contact roles are explicit API metadata, never inferred from the customer,
// claimant or appraiser. Older servers may omit them entirely.
function contactName(...values: unknown[]): string | undefined {
  return values.find((value): value is string =>
    typeof value === "string" && Boolean(value.trim())
  )?.trim();
}

function contractDescription(...values: unknown[]): string | undefined {
  return values.find((value): value is string =>
    typeof value === "string" && Boolean(value.trim())
  )?.trim();
}

function accessRevision(value: unknown): string | number | undefined {
  if (typeof value === "string" && value.trim()) return value;
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return undefined;
}

function reopenMetadata(raw: UnknownRecord, contract: UnknownRecord): AuctioneerContractReopenMetadata {
  const until = raw.reopenUntil ?? contract.reopenUntil;
  const eventTime = raw.eventTime ?? contract.eventTime;
  const eventClosed = raw.eventClosed ?? contract.eventClosed;
  return {
    reopenUntil: typeof until === "string" && Number.isFinite(Date.parse(until)) ? until : undefined,
    eventTime: typeof eventTime === "string" && eventTime.trim() ? eventTime : undefined,
    eventClosed: typeof eventClosed === "boolean" ? eventClosed : undefined,
    accessRevision: accessRevision(raw.accessRevision ?? contract.accessRevision),
  };
}

const REOPEN_REFUSALS: Record<string, string> = {
  LOTS_CLOSING_STARTED: "This event's lots have started closing, so this contract can no longer be re-opened.",
  EVENT_CLOSED: "This event is closed or cancelled, so this contract cannot be re-opened.",
  PROPOSAL_REVIEWED: "This proposal has already been reviewed. Contact your office before adding more lots.",
  REVOKED: "Your assignment to this contract has been revoked. Contact your office to check access.",
  NO_GRANT: "You are not currently assigned to this contract. Contact your office to check access.",
  AMBIGUOUS_REOPEN_USER: "Auctioneer could not identify your contract assignment. Ask your office to check your user assignment.",
};

/*
   The server's reason, when it gave one (owner 2026-12-17: "make real reason
   show everywhere when there is error"). Until then any refusal without a
   known code, such as "Finish or resolve the existing delivery before
   reopening this contract.", read only as "Re-opening was not confirmed".
   Web and server addresses, HTML and program errors still stay private.
*/
const PRIVATE_REOPEN_DETAIL = /https?:\/\/|localhost|127\.\d+\.\d+\.\d+|\[::1\]|status code|<!doctype|<html|stack trace|is not a function|TypeError|SyntaxError|ECONN|ENOTFOUND/i;

/** Known business reasons first, then the server's own reason; transport details stay private. */
export function auctioneerReopenErrorMessage(error: unknown): string {
  const raw = asRecord(error);
  const response = asRecord(raw.response);
  const data = asRecord(response.data);
  const nested = asRecord(data.data);
  const code = data.code ?? nested.code ?? raw.code;
  if (typeof code === "string" && Object.hasOwn(REOPEN_REFUSALS, code)) return REOPEN_REFUSALS[code];
  if (response.status === 401) return "Your sign-in needs refreshing. Sign in again, then check this contract before re-opening it.";
  if (response.status === 403) return "You no longer have permission to re-open this contract. Contact your office to check access.";
  const said = [data.message, nested.message].find((value): value is string => typeof value === "string" && value.trim() !== "");
  if (said && said.length < 500 && !PRIVATE_REOPEN_DETAIL.test(said)) return said.trim();
  return "Re-opening was not confirmed. Refresh Incoming to check this contract before trying again. Your existing reports are unchanged.";
}

export function normalizeKind(value: unknown, record: UnknownRecord): AuctioneerIncomingKind {
  const kind = textValue(value).toLowerCase();
  // Checked first: a Salvage Appraisal is never Schedule A or Unknown Lots work.
  if (kind.replace(/[-_\s]/g, "").includes("salvage")) return "salvageAppraisal";
  if (kind.includes("unknown")) return "unknown";
  if (record.hasUnknownLots && !record.hasScheduleA) return "unknown";
  return "scheduleA";
}

export function normalizeReportType(value: unknown): AuctioneerReportType | undefined {
  const normalized = textValue(value).replace(/[-_\s]/g, "").toLowerCase();
  if (normalized === "asset" || normalized === "assetreport") return "asset";
  if (normalized === "lotlisting" || normalized === "lot") return "lotListing";
  if (normalized === "salvage" || normalized === "salvagereport") return "salvage";
  return undefined;
}

/** An Appraisal row's offered report types, each once, in the server's order. */
function normalizeReportTypes(value: unknown): AuctioneerReportType[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const types = value.map(normalizeReportType).filter((type): type is AuctioneerReportType => Boolean(type));
  const unique = [...new Set(types)];
  return unique.length ? unique : undefined;
}

const SALVAGE_RETURN_STATES: readonly AuctioneerSalvageReturnState[] = ["awaiting_approval", "ready", "pending", "sending", "failed", "sent"];

function normalizeSalvageReturn(value: unknown): AuctioneerSalvageReturn | undefined {
  const raw = asRecord(value);
  const state = textValue(raw.state) as AuctioneerSalvageReturnState;
  if (!SALVAGE_RETURN_STATES.includes(state)) return undefined;
  return {
    state,
    ...(textValue(raw.error) ? { error: textValue(raw.error) } : {}),
    ...(textValue(raw.sentAt) ? { sentAt: textValue(raw.sentAt) } : {}),
    ...(raw.withAnotherReport === true ? { withAnotherReport: true as const } : {}),
  };
}

/** The other people an Appraisal went to; anything without an id is dropped. */
function normalizeAlsoWith(value: unknown): AuctioneerAlsoWith[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const people = value
    .map((entry) => asRecord(entry))
    .filter((person) => textValue(person.id))
    .slice(0, 20)
    .map((person) => ({ id: textValue(person.id), ...(textValue(person.name) ? { name: textValue(person.name) } : {}) }));
  return people.length ? people : undefined;
}

/** A trimmed, non-blank string or number under `key` (A2 may send a year as a number), or nothing. */
function salvageField<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const text = typeof value === "string" || (typeof value === "number" && Number.isFinite(value)) ? String(value).trim() : "";
  return text ? ({ [key]: text } as Record<K, string>) : {};
}

function normalizeSalvageAppraisal(value: unknown): AuctioneerSalvageAppraisal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = asRecord(value);
  const customer = asRecord(raw.customer);
  const event = asRecord(raw.event);
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .map((entry, index): AuctioneerSalvageAppraisalItem => {
      const item = asRecord(entry);
      const itemNumber = Number(item.itemNumber);
      return {
        id: textValue(item.id) || `item-${index + 1}`,
        itemNumber: Number.isInteger(itemNumber) && itemNumber > 0 ? itemNumber : index + 1,
        ...salvageField("year", item.year),
        ...salvageField("make", item.make),
        ...salvageField("model", item.model),
        ...salvageField("serialNumber", item.serialNumber),
        ...salvageField("description", item.description),
        ...salvageField("hoursShowing", item.hoursShowing),
        ...salvageField("odometerShowing", item.odometerShowing),
      };
    });
  const customerFields = {
    ...salvageField("name", customer.name),
    ...salvageField("company", customer.company),
    ...salvageField("email", customer.email),
    ...salvageField("phone", customer.phone),
    ...salvageField("address", customer.address),
  };
  const eventFields = {
    ...salvageField("id", event.id),
    ...salvageField("title", event.title),
    ...salvageField("eventNumber", event.eventNumber),
    ...salvageField("eventDate", event.eventDate),
  };
  return {
    ...salvageField("contractNumber", raw.contractNumber),
    ...salvageField("description", raw.description),
    ...salvageField("contractDate", raw.contractDate),
    ...salvageField("notes", raw.notes),
    ...salvageField("taxJurisdiction", raw.taxJurisdiction),
    currency: textValue(raw.currency).toUpperCase() === "USD" ? "USD" : "CAD",
    ...salvageField("sentAt", raw.sentAt),
    ...salvageField("sentBy", raw.sentBy),
    ...(Object.keys(customerFields).length ? { customer: customerFields } : {}),
    ...(Object.keys(eventFields).length ? { event: eventFields } : {}),
    items,
  };
}

function normalizeStatus(value: unknown): AuctioneerIncomingStatus {
  const normalized = textValue(value).replace(/[-\s]/g, "_").toLowerCase();
  if (normalized === "sent") return "sent";
  if (normalized === "report_created" || normalized === "reportcreated") {
    return "report_created";
  }
  if (normalized === "abandoned") return "abandoned";
  if (normalized === "claimed" || normalized === "in_progress") return "claimed";
  return "available";
}

function normalizeIncomingItem(value: unknown): AuctioneerIncomingItem {
  const item = asRecord(value);
  const contract = asRecord(item.contract ?? item.contractSnapshot);
  const event = asRecord(item.event ?? contract.event);
  const customer = asRecord(item.customer ?? contract.customer);
  const workItem = asRecord(item.workItem);
  const claim = asRecord(item.claim);
  const claimedBy =
    item.claimedBy ??
    workItem.claimedBy ??
    item.claimed_by ??
    claim.user ??
    claim.owner;
  const contractId = textValue(
    item.contractId,
    item.contract_id,
    contract.id,
    contract._id
  );
  const cycleKey = textValue(item.cycleKey, item.cycle_key, workItem.cycleKey);
  const lots = Array.isArray(item.lots) ? item.lots : [];
  const tasks = Array.isArray(item.tasks) ? item.tasks : [];

  return {
    ...reopenMetadata(item, contract),
    cycleKey: cycleKey || contractId,
    workItemId: textValue(
      item.workItemId,
      item.work_item_id,
      workItem.id,
      workItem._id,
      item._id
    ) || undefined,
    contractId,
    contractNo: textValue(
      item.contractNo,
      item.contract_no,
      contract.contractNo,
      contract.contract_no,
      contract.number
    ),
    customerName: textValue(
      item.customerName,
      item.customer_name,
      contract.customerName,
      contract.customer_name,
      customer.name,
      customer.companyName,
      customer.company_name
    ),
    consignorName: contactName(
      item.consignorName, item.consignor_name,
      contract.consignorName, contract.consignor_name
    ),
    salespersonName: contactName(
      item.salespersonName, item.salesperson_name,
      contract.salespersonName, contract.salesperson_name
    ),
    description: contractDescription(item.description, contract.description),
    eventId:
      textValue(item.eventId, item.event_id, contract.eventId, event.id, event._id) ||
      undefined,
    eventTitle: textValue(
      item.eventTitle,
      item.event_title,
      contract.eventTitle,
      event.title,
      event.name
    ),
    eventDate:
      textValue(
        item.eventDate,
        item.event_date,
        item.closeDate,
        contract.eventDate,
        contract.closeDate,
        event.date,
        event.closeDate
      ) || undefined,
    location: textValue(
      item.location,
      item.saleLocation,
      contract.location,
      contract.saleLocation,
      event.location
    ),
    kind: normalizeKind(item.kind ?? item.sourceKind, {
      ...contract,
      ...item,
    }),
    lotCount:
      Number(item.lotCount ?? item.lot_count ?? (lots.length || tasks.length)) ||
      0,
    status: normalizeStatus(item.status ?? item.state ?? workItem.status),
    claimedBy: claimedBy || null,
    claimedByMe: Boolean(item.claimedByMe ?? item.claimed_by_me),
    selectedReportType: normalizeReportType(
      item.selectedReportType ??
        item.selected_report_type ??
        item.reportType ??
        item.report_type ??
        workItem.reportType
    ),
    ...(item.proposalList === true ? { proposalList: true } : {}),
    ...(normalizeReportTypes(item.reportTypes) ? { reportTypes: normalizeReportTypes(item.reportTypes) } : {}),
    ...optionalText("reportId", item.reportId),
    ...(normalizeSalvageReturn(item.salvageReturn) ? { salvageReturn: normalizeSalvageReturn(item.salvageReturn) } : {}),
    ...(normalizeAlsoWith(item.alsoWith) ? { alsoWith: normalizeAlsoWith(item.alsoWith) } : {}),
    ...(normalizeHeldBy(item.heldBy) ? { heldBy: normalizeHeldBy(item.heldBy) } : {}),
    ...(textValue(asRecord(item.lotRemoved).message) ? { lotRemoved: { message: textValue(asRecord(item.lotRemoved).message) } } : {}),
    ...(item.lotPushedAgain === true ? { lotPushedAgain: true } : {}),
    ...(normalizeSharedProposal(item.sharedProposal) ? { sharedProposal: normalizeSharedProposal(item.sharedProposal) } : {}),
  };
}

/** "heldBy": the name of whoever else has this work open, when the server sent one. */
function normalizeHeldBy(value: unknown): { name: string } | undefined {
  const name = textValue(asRecord(value).name);
  return name && name.length <= 200 ? { name } : undefined;
}

/** An id the shared Proposal fields carry (and a link may name), or nothing. */
function sharedProposalId(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9:_-]{1,128}$/.test(value.trim()) ? value.trim() : undefined;
}

/** A person's name, trimmed and at most 200 characters, or nothing. */
function sharedProposalName(value: unknown): string | undefined {
  const name = typeof value === "string" ? value.trim() : "";
  return name && name.length <= 200 ? name : undefined;
}

/** A date the server sent as text, kept only when it reads as a date. */
function sharedProposalTime(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 64 && Number.isFinite(Date.parse(value)) ? value : undefined;
}

/**
 * "sharedProposal", checked rather than trusted: without a well-formed
 * Originator it is dropped whole; a malformed part is dropped on its own. A
 * person's fields never reach the Originator's row, nor the other way round,
 * and a report already sent is never offered to send again.
 */
export function normalizeSharedProposal(value: unknown): AuctioneerSharedProposal | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = asRecord(value);
  const person = raw.originator && typeof raw.originator === "object" && !Array.isArray(raw.originator)
    ? asRecord(raw.originator)
    : {};
  const id = sharedProposalId(person.id);
  const name = sharedProposalName(person.name);
  if (!id || !name || typeof person.isMe !== "boolean") return undefined;
  const originator = { id, name, isMe: person.isMe };
  if (originator.isMe) {
    const seen = new Set<string>();
    const received: AuctioneerSharedProposalReceived[] = [];
    for (const entry of Array.isArray(raw.received) ? raw.received.slice(0, 100) : []) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const report = asRecord(entry);
      const workItemId = sharedProposalId(report.workItemId);
      const fromName = sharedProposalName(report.fromName);
      const reportId = sharedProposalId(report.reportId);
      const at = sharedProposalTime(report.at);
      if (!workItemId || !fromName || !reportId || !at || typeof report.merged !== "boolean" || seen.has(workItemId)) continue;
      seen.add(workItemId);
      received.push({ workItemId, fromName, reportId, at, merged: report.merged });
    }
    const merged = raw.merged && typeof raw.merged === "object" && !Array.isArray(raw.merged) ? asRecord(raw.merged) : {};
    const mergedReportId = sharedProposalId(merged.reportId);
    const mergedAt = sharedProposalTime(merged.at);
    return {
      originator,
      ...(received.length ? { received } : {}),
      ...(mergedReportId && mergedAt ? { merged: { reportId: mergedReportId, at: mergedAt } } : {}),
    };
  }
  const sentRecord = raw.sentToOriginator && typeof raw.sentToOriginator === "object" && !Array.isArray(raw.sentToOriginator)
    ? asRecord(raw.sentToOriginator)
    : {};
  const sent = sharedProposalTime(sentRecord.at);
  if (sent) {
    return {
      originator,
      sentToOriginator: { at: sent, ...(sentRecord.merged === true ? { merged: true as const } : {}) },
    };
  }
  return { originator, ...(raw.canSendToOriginator === true ? { canSendToOriginator: true as const } : {}) };
}

function normalizeLot(value: unknown, index: number): AuctioneerSourceLot {
  const task = asRecord(value);
  const lot = asRecord(task.lot ?? task.asset ?? value);
  const submission = asRecord(task.submission);
  const lotId = textValue(lot.id, lot._id, lot.lotId, task.lotId);
  const submissionId = textValue(
    submission.id,
    submission._id,
    task.submissionId,
    task.submissionGuid
  );
  const lotNumber = textValue(lot.lotNumber, lot.lot_number, lot.number);
  return {
    sourceKey:
      textValue(task.sourceKey, task.source_key, lot.sourceKey) ||
      `${lotId || "unknown"}:${submissionId || index}`,
    lotId: lotId || undefined,
    submissionId: submissionId || undefined,
    lotNumber: lotNumber || undefined,
    title: textValue(lot.title, lot.name, lot.asset_name) || undefined,
    description: textValue(lot.description, task.description) || undefined,
    details: textValue(lot.details, lot.specifications, task.details) || undefined,
    categories:
      textValue(lot.categories, lot.category, task.categories) || undefined,
    serialNumber:
      textValue(lot.serialNumber, lot.serial_number, lot.serialNo) || undefined,
    make: textValue(lot.make, lot.manufacturer) || undefined,
    model: textValue(lot.model) || undefined,
    year: textValue(lot.year) || undefined,
    conditionReport:
      textValue(
        lot.conditionReport,
        lot.condition_report,
        task.conditionReport
      ) || undefined,
    services: (Array.isArray(lot.services) ? lot.services : [])
      .map((service) =>
        typeof service === "string"
          ? service.trim()
          : textValue(
              asRecord(service).name,
              asRecord(service).title,
              asRecord(service).serviceName,
              asRecord(service).code
            )
      )
      .filter(Boolean),
    sourcePhotoCount:
      Number(lot.sourcePhotoCount ?? lot.source_photo_count) || undefined,
    // Only an explicit true unlocks splitting; older servers omit the flag.
    severalLots: (task.severalLots ?? lot.severalLots) === true,
    ...optionalText("scheduleALineId", task.scheduleALineId ?? lot.scheduleALineId),
    ...optionalText("scheduleAItemTitle", task.scheduleAItemTitle ?? lot.scheduleAItemTitle),
  };
}

/** A trimmed, non-blank string under `key`, or nothing at all. */
function optionalText<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  return typeof value === "string" && value.trim()
    ? ({ [key]: value.trim() } as Record<K, string>)
    : {};
}

/*
   Choices are offered to the appraiser and one is sent back as
   schedule_a_parent_lot_id, so an entry missing any of its three strings is
   dropped rather than guessed at. A repeated parentLotId would be two options
   with the same value, so only its first entry is kept. Server order is kept.
*/
function normalizeScheduleAChoices(value: unknown): AuctioneerScheduleAChoice[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const choices: AuctioneerScheduleAChoice[] = [];
  for (const entry of value) {
    const choice = asRecord(entry);
    const { lineId, title, parentLotId } = {
      ...optionalText("lineId", choice.lineId),
      ...optionalText("title", choice.title),
      ...optionalText("parentLotId", choice.parentLotId),
    };
    if (!lineId || !title || !parentLotId || seen.has(parentLotId)) continue;
    seen.add(parentLotId);
    choices.push({ lineId, title, parentLotId });
  }
  return choices;
}

const PROPOSAL_ITEM_STATES = new Set<AuctioneerProposalItemState>([
  "outstanding", "in_other_report", "returned", "not_found",
]);

/**
 * The listed items, checked rather than trusted: an item without its line or
 * key cannot be captured or returned and is dropped, a repeat is dropped, and
 * a state this client does not know is read as "returned" — never offered for
 * capture, because capturing it could replace a return made elsewhere.
 */
function normalizeProposalList(value: unknown): AuctioneerWorkItemSetup["proposalList"] {
  const raw = asRecord(value);
  if (!Array.isArray(raw.items)) return undefined;
  const seen = new Set<string>();
  const items: AuctioneerProposalItem[] = [];
  for (const entry of raw.items) {
    const item = asRecord(entry);
    const lineId = textValue(item.lineId);
    const sourceKey = textValue(item.sourceKey);
    if (!lineId || !sourceKey || seen.has(lineId)) continue;
    seen.add(lineId);
    const state = textValue(item.state) as AuctioneerProposalItemState;
    items.push({
      lineId,
      sourceKey,
      title: textValue(item.title) || "Proposal item",
      ...optionalText("lotNumber", typeof item.lotNumber === "number" ? String(item.lotNumber) : item.lotNumber),
      ...optionalText("serialNumber", item.serialNumber),
      ...optionalText("year", typeof item.year === "number" ? String(item.year) : item.year),
      ...optionalText("make", item.make),
      ...optionalText("model", item.model),
      ...optionalText("description", item.description),
      state: PROPOSAL_ITEM_STATES.has(state) ? state : "returned",
    });
  }
  return { items };
}

function normalizeSetup(value: unknown): AuctioneerWorkItemSetup {
  const envelope = asRecord(unwrap(value));
  const raw = asRecord(
    envelope.setup ??
      envelope.workItem ??
      envelope.work_item ??
      envelope
  );
  const snapshot = asRecord(raw.snapshot ?? raw.sourceSnapshot);
  const contract = asRecord(raw.contract ?? snapshot.contract);
  const event = asRecord(raw.event ?? contract.event ?? snapshot.event);
  const customer = asRecord(raw.customer ?? contract.customer ?? snapshot.customer);
  const lotValues =
    (Array.isArray(raw.lots) && raw.lots) ||
    (Array.isArray(raw.tasks) && raw.tasks) ||
    (Array.isArray(snapshot.lots) && snapshot.lots) ||
    (Array.isArray(snapshot.tasks) && snapshot.tasks) ||
    [];

  const workItemId = textValue(raw.workItemId, raw.work_item_id, raw.id, raw._id);
  const status = textValue(raw.status, raw.state);
  const kind = normalizeKind(raw.kind ?? raw.sourceKind ?? raw.source_kind ?? snapshot.kind, {
    ...contract,
    ...snapshot,
  });
  const salvageAppraisal = kind === "salvageAppraisal" ? normalizeSalvageAppraisal(raw.salvageAppraisal) : undefined;
  const salvageReturn = kind === "salvageAppraisal" ? normalizeSalvageReturn(raw.salvageReturn) : undefined;
  const alsoWith = kind === "salvageAppraisal" ? normalizeAlsoWith(raw.alsoWith) : undefined;
  return {
    workItemId,
    cycleKey: textValue(raw.cycleKey, raw.cycle_key),
    kind,
    // An Appraisal is an Asset report since 2026-12-04, like everything else
    // whose setup names no type.
    reportType:
      normalizeReportType(
        raw.reportType ??
          raw.report_type ??
          raw.selectedReportType ??
          raw.selected_report_type
      ) || "asset",
    clientSubmissionId:
      textValue(raw.clientSubmissionId, raw.client_submission_id) || undefined,
    status: status ? normalizeStatus(status) : undefined,
    reportId: textValue(raw.reportId, raw.report_id) || undefined,
    canResumeUpload: typeof raw.canResumeUpload === "boolean" ? raw.canResumeUpload : undefined,
    contract: {
      ...reopenMetadata(raw, contract),
      id: textValue(
        raw.contractId,
        raw.contract_id,
        contract.id,
        contract._id,
        contract.contractId,
        contract.contract_id
      ),
      contractNo: textValue(
        raw.contractNo,
        contract.contractNo,
        contract.contract_no,
        contract.number
      ),
      customerName: textValue(
        raw.customerName,
        raw.customer_name,
        contract.customerName,
        contract.customer_name,
        customer.name,
        customer.companyName,
        customer.company_name
      ),
      consignorName: contactName(
        raw.consignorName, raw.consignor_name,
        contract.consignorName, contract.consignor_name
      ),
      salespersonName: contactName(
        raw.salespersonName, raw.salesperson_name,
        contract.salespersonName, contract.salesperson_name
      ),
      description: contractDescription(raw.description, contract.description),
      eventId:
        textValue(raw.eventId, contract.eventId, event.id, event._id) || undefined,
      eventTitle: textValue(
        raw.eventTitle,
        contract.eventTitle,
        event.title,
        event.name
      ),
      eventDate:
        textValue(
          raw.eventDate,
          contract.eventDate,
          contract.closeDate,
          event.date,
          event.closeDate
        ) || undefined,
      location: textValue(
        raw.location,
        contract.location,
        contract.saleLocation,
        event.location
      ),
      // Only a three-letter code; anything else leaves the form's own detection in charge.
      currency: /^[A-Z]{3}$/.test(textValue(contract.currency).toUpperCase())
        ? textValue(contract.currency).toUpperCase()
        : undefined,
      categories:
        textValue(raw.categories, contract.categories, snapshot.categories) ||
        undefined,
    },
    lots: lotValues.map(normalizeLot),
    requiresScheduleAItem: raw.requiresScheduleAItem === true,
    scheduleAChoices: normalizeScheduleAChoices(raw.scheduleAChoices),
    ...(raw.unknownNumberOfLots === true ? { unknownNumberOfLots: true as const } : {}),
    ...(raw.proposalList !== undefined && normalizeProposalList(raw.proposalList)
      ? { proposalList: normalizeProposalList(raw.proposalList) }
      : {}),
    ...(salvageAppraisal ? { salvageAppraisal } : {}),
    ...(salvageReturn ? { salvageReturn } : {}),
    ...(alsoWith ? { alsoWith } : {}),
  };
}

/**
 * Why the close is not offered on this send (owner 2026-12-17): the user's
 * other reports on the contract go first, in any order; the close appears on
 * the last one.
 */
export function closeAfterOtherReportsNote(delivery: Pick<AuctioneerDeliverySummary, "closeAfterOtherReports" | "contractCompletionScope">): string | null {
  const waiting = delivery.closeAfterOtherReports;
  if (!waiting || waiting.count < 1) return null;
  const lots = waiting.lotNumbers.length
    ? ` (lot${waiting.lotNumbers.length === 1 ? "" : "s"} ${waiting.lotNumbers.join(", ")})`
    : "";
  const which = waiting.count === 1
    ? `Your other report for this contract${lots} isn't`
    : `Your ${waiting.count} other reports for this contract${lots} aren't`;
  const close = delivery.contractCompletionScope === "user" ? "close your part" : "complete the contract";
  return `${which} in Auctioneer yet. Send your reports in any order; the option to ${close} appears on the last one.`;
}

function normalizeDelivery(value: unknown): AuctioneerDeliverySummary {
  const raw = asRecord(value);
  const delivery = asRecord(raw.delivery);
  const state = textValue(
    delivery.state,
    delivery.status,
    raw.state,
    raw.status,
    raw.deliveryState
  )
    .replace(/[-\s]/g, "_")
    .toLowerCase() as AuctioneerDeliveryState;
  const { returnedAt, itemCount, remainsInAssetInsight } = asRecord(
    raw.proposalReturn ?? delivery.proposalReturn
  );
  const hasProposalReceipt = state === "sent" &&
    typeof returnedAt === "string" && Number.isFinite(Date.parse(returnedAt)) &&
    Number.isSafeInteger(itemCount) && itemCount >= 0 &&
    typeof remainsInAssetInsight === "boolean";
  return {
    workItemId: textValue(
      raw.workItemId,
      raw.work_item_id,
      raw.id,
      raw._id
    ),
    reportId: textValue(raw.reportId, raw.report_id, raw.linkedReportId) || undefined,
    reportModel: raw.reportModel ?? raw.linkedReportModel,
    reportType: normalizeReportType(raw.reportType),
    contractId: textValue(raw.contractId, raw.contract_id) || undefined,
    contractNo: textValue(raw.contractNo, raw.contract_no) || undefined,
    accessRevision: accessRevision(raw.accessRevision),
    state,
    canSend:
      typeof raw.canSend === "boolean"
        ? raw.canSend
        : typeof delivery.canSend === "boolean"
          ? delivery.canSend
          : undefined,
    canCompleteContract:
      typeof raw.canCompleteContract === "boolean"
        ? raw.canCompleteContract
        : typeof delivery.canCompleteContract === "boolean"
          ? delivery.canCompleteContract
          : undefined,
    destination: delivery.destination ?? raw.destination,
    opTaskDescription:
      textValue(delivery.opTaskDescription, raw.opTaskDescription) || undefined,
    // Only the two documented meanings; anything else reads as unknown, which
    // the dialog treats as the older whole-contract wording.
    contractCompletionScope:
      raw.contractCompletionScope === "user" ||
      raw.contractCompletionScope === "contract"
        ? raw.contractCompletionScope
        : undefined,
    completeContract: Boolean(
      delivery.completeContract ?? raw.completeContract
    ),
    ...(() => {
      const waiting = asRecord(raw.closeAfterOtherReports);
      if (!Number.isSafeInteger(waiting.count) || waiting.count < 1) return {};
      const lotNumbers = (Array.isArray(waiting.lotNumbers) ? waiting.lotNumbers : [])
        .filter((value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 40)
        .slice(0, 5);
      return { closeAfterOtherReports: { count: waiting.count as number, lotNumbers } };
    })(),
    contractClosedAt:
      textValue(delivery.contractClosedAt, raw.contractClosedAt) || undefined,
    contractTaskCompleted:
      typeof raw.contractTaskCompleted === "boolean"
        ? raw.contractTaskCompleted
        : undefined,
    contractCloseUserStatus: raw.contractCloseUserStatus === "completed" || raw.contractCloseUserStatus === "revoked"
      ? raw.contractCloseUserStatus : undefined,
    ...(state === "sent" && raw.partLeftOpen === true ? { partLeftOpen: true } : {}),
    ...(state === "failed" && raw.lotRemoved ? { lotRemoved: true } : {}),
    ...(state === "failed" && raw.lotPushedAgain === true ? { lotPushedAgain: true } : {}),
    ...(() => {
      if (state !== "sent" || !Array.isArray(raw.notes)) return {};
      const notes = raw.notes
        .filter((note: unknown): note is string => typeof note === "string" && note.trim().length > 0 && note.length <= 600)
        .map((note: string) => note.trim())
        .slice(0, 10);
      return notes.length ? { notes } : {};
    })(),
    ...(hasProposalReceipt ? { proposalReturn: { returnedAt, itemCount, remainsInAssetInsight } } : {}),
    error: textValue(delivery.error, raw.error) || undefined,
    ...(() => {
      const retryAt = textValue(delivery.retryAt, raw.retryAt);
      if (state !== "queued" || !Number.isFinite(Date.parse(retryAt))) return {};
      const retryReason = textValue(delivery.retryReason, raw.retryReason);
      return { retryAt, ...(retryReason ? { retryReason } : {}) };
    })(),
    sentAt: textValue(delivery.sentAt, raw.sentAt) || undefined,
    updatedAt: textValue(delivery.updatedAt, raw.updatedAt) || undefined,
  };
}

export const AuctioneerService = {
  async getStatus() {
    const response = await API.get("/auctioneer/status");
    return unwrap(response.data) as {
      enabled: boolean;
      configured: boolean;
      reachable?: boolean;
      message?: string;
      apiKeyConfigured?: boolean;
      verificationEndpoint?: "/health" | "/auth/verify" | null;
    };
  },

  async getIncoming(forceRefresh = false): Promise<AuctioneerIncomingItem[]> {
    const response = await API.get("/auctioneer/incoming", {
      params: { includeSalvage: "1", ...(forceRefresh ? { refresh: true } : {}) },
    });
    const payload = unwrap(response.data);
    const record = asRecord(payload);
    const values = Array.isArray(payload)
      ? payload
      : record.items ?? record.contracts ?? record.incoming ?? [];
    return (Array.isArray(values) ? values : []).map(normalizeIncomingItem);
  },

  /*
    Arrival photo requests (owner, 2026-11-03): Auctioneer's Awaiting Arrival
    board asks this user to photograph an arrived lot. The photos are sent
    with the Lot Listing form's "Arrival Photos" switch: watermarked by the
    server, not processed, kept on the lot's Office Only section.
  */
  async getArrivalPhotoRequests(): Promise<ArrivalPhotoRequest[]> {
    const response = await API.get("/auctioneer/arrival-photo-requests");
    const payload = unwrap(response.data);
    if (asRecord(response.data).success !== true || !Array.isArray(payload)) {
      throw new Error("Arrival photo requests could not be confirmed. Please try again.");
    }
    return payload as ArrivalPhotoRequest[];
  },

  /** The newest hundred finished requests, most recently sent first. */
  async getCompletedArrivalPhotoRequests(): Promise<CompletedArrivalPhotoRequest[]> {
    const response = await API.get("/auctioneer/arrival-photo-requests", { params: { status: "completed" } });
    const payload = unwrap(response.data);
    if (asRecord(response.data).success !== true || !Array.isArray(payload)) {
      throw new Error("Completed arrival photo requests could not be confirmed. Please try again.");
    }
    return payload as CompletedArrivalPhotoRequest[];
  },

  /** See arrivalPhotoSendErrorMessage, exported below the service. */
  async sendArrivalPhotos(
    requestId: string,
    files: File[],
    onProgress?: (percent: number) => void,
  ): Promise<{ sent: number; stored: number; skipped: number; photoCount: number }> {
    if (!requestId.trim() || !files.length || files.length > 60) {
      throw new Error("Choose a request and send between 1 and 60 photos at a time.");
    }
    const form = new FormData();
    files.forEach((file) => form.append("photos", file, file.name));
    const response = await API.post(
      `/auctioneer/arrival-photo-requests/${encodeURIComponent(requestId)}/photos`,
      form,
      {
        timeout: 10 * 60_000,
        onUploadProgress: (event) => {
          if (onProgress && event.total) onProgress(Math.min(95, Math.round((event.loaded / event.total) * 95)));
        },
      },
    );
    const data = asRecord(unwrap(response.data));
    const counts = [data.sent, data.stored, data.skipped, data.photoCount];
    if (asRecord(response.data).success !== true ||
        !counts.every((value) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0) ||
        data.sent !== files.length || Number(data.stored) + Number(data.skipped) !== files.length ||
        Number(data.photoCount) < Number(data.stored)) {
      throw new Error("Auctioneer did not confirm all the photos. Your photos are still here. Check the request before retrying.");
    }
    onProgress?.(100);
    return { sent: Number(data.sent), stored: Number(data.stored), skipped: Number(data.skipped), photoCount: Number(data.photoCount) };
  },

  async getIncomingSummary(): Promise<{ availableCount: number }> {
    const response = await API.get("/auctioneer/incoming/summary", { params: { includeSalvage: "1" } });
    const payload = asRecord(unwrap(response.data));
    return {
      availableCount: Math.max(0, Number(payload.availableCount) || 0),
    };
  },

  async getCapturePermission(contractId: string): Promise<AuctioneerCapturePermission> {
    const response = await API.get(
      `/auctioneer/contracts/${encodeURIComponent(contractId)}/capture-permission`
    );
    const raw = asRecord(unwrap(response.data));
    const reopen = asRecord(raw.reopen);
    if (asRecord(response.data).success !== true || typeof reopen.allowed !== "boolean" ||
      (raw.contractId !== undefined && raw.contractId !== contractId)) {
      throw new Error("Re-open permission could not be confirmed.");
    }
    return {
      ...reopenMetadata(raw, {}),
      confirmationPending: raw.confirmationPending === true,
      reopen: {
        allowed: reopen.allowed === true,
        reason: typeof reopen.reason === "string" ? reopen.reason : null,
        reopenUntil: typeof reopen.reopenUntil === "string" && Number.isFinite(Date.parse(reopen.reopenUntil))
          ? reopen.reopenUntil : null,
      },
    };
  },

  async reopenContractPart(contractId: string): Promise<AuctioneerContractReopen> {
    const response = await API.post(
      `/auctioneer/contracts/${encodeURIComponent(contractId)}/reopen`,
      {},
      { _retry: true, timeout: 30_000 } as RetriableAxiosConfig
    );
    const raw = asRecord(unwrap(response.data));
    const revision = accessRevision(raw.accessRevision);
    if (asRecord(response.data).success !== true || raw.contractId !== contractId ||
      typeof raw.reopened !== "boolean" || typeof raw.alreadyOpen !== "boolean" ||
      raw.reopened === raw.alreadyOpen || revision === undefined) {
      throw new Error("Re-opening was not confirmed.");
    }
    return { contractId, reopened: raw.reopened, alreadyOpen: raw.alreadyOpen, accessRevision: revision };
  },

  async claim(cycleKey: string, reportType: AuctioneerReportType) {
    const url = `/auctioneer/incoming/${encodeURIComponent(cycleKey)}/claim`;
    const response = reportType === "salvage"
      ? await API.post(url, { reportType }, { _retry: true } as RetriableAxiosConfig)
      : await API.post(url, { reportType });
    const claimed = normalizeSetup(response.data);
    if (
      claimed.workItemId &&
      (!claimed.contract.id || !claimed.contract.contractNo)
    ) {
      return AuctioneerService.getSetup(claimed.workItemId);
    }
    return claimed;
  },

  async getSetup(workItemId: string, options?: { signal?: AbortSignal }) {
    const response = await API.get(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/setup`,
      options
    );
    return normalizeSetup(response.data);
  },

  async continueWorkItem(
    workItemId: string,
    reportId: string
  ): Promise<AuctioneerWorkItemSetup> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/continue`,
      { reportId }
    );
    return normalizeSetup(response.data);
  },
  /**
   * Returns listed Proposal items the appraiser could not find to Auctioneer
   * at once, as not found (owner 2026-10-28). Not replayed automatically: the
   * server answers a repeat harmlessly, but the person decides to repeat it.
   */
  async markProposalItemsNotFound(
    workItemId: string,
    lineIds: string[]
  ): Promise<{ notFound: string[]; remainsInAssetInsight: boolean | null; setup: AuctioneerWorkItemSetup }> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/proposal-items/not-found`,
      { lineIds },
      { _retry: true, timeout: 30_000 } as RetriableAxiosConfig
    );
    const raw = asRecord(unwrap(response.data));
    if (asRecord(response.data).success !== true || !Array.isArray(raw.notFound)) {
      throw new Error("Auctioneer did not confirm the not-found items. Refresh the Proposal before trying again.");
    }
    const setup = normalizeSetup(raw.setup);
    const requested = new Set(lineIds);
    const confirmed = new Set(raw.notFound.filter((lineId): lineId is string => typeof lineId === "string"));
    // An idempotent answer may contain no new returns: its refreshed setup
    // must then explicitly confirm each requested item as already not found.
    const alreadyNotFound = new Set(setup.proposalList?.items.filter((item) => item.state === "not_found").map((item) => item.lineId));
    if (setup.workItemId !== workItemId || requested.size !== lineIds.length ||
      !lineIds.length || raw.notFound.some((lineId) => typeof lineId !== "string" || !requested.has(lineId)) ||
      lineIds.some((lineId) => !confirmed.has(lineId) && !alreadyNotFound.has(lineId))) {
      throw new Error("Auctioneer did not confirm the not-found items. Refresh the Proposal before trying again.");
    }
    return {
      notFound: [...confirmed],
      remainsInAssetInsight:
        typeof raw.remainsInAssetInsight === "boolean" ? raw.remainsInAssetInsight : null,
      setup,
    };
  },

  async releaseClaim(workItemId: string) {
    await API.delete(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/claim`
    );
  },

  /** Takes a report whose lot the office deleted out of Incoming; it stays in My Reports. */
  async removeFromIncoming(workItemId: string) {
    await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/remove-from-incoming`
    );
  },

  /**
   * Change report type (owner, 2026-12-09): the job's report is copied into
   * the other type, which opens at Preview, and the job moves to it. Allowed
   * until Send to Auctioneer; the server refuses it after that.
   */
  async changeReportType(
    workItemId: string,
    reportId: string,
    reportType: "asset" | "lotListing"
  ): Promise<{ workItemId: string; reportId: string; reportType: "asset" | "lotListing"; previousReportId: string }> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/report-type`,
      { reportType, reportId },
      { timeout: 60_000 }
    );
    const raw = asRecord(unwrap(response.data));
    if (asRecord(response.data).success !== true || raw.workItemId !== workItemId ||
      raw.reportType !== reportType || typeof raw.reportId !== "string" || !raw.reportId ||
      raw.previousReportId !== reportId) {
      throw new Error("The report type change was not confirmed. Refresh Reports to check the report before trying again.");
    }
    return { workItemId, reportId: raw.reportId, reportType, previousReportId: reportId };
  },

  /**
   * Sends an Appraisal's approved and released report PDF to Auctioneer: the
   * user's Send (owner 2026-12-05), and Retry after a failure (2026-12-03).
   * Auctioneer files the same PDF once, so repeating it is harmless; the
   * answer is the outcome, failed included.
   */
  async sendSalvageReturn(
    workItemId: string
  ): Promise<{ workItemId: string; status: AuctioneerIncomingStatus; salvageReturn: AuctioneerSalvageReturn }> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/salvage-report/send`,
      {},
      { _retry: true, timeout: 120_000 } as RetriableAxiosConfig,
    );
    const raw = asRecord(unwrap(response.data));
    const salvageReturn = normalizeSalvageReturn(raw.salvageReturn);
    const status = normalizeStatus(raw.status);
    if (asRecord(response.data).success !== true || raw.workItemId !== workItemId || !salvageReturn ||
        (salvageReturn.state === "sent" ? status !== "sent" : status !== "report_created")) {
      throw new Error("Auctioneer 2.0 did not confirm the report. Refresh Incoming before trying again.");
    }
    return { workItemId, status, salvageReturn };
  },

  /*
     A whole-contract Proposal shared by several people (owner 2026-12-11): a
     person sends their Asset report to the Originator instead of to
     Auctioneer 2.0, and may take it back until the merged report is sent; the
     Originator merges what was sent into one report. A refusal arrives as the
     server's own message; an answer that does not confirm the step is refused.
  */
  async sendToOriginator(workItemId: string): Promise<{ workItemId: string; sentToOriginator: { name: string; at: string } }> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/send-to-originator`,
      {}
    );
    const raw = asRecord(unwrap(response.data));
    const sent = asRecord(raw.sentToOriginator);
    const at = sharedProposalTime(sent.at);
    if (asRecord(response.data).success !== true || raw.workItemId !== workItemId || !at) {
      throw new Error("Sending your report was not confirmed. Refresh Incoming before trying again.");
    }
    return { workItemId, sentToOriginator: { name: sharedProposalName(sent.name) ?? "", at } };
  },

  async takeBackFromOriginator(workItemId: string): Promise<{ workItemId: string; takenBack: true }> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/take-back-from-originator`,
      {}
    );
    const raw = asRecord(unwrap(response.data));
    if (asRecord(response.data).success !== true || raw.workItemId !== workItemId || raw.takenBack !== true) {
      throw new Error("Taking your report back was not confirmed. Refresh Incoming before trying again.");
    }
    return { workItemId, takenBack: true };
  },

  async mergeReceived(workItemId: string): Promise<AuctioneerOriginatorMerge> {
    const response = await API.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/merge-received`,
      {}
    );
    const raw = asRecord(unwrap(response.data));
    const reportId = sharedProposalId(raw.reportId);
    if (asRecord(response.data).success !== true || raw.workItemId !== workItemId || !reportId) {
      throw new Error("The merged report was not confirmed. Refresh Incoming before trying again.");
    }
    const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);
    return {
      workItemId,
      reportId,
      status: textValue(raw.status),
      resumed: raw.resumed === true,
      sourceCount: count(raw.sourceCount),
      mergedFrom: (Array.isArray(raw.mergedFrom) ? raw.mergedFrom : [])
        .map(sharedProposalName)
        .filter((name): name is string => Boolean(name)),
      lotCount: count(raw.lotCount),
    };
  },

  async getDeliveries(): Promise<AuctioneerDeliverySummary[]> {
    const response = await API.get("/auctioneer/deliveries");
    const payload = unwrap(response.data);
    const record = asRecord(payload);
    const values = Array.isArray(payload)
      ? payload
      : record.items ?? record.deliveries ?? [];
    return (Array.isArray(values) ? values : []).map(normalizeDelivery);
  },

  async sendDelivery(
    workItemId: string,
    input: AuctioneerSendDeliveryInput
  ): Promise<AuctioneerDeliverySummary> {
    const response = await API.post(
      `/auctioneer/deliveries/${encodeURIComponent(workItemId)}/send`,
      input
    );
    return normalizeDelivery(unwrap(response.data));
  },

  async reconcileDelivery(
    workItemId: string,
    input: AuctioneerReconcileDeliveryInput
  ): Promise<AuctioneerDeliverySummary> {
    const response = await API.post(
      `/auctioneer/deliveries/${encodeURIComponent(workItemId)}/reconcile`,
      input
    );
    return normalizeDelivery(unwrap(response.data));
  },

  /**
   * Close the signed-in user's own part of a contract without sending
   * anything. The server takes the user from the session, so nothing about
   * who is closing is sent from here.
   */
  async closeContractPart(
    contractId: string,
    revision?: string | number
  ): Promise<AuctioneerContractPartClose> {
    if (revision !== undefined && accessRevision(revision) === undefined) {
      throw new Error("Contract access changed. Refresh Reports before closing your part.");
    }
    const response = await API.post(
      `/auctioneer/contracts/${encodeURIComponent(contractId)}/close-my-part`,
      revision === undefined ? {} : { accessRevision: revision },
      { _retry: true, timeout: 30_000 } as RetriableAxiosConfig
    );
    const raw = asRecord(unwrap(response.data));
    // An empty/mismatched success is not a receipt for closing this contract.
    // Do not replay a lifecycle mutation automatically after authentication errors.
    if (
      asRecord(response.data).success !== true || raw.contractId !== contractId ||
      typeof raw.closedAt !== "string" || !Number.isFinite(Date.parse(raw.closedAt)) ||
      typeof raw.taskCompleted !== "boolean" || typeof raw.alreadyCompleted !== "boolean" ||
      (raw.taskCompleted !== true && raw.userStatus !== "completed" && raw.userStatus !== "revoked")
    ) {
      throw new Error("Contract completion was not confirmed. Refresh Reports to check its status before trying again.");
    }
    return {
      contractId,
      contractNo: textValue(raw.contractNo) || undefined,
      closedAt: raw.closedAt,
      taskCompleted: raw.taskCompleted === true,
      alreadyCompleted: raw.alreadyCompleted === true,
      userStatus:
        typeof raw.userStatus === "string" && raw.userStatus.trim()
          ? raw.userStatus.trim()
          : null,
    };
  },
};

export default AuctioneerService;

/**
 * One arrival send carries up to 100 MB of photos (owner, 2026-12-10), the
 * same as the server's own check. The production gateway (nginx
 * client_max_body_size) must allow a little more than that; it stops a larger
 * request before the server, and its refusal has no CORS headers, so the
 * browser reports only "Network Error". Until 2026-12-10 the gateway stopped
 * anything over 32 MB.
 */
export const ARRIVAL_SEND_GATEWAY_LIMIT_BYTES = 100 * 1024 * 1024;

const arrivalMegabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;

/**
 * Arrival photos (owner, 2026-12-09): say what went wrong, not only that it
 * did. The server's own reason first; then too large, timed out, connection
 * lost, or the error number.
 */
export function arrivalPhotoSendErrorMessage(error: unknown, files: { size: number }[]): string {
  const kept = "Your photos are still here.";
  const value = asRecord(error);
  const response = asRecord(value.response);
  const body = asRecord(response.data);
  const serverMessage = typeof body.message === "string" ? body.message.trim() : "";
  if (serverMessage && serverMessage.length < 1000 && !/<!doctype|<html/i.test(serverMessage)) return serverMessage;
  const transport = value.isAxiosError === true || value.request != null || value.response != null;
  const message = typeof value.message === "string" ? value.message : "";
  if (!transport) {
    return error instanceof Error && message.trim()
      ? message.trim()
      : `The arrival photos could not be confirmed. ${kept} Check the request in Incoming before retrying.`;
  }
  const status = typeof response.status === "number" ? response.status : undefined;
  const bytes = files.reduce((sum, file) => sum + (Number.isFinite(file.size) ? file.size : 0), 0);
  const tooBig = bytes > ARRIVAL_SEND_GATEWAY_LIMIT_BYTES;
  const photos = `${files.length} photo${files.length === 1 ? "" : "s"}`;
  if (status === 413 || (status === undefined && tooBig)) {
    return `${tooBig
      ? `These ${photos} are ${arrivalMegabytes(bytes)} together, more than the server accepts in one send (${arrivalMegabytes(ARRIVAL_SEND_GATEWAY_LIMIT_BYTES)}).`
      : `These ${photos} are too large to send together.`} They were not sent. Use smaller copies of the photos, or fewer photos: each arrival request takes one set of photos. ${kept}`;
  }
  if (status === undefined && (value.code === "ETIMEDOUT" || /timeout|timed out/i.test(message))) {
    return `Sending took longer than 10 minutes and was stopped, so the photos are not confirmed. Check the request in Incoming: if the photos are not there, send again on a stronger connection. ${kept}`;
  }
  if (status === undefined) {
    return `The connection was lost while sending, so the photos are not confirmed. Check the request in Incoming: if the photos are not there, send again on a stronger connection. ${kept}`;
  }
  return `The server did not confirm the photos (error ${status}). Check the request in Incoming before sending again: the photos may have arrived. ${kept}`;
}
