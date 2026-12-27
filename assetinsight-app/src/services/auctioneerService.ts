import api from './api';
import type { UploadContinuationReservation } from './durableContinuationTypes';
import { captureAuthOperation } from './authSessionOperation';
import { normalizeReportCurrency } from '../utils/reportCurrency';

export type AuctioneerReportType = 'asset' | 'lotListing';
/**
 * What an Incoming card may be claimed as: the two capture forms, and Salvage
 * for an Appraisal pushed to one person (owner 2026-12-19). A Salvage report
 * is made in the Salvage form, never as a draft or a continuation, so it has
 * its own setup (AuctioneerSalvageSetup).
 */
export type AuctioneerClaimType = AuctioneerReportType | 'salvage';
export type AuctioneerWorkItemStatus =
  | 'available'
  | 'claimed'
  | 'report_created'
  | 'sent'
  | 'abandoned';

/*
  "salvageAppraisal" (owner 2026-12-03, renamed Appraisal 2026-12-04): an
  Appraisal Auctioneer 2.0 pushed to this user. It is worked as an Asset
  report, one per person, and its approved and released PDF goes back to the
  contract when the user sends it. Riley saw contract 826095 on the website
  but not on the phone (2026-12-07): the app had never asked for these rows.
*/
export type AuctioneerIncomingKind = 'scheduleA' | 'unknown' | 'salvageAppraisal';

/** Where an Appraisal's report stands on its way back to Auctioneer 2.0. */
export type AuctioneerAppraisalReturnState =
  | 'awaiting_approval'
  | 'ready'
  | 'pending'
  | 'sending'
  | 'failed'
  | 'sent';
export interface AuctioneerAppraisalReturn {
  state: AuctioneerAppraisalReturnState;
  error?: string;
  sentAt?: string;
  /** Went back with another report (the merged one, or another person's returned first). */
  withAnotherReport?: true;
}

/** Another person the same Appraisal was pushed to. */
export interface AuctioneerAlsoWith {
  id: string;
  name?: string;
}

/** A report another person sent this Originator to merge. */
export interface AuctioneerSharedProposalReceived {
  workItemId: string;
  fromName: string;
  reportId: string;
  at: string;
  merged: boolean;
}

/**
 * A Proposal shared by several people (owner 2026-12-11). Everyone claims
 * their own copy; when done they send their report to the Originator, who
 * merges them into one report, gets that approved and sends it to Auctioneer
 * 2.0. "The 'Send to Originator' button will only show when it is
 * applicable": the server decides, with canSendToOriginator.
 */
export interface AuctioneerSharedProposal {
  originator: { id: string; name: string; isMe: boolean };
  /** Show "Send to <name>" only when this is true. */
  canSendToOriginator?: true;
  /**
   * This person already sent their report to the Originator. merged: the
   * Originator's current merged report contains it, so it can no longer be
   * taken back.
   */
  sentToOriginator?: { at: string; merged?: true };
  /** Only on the Originator's own row: the reports sent to them. */
  received?: AuctioneerSharedProposalReceived[];
  /** Only on the Originator's own row: their current merged report. */
  merged?: { reportId: string; at: string };
}

export interface AuctioneerSendToOriginatorResult {
  workItemId: string;
  originatorId?: string;
  sentToOriginator: { name: string; at: string };
}

export interface AuctioneerTakeBackResult {
  workItemId: string;
  takenBack: true;
  originatorId?: string;
}

export interface AuctioneerMergeReceivedResult {
  workItemId: string;
  reportId: string;
  status: string;
  /** An identical earlier merge was picked up again. */
  resumed: boolean;
  sourceCount: number;
  mergedFrom: string[];
  lotCount: number;
  conflictCount: number;
}

/** One Schedule A item of an Appraisal, as Auctioneer 2.0 pushed it. */
export interface AuctioneerAppraisalItem {
  id: string;
  itemNumber: number;
  year?: string;
  make?: string;
  model?: string;
  serialNumber?: string;
  description?: string;
  hoursShowing?: string;
  odometerShowing?: string;
}

/** Who an Appraisal is for, as Auctioneer 2.0 sent it. */
export interface AuctioneerAppraisalCustomer {
  name?: string;
  company?: string;
  email?: string;
  phone?: string;
  address?: string;
}

/**
 * An Appraisal's own items; the Asset form starts with one lot per item. The
 * contract's other details fill the Salvage form (owner 2026-12-19).
 */
export interface AuctioneerAppraisal {
  items: AuctioneerAppraisalItem[];
  contractNumber?: string;
  contractDate?: string;
  sentAt?: string;
  currency?: 'CAD' | 'USD';
  customer?: AuctioneerAppraisalCustomer;
}

/**
 * The Incoming list. staleSince (an ISO time) is set when Auctioneer 2.0 was
 * too slow or unreachable and the server sent the last list it loaded.
 */
export type AuctioneerIncomingList = AuctioneerIncomingItem[] & { staleSince?: string };

export function isAppraisal(item: { kind?: string } | null | undefined): boolean {
  return item?.kind === 'salvageAppraisal';
}

export interface AuctioneerIncomingItem {
  cycleKey: string;
  workItemId?: string;
  contractId: string;
  contractNo: string;
  customerName: string;
  consignorName?: string;
  salespersonName?: string;
  description?: string;
  eventId?: string;
  eventTitle: string;
  eventDate?: string;
  location: string;
  kind: AuctioneerIncomingKind;
  /** For an Appraisal: its number of Schedule A items. */
  lotCount: number;
  status: AuctioneerWorkItemStatus;
  claimedByMe?: boolean;
  /** Sent only for the signed-in user's own claim. */
  claimedBy?: { id: string; name?: string };
  /** "salvage" only for an Appraisal claimed as a Salvage report. */
  selectedReportType?: AuctioneerClaimType;
  /**
   * An available Appraisal's choices (owner 2026-12-19): Asset and Salvage
   * when it was pushed to one person, Asset only when to several (their
   * reports merge). Absent from an older server: Asset only.
   */
  reportTypes?: AuctioneerClaimType[];
  /** An Appraisal's report on its way back to Auctioneer 2.0. */
  salvageReturn?: AuctioneerAppraisalReturn;
  /** An Appraisal pushed to several people: the others. */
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
   * A whole-contract Proposal pushed to several people that has an Originator
   * (owner 2026-12-11): the salesperson named on it, who merges everyone's
   * reports into one and sends that one to Auctioneer 2.0.
   */
  sharedProposal?: AuctioneerSharedProposal;
  reopenUntil?: string | null;
  eventTime?: string | null;
  eventClosed?: boolean;
  accessRevision?: string | number;
  /**
   * owner 2026-10-28: a Proposal worked from its uploaded Schedule A list.
   * lotCount is then this user's outstanding listed items. Only ever true.
   */
  proposalList?: boolean;
}

/**
 * Is this Incoming row the signed-in user's own work (so Continue capture /
 * View report may open it)?
 *
 * The server only started sending claimedByMe on 2026-11-27. Before that this
 * screen read every user's own claimed, report-created or re-opened contract
 * as someone else's ("This work is not available to open"; contract 825976).
 * Like the website's isMine, fall back to what the server has always sent,
 * and only for the current user's own work: claimedBy and workItemId.
 */
export function isOwnIncomingWork(
  item: Pick<AuctioneerIncomingItem, 'claimedByMe' | 'claimedBy' | 'workItemId'>,
  ownerId: string | null | undefined
): boolean {
  const claimant =
    item.claimedBy && typeof item.claimedBy === 'object' && typeof item.claimedBy.id === 'string'
      ? item.claimedBy.id.trim().toLowerCase()
      : '';
  if (ownerId && claimant && claimant !== ownerId.trim().toLowerCase()) return false;
  if (typeof item.claimedByMe === 'boolean') return item.claimedByMe;
  if (!ownerId) return false;
  return Boolean(claimant) || (typeof item.workItemId === 'string' && item.workItemId.trim().length > 0);
}

export interface AuctioneerCapturePermission {
  reopen: { allowed: boolean; reason: string | null; reopenUntil: string | null };
  accessRevision?: string | number;
  eventTime?: string | null;
  eventClosed?: boolean;
  confirmationPending?: boolean;
}

export interface AuctioneerReopenReceipt {
  contractId: string;
  reopened: boolean;
  alreadyOpen: boolean;
  accessRevision: string | number;
}

export interface AuctioneerSourceLot {
  sourceKey: string;
  lotId?: string;
  submissionId?: string;
  lotNumber?: string;
  title?: string;
  description?: string;
  categories?: string;
  /**
   * owner 2026-10-28: the Schedule A item this source lot comes from, and
   * whether that item is ticked "Several lots" in Auctioneer 2.0.
   * parseAuctioneerSetup always sets severalLots (false on older servers); the
   * line and title are present only when the server knows them.
   */
  severalLots?: boolean;
  scheduleALineId?: string;
  scheduleAItemTitle?: string;
}

/**
 * A Schedule A item ticked "Several lots" that already has its Auctioneer lot
 * (owner 2026-10-28). parentLotId is what a lot sends as
 * schedule_a_parent_lot_id to say which item it belongs to.
 */
export interface AuctioneerScheduleAChoice {
  lineId: string;
  title: string;
  parentLotId: string;
}

/**
 * Where one listed Proposal item stands for this user (owner 2026-10-28):
 *   outstanding      still to be captured: the form offers it;
 *   in_other_report  one of this user's other reports, not yet sent, has it;
 *   returned         Auctioneer already holds a return for it (green);
 *   not_found        this user returned it as not found (red).
 */
export type AuctioneerProposalItemState = 'outstanding' | 'in_other_report' | 'returned' | 'not_found';

/**
 * One item of a Proposal's Schedule A list pushed to this user. A report lot
 * that captures it sends sourceKey as its source_key; a lot without one is an
 * item that was not on the list (blue).
 */
export interface AuctioneerProposalItem {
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
}

export interface AuctioneerProposalList {
  items: AuctioneerProposalItem[];
}

/** What returning listed items as not found sent back (owner 2026-10-28). */
export interface AuctioneerProposalNotFoundResult {
  /** The items this request returned; an item already not found is not repeated. */
  notFound: string[];
  /** Whether the Proposal still waits in Asset Insight for other listed items; null when unknown. */
  remainsInAssetInsight: boolean | null;
  setup: AuctioneerWorkItemSetup;
}

export interface AuctioneerWorkItemSetup {
  workItemId: string;
  cycleKey: string;
  kind: AuctioneerIncomingKind;
  reportType: AuctioneerReportType;
  clientSubmissionId?: string;
  status?: AuctioneerWorkItemStatus;
  reportId?: string | null;
  canResumeUpload?: boolean;
  contract: {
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
  /**
   * owner 2026-10-28: true when this is a lot without its own Schedule A line
   * (kind "unknown") on a contract that has a Schedule A. Its lots are not sent
   * until the appraiser chooses one of scheduleAChoices (Schedule A order; the
   * server refreshes the list on every setup read). parseAuctioneerSetup always
   * sets both; they are optional because a draft saved by an older app keeps an
   * offline snapshot without them.
   */
  requiresScheduleAItem?: boolean;
  scheduleAChoices?: AuctioneerScheduleAChoice[];
  /**
   * owner 2026-12-23 (contract 826131): an assigned lot (kind "scheduleA")
   * whose contract has an "Unknown Number of Lots" in Auctioneer 2.0. The form
   * may add as many lots as there are. Absent on every other work item.
   */
  unknownNumberOfLots?: true;
  /**
   * owner 2026-10-28: present only for a Proposal worked from its uploaded
   * Schedule A list (kind "unknown", no lots of its own). The form seeds one
   * lot per outstanding item and may add items that were not listed. Absent on
   * every other work item, which then behaves exactly as before.
   */
  proposalList?: AuctioneerProposalList;
  /** Present only for an Appraisal (kind "salvageAppraisal"). */
  salvageAppraisal?: AuctioneerAppraisal;
}

const record =(value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown): value is string => typeof value === 'string';
const id = (value: unknown): value is string => text(value) && value.trim().length > 0;
const accessRevision = (value: unknown): value is string | number =>
  (id(value) && value.length <= 200) ||
  (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);

// Rendered Completed cards load lazily; cap provider checks during fast scrolling.
let activePermissionReads = 0;
const permissionWaiters: (() => void)[] = [];
async function withPermissionSlot<T>(read: () => Promise<T>): Promise<T> {
  if (activePermissionReads >= 4) await new Promise<void>((resolve) => permissionWaiters.push(resolve));
  else activePermissionReads += 1;
  try {
    return await read();
  } finally {
    const next = permissionWaiters.shift();
    if (next) next();
    else activePermissionReads -= 1;
  }
}

export function parseAuctioneerSetup(value: unknown): AuctioneerWorkItemSetup {
  // An Appraisal claimed as a Salvage report opens the Salvage form, never a
  // capture form: Incoming reads it with getSalvageSetup.
  if (record(value) && value.kind === 'salvageAppraisal' && value.reportType === 'salvage') {
    throw new Error(APPRAISAL_SALVAGE_SETUP);
  }
  if (
    !record(value) ||
    !id(value.workItemId) ||
    !id(value.cycleKey) ||
    !['scheduleA', 'unknown', 'salvageAppraisal'].includes(String(value.kind)) ||
    (value.kind === 'salvageAppraisal' && value.reportType !== 'asset') ||
    !['asset', 'lotListing'].includes(String(value.reportType)) ||
    !record(value.contract) ||
    !id(value.contract.id) ||
    !id(value.contract.contractNo) ||
    ![
      'customerName',
      'consignorName',
      'salespersonName',
      'description',
      'eventTitle',
      'location',
      'eventId',
      'eventDate',
      'categories',
    ].every(
      (key) =>
        (value.contract as Record<string, unknown>)[key] == null ||
        text((value.contract as Record<string, unknown>)[key])
    ) ||
    !Array.isArray(value.lots) ||
    !value.lots.every((lot) => record(lot) && id(lot.sourceKey)) ||
    (value.clientSubmissionId != null && !id(value.clientSubmissionId)) ||
    (value.reportId != null && !id(value.reportId)) ||
    (value.canResumeUpload != null && typeof value.canResumeUpload !== 'boolean') ||
    (value.status != null &&
      !['available', 'claimed', 'report_created', 'sent', 'abandoned'].includes(
        String(value.status)
      ))
  ) {
    throw new Error('The Auctioneer work-item setup is incomplete. Reload Incoming and try again.');
  }
  // The raw list never passes through unchecked: either the normalized one or none.
  const {
    proposalList: rawProposalList,
    salvageAppraisal: rawAppraisal,
    salvageReturn: _salvageReturn,
    alsoWith: _alsoWith,
    unknownNumberOfLots,
    ...fields
  } = value;
  const proposalList = parseProposalList(rawProposalList);
  const salvageAppraisal = value.kind === 'salvageAppraisal' ? parseAppraisal(rawAppraisal) : undefined;
  return {
    ...fields,
    contract: {
      ...value.contract,
      customerName: value.contract.customerName || '',
      eventTitle: value.contract.eventTitle || '',
      location: value.contract.location || '',
      // Only a three-letter code; anything else leaves the form's own detection in charge.
      currency: normalizeReportCurrency(value.contract.currency) || undefined,
    },
    lots: (value.lots as Record<string, unknown>[]).map(parseSourceLotScheduleA),
    // Older servers send neither field: nothing is required and nothing is offered.
    requiresScheduleAItem: value.requiresScheduleAItem === true,
    scheduleAChoices: parseScheduleAChoices(value.scheduleAChoices),
    ...(value.kind === 'scheduleA' && unknownNumberOfLots === true ? { unknownNumberOfLots: true } : {}),
    ...(proposalList ? { proposalList } : {}),
    ...(salvageAppraisal ? { salvageAppraisal } : {}),
  } as unknown as AuctioneerWorkItemSetup;
}

export const APPRAISAL_SALVAGE_SETUP =
  'This Appraisal is a Salvage report. Refresh Incoming and open it there.';

/**
 * What the Salvage form needs to make an Appraisal's report (owner
 * 2026-12-19): the work item it belongs to, the submission id the server
 * checks against it, and the contract's details to fill the form.
 */
export interface AuctioneerSalvageSetup {
  workItemId: string;
  cycleKey: string;
  kind: 'salvageAppraisal';
  reportType: 'salvage';
  clientSubmissionId: string;
  status?: AuctioneerWorkItemStatus;
  reportId?: string | null;
  contract: { id: string; contractNo: string; customerName: string; location: string };
  salvageAppraisal: AuctioneerAppraisal;
}

export function parseSalvageSetup(value: unknown): AuctioneerSalvageSetup {
  if (
    !record(value) ||
    value.kind !== 'salvageAppraisal' ||
    value.reportType !== 'salvage' ||
    !id(value.workItemId) ||
    !id(value.cycleKey) ||
    !id(value.clientSubmissionId) ||
    !record(value.contract) ||
    !id(value.contract.id) ||
    !id(value.contract.contractNo) ||
    (value.reportId != null && !id(value.reportId)) ||
    (value.status != null &&
      !['available', 'claimed', 'report_created', 'sent', 'abandoned'].includes(String(value.status)))
  ) {
    throw new Error('The Appraisal setup is incomplete. Reload Incoming and try again.');
  }
  return {
    workItemId: value.workItemId,
    cycleKey: value.cycleKey,
    kind: 'salvageAppraisal',
    reportType: 'salvage',
    clientSubmissionId: value.clientSubmissionId,
    ...(value.status != null ? { status: value.status as AuctioneerWorkItemStatus } : {}),
    reportId: id(value.reportId) ? value.reportId : null,
    contract: {
      id: value.contract.id,
      contractNo: value.contract.contractNo,
      customerName: text(value.contract.customerName) ? value.contract.customerName : '',
      location: text(value.contract.location) ? value.contract.location : '',
    },
    salvageAppraisal: parseAppraisal(value.salvageAppraisal),
  };
}

export function isEditableSalvageSetup(setup: AuctioneerSalvageSetup): boolean {
  return setup.status === 'claimed' && !setup.reportId && Boolean(setup.clientSubmissionId);
}

const CLAIM_TYPES: readonly AuctioneerClaimType[] = ['asset', 'lotListing', 'salvage'];
/** An Appraisal row's offered types, in the server's order; Asset only when none are named. */
function parseReportTypes(value: unknown): AuctioneerClaimType[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const types = CLAIM_TYPES.filter((type) => value.includes(type));
  return types.length ? types : undefined;
}

/** A trimmed, non-blank string or number (Auctioneer may send a year as a number), or nothing. */
function appraisalField<K extends string>(key: K, value: unknown): Partial<Record<K, string>> {
  const textValue =
    typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? String(value).trim() : '';
  return textValue ? ({ [key]: textValue } as Record<K, string>) : {};
}

/** An Appraisal's items, as the website reads them; a malformed item keeps its place. */
function parseAppraisalCustomer(value: unknown): AuctioneerAppraisalCustomer | undefined {
  if (!record(value)) return undefined;
  const customer = {
    ...appraisalField('name', value.name),
    ...appraisalField('company', value.company),
    ...appraisalField('email', value.email),
    ...appraisalField('phone', value.phone),
    ...appraisalField('address', value.address),
  };
  return Object.keys(customer).length ? customer : undefined;
}

function parseAppraisal(value: unknown): AuctioneerAppraisal {
  const source = record(value) ? value : {};
  const customer = parseAppraisalCustomer(source.customer);
  const details = {
    ...appraisalField('contractNumber', source.contractNumber),
    ...appraisalField('contractDate', source.contractDate),
    ...appraisalField('sentAt', source.sentAt),
    ...(source.currency === 'USD' ? { currency: 'USD' as const } : source.currency === 'CAD' ? { currency: 'CAD' as const } : {}),
    ...(customer ? { customer } : {}),
  };
  const items = (record(value) && Array.isArray(value.items) ? value.items : []).slice(0, 500).map(
    (entry: unknown, index: number): AuctioneerAppraisalItem => {
      const item = record(entry) ? entry : {};
      const itemNumber = Number(item.itemNumber);
      return {
        id: id(item.id) ? item.id.trim() : `item-${index + 1}`,
        itemNumber: Number.isInteger(itemNumber) && itemNumber > 0 ? itemNumber : index + 1,
        ...appraisalField('year', item.year),
        ...appraisalField('make', item.make),
        ...appraisalField('model', item.model),
        ...appraisalField('serialNumber', item.serialNumber),
        ...appraisalField('description', item.description),
        ...appraisalField('hoursShowing', item.hoursShowing),
        ...appraisalField('odometerShowing', item.odometerShowing),
      };
    }
  );
  return { items, ...details };
}

const APPRAISAL_RETURN_STATES: readonly AuctioneerAppraisalReturnState[] = [
  'awaiting_approval', 'ready', 'pending', 'sending', 'failed', 'sent',
];

function parseAppraisalReturn(value: unknown): AuctioneerAppraisalReturn | undefined {
  if (!record(value) || !APPRAISAL_RETURN_STATES.includes(value.state as AuctioneerAppraisalReturnState)) return undefined;
  return {
    state: value.state as AuctioneerAppraisalReturnState,
    ...(id(value.error) && value.error.length < 500 ? { error: value.error.trim() } : {}),
    ...(id(value.sentAt) ? { sentAt: value.sentAt } : {}),
    ...(value.withAnotherReport === true ? { withAnotherReport: true as const } : {}),
  };
}

/** The other people an Appraisal went to; anyone without an id is dropped. */
function parseAlsoWith(value: unknown): AuctioneerAlsoWith[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const people = value
    .filter((person): person is Record<string, unknown> => record(person) && id(person.id))
    .slice(0, 20)
    .map((person) => ({
      id: (person.id as string).trim(),
      ...(id(person.name) ? { name: person.name.trim() } : {}),
    }));
  return people.length ? people : undefined;
}

/** A trimmed, non-blank string of at most 200 characters, or nothing. */
const shortText = (value: unknown): string | undefined =>
  id(value) && value.length <= 200 ? value.trim() : undefined;
/** An ISO time the server sent, kept as sent, or nothing. */
const timeText = (value: unknown): string | undefined =>
  id(value) && value.length <= 100 && Number.isFinite(Date.parse(value)) ? value : undefined;

/**
 * A shared Proposal's Originator and what this person may do (owner
 * 2026-12-11), or undefined. Without a usable Originator the whole value is
 * dropped; a malformed part is left out on its own, and the Originator's
 * parts (received, merged) are read only on their own row.
 */
function parseSharedProposal(value: unknown): AuctioneerSharedProposal | undefined {
  if (!record(value) || !record(value.originator)) return undefined;
  const originatorId = shortText(value.originator.id);
  const name = shortText(value.originator.name);
  const isMe = value.originator.isMe;
  if (!originatorId || !name || typeof isMe !== 'boolean') return undefined;
  const originator = { id: originatorId, name, isMe };
  if (!isMe) {
    const sent = record(value.sentToOriginator) ? value.sentToOriginator : undefined;
    const sentAt = sent ? timeText(sent.at) : undefined;
    // Once sent, Send is never offered again.
    if (sent && sentAt) {
      return { originator, sentToOriginator: { at: sentAt, ...(sent.merged === true ? { merged: true as const } : {}) } };
    }
    return value.canSendToOriginator === true ? { originator, canSendToOriginator: true } : { originator };
  }
  const seen = new Set<string>();
  const received = (Array.isArray(value.received) ? value.received : []).slice(0, 50).flatMap(
    (entry: unknown): AuctioneerSharedProposalReceived[] => {
      if (!record(entry) || typeof entry.merged !== 'boolean') return [];
      const workItemId = shortText(entry.workItemId);
      const fromName = shortText(entry.fromName);
      const reportId = shortText(entry.reportId);
      const at = timeText(entry.at);
      if (!workItemId || !fromName || !reportId || !at || seen.has(workItemId)) return [];
      seen.add(workItemId);
      return [{ workItemId, fromName, reportId, at, merged: entry.merged }];
    }
  );
  const mergedReportId = record(value.merged) ? shortText(value.merged.reportId) : undefined;
  const mergedAt = record(value.merged) ? timeText(value.merged.at) : undefined;
  return {
    originator,
    ...(received.length ? { received } : {}),
    ...(mergedReportId && mergedAt ? { merged: { reportId: mergedReportId, at: mergedAt } } : {}),
  };
}

const PROPOSAL_ITEM_STATES: readonly AuctioneerProposalItemState[] = [
  'outstanding', 'in_other_report', 'returned', 'not_found',
];
const PROPOSAL_ITEM_TEXT_FIELDS = [
  'lotNumber', 'serialNumber', 'year', 'make', 'model', 'description',
] as const;

/**
 * A Proposal's listed items for this user (owner 2026-10-28), or undefined
 * when the setup has no list (every other work item). An item without its line
 * or source key cannot be captured or returned, so it is left out; a repeated
 * line keeps its first entry. An unknown state is read as "returned": the item
 * is then shown but never offered for capture or Not found.
 */
function parseProposalList(value: unknown): AuctioneerProposalList | undefined {
  if (!record(value)) return undefined;
  const seenLines = new Set<string>();
  const seenKeys = new Set<string>();
  const items = (Array.isArray(value.items) ? value.items : []).flatMap((item): AuctioneerProposalItem[] => {
    if (!record(item) || !id(item.lineId) || !id(item.sourceKey)) return [];
    const lineId = item.lineId.trim();
    const sourceKey = item.sourceKey.trim();
    if (seenLines.has(lineId) || seenKeys.has(sourceKey)) return [];
    seenLines.add(lineId);
    seenKeys.add(sourceKey);
    const optional: Partial<AuctioneerProposalItem> = {};
    for (const key of PROPOSAL_ITEM_TEXT_FIELDS) {
      if (id(item[key])) optional[key] = (item[key] as string).trim();
    }
    return [{
      lineId,
      sourceKey,
      title: id(item.title) ? item.title.trim() : 'Proposal item',
      ...optional,
      state: PROPOSAL_ITEM_STATES.includes(item.state as AuctioneerProposalItemState)
        ? (item.state as AuctioneerProposalItemState)
        : 'returned',
    }];
  });
  return { items };
}

// owner 2026-10-28: optional Schedule A fields of a source lot. A malformed
// line or title is left out rather than failing the whole setup.
function parseSourceLotScheduleA(lot: Record<string, unknown>): Record<string, unknown> {
  const { scheduleALineId, scheduleAItemTitle, ...rest } = lot;
  return {
    ...rest,
    severalLots: lot.severalLots === true,
    ...(id(scheduleALineId) ? { scheduleALineId } : {}),
    ...(id(scheduleAItemTitle) ? { scheduleAItemTitle: scheduleAItemTitle.trim() } : {}),
  };
}

/**
 * Keeps only complete choices (owner 2026-10-28): an entry without a line,
 * title or parent lot cannot be shown or sent. A second entry with the same
 * parent lot would send the same value, so the first one is kept.
 */
function parseScheduleAChoices(value: unknown): AuctioneerScheduleAChoice[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((choice) => {
    if (!record(choice) || !id(choice.lineId) || !id(choice.title) || !id(choice.parentLotId)) return [];
    if (seen.has(choice.parentLotId)) return [];
    seen.add(choice.parentLotId);
    return [{ lineId: choice.lineId, title: choice.title.trim(), parentLotId: choice.parentLotId }];
  });
}

export function isEditableAuctioneerSetup(
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): boolean {
  return (
    setup.reportType === type &&
    setup.status === 'claimed' &&
    !setup.reportId &&
    Boolean(setup.clientSubmissionId) &&
    (setup.kind !== 'scheduleA' || setup.lots.length > 0)
  );
}

export function validateAuctioneerSuccessor(
  previous: AuctioneerWorkItemSetup,
  next: AuctioneerWorkItemSetup
): void {
  if (
    !isEditableAuctioneerSetup(next, previous.reportType) ||
    next.workItemId === previous.workItemId ||
    next.clientSubmissionId === previous.clientSubmissionId ||
    next.contract.id !== previous.contract.id ||
    next.contract.contractNo !== previous.contract.contractNo ||
    (Boolean(previous.contract.eventId) && next.contract.eventId !== previous.contract.eventId) ||
    next.kind !== 'unknown' ||
    next.lots.length !== 0
  ) {
    throw new Error(
      'The next work item is not a fresh lot. Reload Incoming to check its status; no replacement lot was opened.'
    );
  }
}

/**
 * A lot the office asked this user to photograph on arrival (owner,
 * 2026-11-03). Auctioneer's Awaiting Arrival board makes the request; the
 * photos are watermarked, never analysed, and kept on the lot's Office Only
 * section. Same shape as the website's ArrivalPhotoRequest.
 */
export interface ArrivalPhotoRequest {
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
}

export interface ArrivalPhotoSendResult {
  sent: number;
  stored: number;
  skipped: number;
  photoCount: number;
}

const nullableText = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value : null);

/** One request row from the server, or null when it is not usable. */
export function parseArrivalPhotoRequest(value: unknown): ArrivalPhotoRequest | null {
  if (!record(value) || !id(value.requestId) || !id(value.lotId)) return null;
  return {
    requestId: value.requestId as string,
    requestedAt: nullableText(value.requestedAt),
    requestedBy: nullableText(value.requestedBy),
    lotId: value.lotId as string,
    lotNumber: nullableText(value.lotNumber),
    description: nullableText(value.description),
    serialNumber: nullableText(value.serialNumber),
    make: nullableText(value.make),
    model: nullableText(value.model),
    year: nullableText(value.year),
    location: nullableText(value.location),
    contractId: nullableText(value.contractId),
    contractNumber: nullableText(value.contractNumber),
    consignorName: nullableText(value.consignorName),
    eventNumber: nullableText(value.eventNumber),
    officeOnlyPhotoCount: Math.max(0, Number(value.officeOnlyPhotoCount) || 0),
  };
}

/**
 * A finished arrival photo request: its photos reached Auctioneer. Owner,
 * 2026-11-04: Incoming → Arrival Photos → Completed. Same shape as the
 * website's CompletedArrivalPhotoRequest.
 */
export interface CompletedArrivalPhotoRequest extends Omit<ArrivalPhotoRequest, 'officeOnlyPhotoCount'> {
  /** When Auctioneer received the first photos. */
  receivedAt: string | null;
  /** Photos Auctioneer stored on the lot from this request. */
  photoCount: number;
}

export function parseCompletedArrivalPhotoRequest(value: unknown): CompletedArrivalPhotoRequest | null {
  const base = parseArrivalPhotoRequest(value);
  if (!base || !record(value) || !Number.isSafeInteger(value.photoCount) || (value.photoCount as number) < 0) return null;
  const textFields = ['requestedAt', 'requestedBy', 'lotNumber', 'description', 'serialNumber', 'make', 'model', 'year', 'location', 'contractId', 'contractNumber', 'consignorName', 'eventNumber', 'receivedAt'];
  if (textFields.some(key => value[key] != null && typeof value[key] !== 'string')) return null;
  const { officeOnlyPhotoCount: _notOnACompletedRequest, ...rest } = base;
  return {
    ...rest,
    receivedAt: nullableText(value.receivedAt),
    photoCount: value.photoCount as number,
  };
}

class AuctioneerService {
  /**
   * This user's finished arrival photo requests, most recently sent first
   * (the newest hundred). Unsupported or malformed history is an error, never
   * a confirmed empty list.
   */
  async getCompletedArrivalPhotoRequests(): Promise<CompletedArrivalPhotoRequest[]> {
    const assertCurrent = captureAuthOperation();
    const response = await api.get('/auctioneer/arrival-photo-requests', { params: { status: 'completed' } });
    assertCurrent();
    const value = response.data?.data;
    const rows = Array.isArray(value) ? value : value?.items;
    if (response.data?.success !== true || !Array.isArray(rows)) {
      throw new Error('The completed arrival photos could not be read. Try refreshing.');
    }
    const parsed = rows.map(parseCompletedArrivalPhotoRequest);
    if (parsed.some(row => row === null)) throw new Error('The completed arrival photos could not be read. Try refreshing.');
    return parsed as CompletedArrivalPhotoRequest[];
  }

  /** This user's open arrival photo requests, newest first. */
  async getArrivalPhotoRequests(): Promise<ArrivalPhotoRequest[]> {
    const assertCurrent = captureAuthOperation();
    const response = await api.get('/auctioneer/arrival-photo-requests');
    assertCurrent();
    const value = response.data?.data;
    const rows = Array.isArray(value) ? value : value?.items;
    if (!Array.isArray(rows)) {
      throw new Error('The arrival photo requests could not be read. Try refreshing.');
    }
    return rows
      .map(parseArrivalPhotoRequest)
      .filter((row): row is ArrivalPhotoRequest => row !== null);
  }

  /**
   * Sends photos to one arrival photo request. The server watermarks them and
   * copies them to the lot's Office Only section in Auctioneer; nothing is
   * analysed and no report is made.
   */
  async sendArrivalPhotos(
    requestId: string,
    photos: { uri: string; name?: string | null; type?: string | null }[],
    onProgress?: (percent: number) => void
  ): Promise<ArrivalPhotoSendResult> {
    if (!id(requestId)) throw new Error('Choose the arrival photo request these photos are for.');
    if (!photos.length) throw new Error('Take or add the arrival photos first.');
    const assertCurrent = captureAuthOperation();
    const formData = new FormData();
    photos.forEach((photo, index) => {
      const uriName = photo.uri.split(/[\\/]/).pop() || `arrival-photo-${index + 1}.jpg`;
      formData.append('photos', {
        uri: photo.uri,
        name: photo.name || uriName,
        type: photo.type || 'image/jpeg',
      } as any);
    });
    const response = await api.post(
      `/auctioneer/arrival-photo-requests/${encodeURIComponent(requestId)}/photos`,
      formData,
      {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 10 * 60_000,
        skipAuthRefreshReplay: true,
        onUploadProgress: (progressEvent: any) => {
          try { assertCurrent(); } catch { return; }
          if (onProgress && progressEvent.total) {
            onProgress(Math.min(95, Math.round((progressEvent.loaded * 100) / progressEvent.total)));
          }
        },
      }
    );
    assertCurrent();
    const data = response.data?.data;
    if (response.data?.success !== true || !record(data) ||
        !['sent', 'stored', 'skipped', 'photoCount'].every(key => Number.isSafeInteger(data[key]) && (data[key] as number) >= 0) ||
        data.sent !== photos.length || (data.stored as number) + (data.skipped as number) !== data.sent ||
        (data.photoCount as number) < (data.stored as number)) {
      throw new Error('Auctioneer did not confirm all arrival photos. Your local photos are kept. Check Incoming before sending again.');
    }
    return data as unknown as ArrivalPhotoSendResult;
  }

  async getStatus(): Promise<{
    configured: boolean;
    enabled: boolean;
    reachable?: boolean;
    message?: string;
  }> {
    const response = await api.get('/auctioneer/status');
    const value = response.data?.data;
    if (
      !record(value) ||
      typeof value.configured !== 'boolean' ||
      typeof value.enabled !== 'boolean'
    ) {
      throw new Error('Auctioneer connection status is unavailable.');
    }
    return value as {
      configured: boolean;
      enabled: boolean;
      reachable?: boolean;
      message?: string;
    };
  }

  async getIncoming(forceRefresh = false): Promise<AuctioneerIncomingList> {
    // includeSalvage asks for this user's Appraisals too, as the website does.
    const response = await api.get('/auctioneer/incoming', {
      params: { includeSalvage: '1', ...(forceRefresh ? { refresh: true } : {}) },
    });
    const items = this.parseIncomingRows(response.data?.data);
    // Auctioneer 2.0 slow or unreachable (2026-12-07): the server's last good
    // list, and since when.
    const staleSince = response.data?.staleSince;
    return typeof staleSince === 'string' && Number.isFinite(Date.parse(staleSince))
      ? Object.assign(items, { staleSince })
      : items;
  }

  private parseIncomingRows(value: any): AuctioneerIncomingItem[] {
    const rows = Array.isArray(value) ? value : value?.items;
    if (
      !Array.isArray(rows) ||
      !rows.every(
        (row) =>
          record(row) &&
          id(row.cycleKey) &&
          id(row.contractNo) &&
          ['available', 'claimed', 'report_created', 'sent', 'abandoned'].includes(
            String(row.status)
          ) &&
          [
            'customerName',
            'consignorName',
            'salespersonName',
            'description',
            'eventTitle',
            'location',
          ].every((key) => row[key] == null || text(row[key]))
          && (row.reopenUntil == null || text(row.reopenUntil))
          && (row.eventTime == null || text(row.eventTime))
          && (row.eventClosed == null || typeof row.eventClosed === 'boolean')
          && (row.accessRevision == null || accessRevision(row.accessRevision))
      )
    ) {
      throw new Error('The Auctioneer incoming list is incomplete. Try refreshing it.');
    }
    return rows.map(({
      proposalList,
      reportTypes: rawReportTypes,
      salvageReturn: rawReturn,
      alsoWith: rawAlsoWith,
      heldBy: rawHeldBy,
      sharedProposal: rawShared,
      lotRemoved: rawRemoved,
      lotPushedAgain,
      ...row
    }) => {
      const appraisal = row.kind === 'salvageAppraisal';
      const reportTypes = appraisal ? parseReportTypes(rawReportTypes) : undefined;
      const salvageReturn = appraisal ? parseAppraisalReturn(rawReturn) : undefined;
      const alsoWith = appraisal ? parseAlsoWith(rawAlsoWith) : undefined;
      const heldByName = record(rawHeldBy) && id(rawHeldBy.name) && rawHeldBy.name.length <= 200
        ? rawHeldBy.name.trim()
        : undefined;
      const removedMessage = record(rawRemoved) && text(rawRemoved.message) ? String(rawRemoved.message).trim() : '';
      // Only a whole-contract Proposal has an Originator: never an Appraisal or a Proposal list.
      const sharedProposal = appraisal || proposalList === true ? undefined : parseSharedProposal(rawShared);
      return {
        ...row,
        customerName: row.customerName || '',
        eventTitle: row.eventTitle || '',
        location: row.location || '',
        // owner 2026-10-28: only a real true marks a Proposal list row.
        ...(proposalList === true ? { proposalList: true } : {}),
        ...(reportTypes ? { reportTypes } : {}),
        ...(salvageReturn ? { salvageReturn } : {}),
        ...(alsoWith ? { alsoWith } : {}),
        ...(heldByName ? { heldBy: { name: heldByName } } : {}),
        ...(removedMessage ? { lotRemoved: { message: removedMessage } } : {}),
        ...(lotPushedAgain === true ? { lotPushedAgain: true } : {}),
        ...(sharedProposal ? { sharedProposal } : {}),
      };
    }) as AuctioneerIncomingItem[];
  }

  /** Takes a report whose lot the office deleted out of Incoming; it stays in My Reports. */
  async removeFromIncoming(workItemId: string): Promise<void> {
    if (!id(workItemId)) throw new Error('Refresh Incoming to check this lot.');
    const assertCurrent = captureAuthOperation();
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/remove-from-incoming`,
      {}
    );
    assertCurrent();
    if (response.data?.success !== true || response.data.data?.workItemId !== workItemId) {
      throw new Error('Removing this lot was not confirmed. Refresh Incoming to check it.');
    }
  }

  /**
   * A shared Proposal (owner 2026-12-11): sends this person's report to the
   * Originator to merge. Nothing goes to Auctioneer and nothing is approved;
   * the server asks Auctioneer 2.0 whether the Originator is on the Proposal,
   * which can take a while. Sending again answers the same hand-over.
   */
  async sendToOriginator(workItemId: string): Promise<AuctioneerSendToOriginatorResult> {
    if (!id(workItemId)) throw new Error('Refresh Incoming to check this Proposal.');
    const assertCurrent = captureAuthOperation();
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/send-to-originator`,
      {},
      { timeout: 60_000 }
    );
    assertCurrent();
    const value = response.data?.data;
    const sent = record(value) && record(value.sentToOriginator) ? value.sentToOriginator : undefined;
    const at = sent ? timeText(sent.at) : undefined;
    if (response.data?.success !== true || !record(value) || value.workItemId !== workItemId || !sent || !at) {
      throw new Error('Sending your report was not confirmed. Refresh Incoming to check it before trying again.');
    }
    const originatorId = shortText(value.originatorId);
    return {
      workItemId,
      ...(originatorId ? { originatorId } : {}),
      sentToOriginator: { name: shortText(sent.name) ?? '', at },
    };
  }

  /** Takes this person's report back from the Originator, until the merged report is sent. */
  async takeBackFromOriginator(workItemId: string): Promise<AuctioneerTakeBackResult> {
    if (!id(workItemId)) throw new Error('Refresh Incoming to check this Proposal.');
    const assertCurrent = captureAuthOperation();
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/take-back-from-originator`,
      {}
    );
    assertCurrent();
    const value = response.data?.data;
    if (response.data?.success !== true || !record(value) || value.workItemId !== workItemId || value.takenBack !== true) {
      throw new Error('Taking your report back was not confirmed. Refresh Incoming to check it before trying again.');
    }
    const originatorId = shortText(value.originatorId);
    return { workItemId, takenBack: true, ...(originatorId ? { originatorId } : {}) };
  }

  /**
   * The Originator merges their own report, if they captured one, with every
   * report sent to them; the merged report becomes the one their work item
   * sends. Merging the same reports again picks up the earlier merge.
   */
  async mergeReceivedReports(workItemId: string): Promise<AuctioneerMergeReceivedResult> {
    if (!id(workItemId)) throw new Error('Refresh Incoming to check this Proposal.');
    const assertCurrent = captureAuthOperation();
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/merge-received`,
      {},
      { timeout: 120_000 }
    );
    assertCurrent();
    const value = response.data?.data;
    const reportId = record(value) ? shortText(value.reportId) : undefined;
    if (response.data?.success !== true || !record(value) || value.workItemId !== workItemId || !reportId) {
      throw new Error('The merged report was not confirmed. Refresh Incoming to check it before merging again.');
    }
    const count = (raw: unknown) => (Number.isSafeInteger(raw) && (raw as number) >= 0 ? (raw as number) : 0);
    return {
      workItemId,
      reportId,
      status: shortText(value.status) ?? '',
      resumed: value.resumed === true,
      sourceCount: count(value.sourceCount),
      mergedFrom: (Array.isArray(value.mergedFrom) ? value.mergedFrom : [])
        .slice(0, 50)
        .map(shortText)
        .filter((name): name is string => Boolean(name)),
      lotCount: count(value.lotCount),
      conflictCount: Array.isArray(value.merge_conflicts) ? value.merge_conflicts.length : 0,
    };
  }

  /**
   * Sends an Appraisal's approved and released report PDF to Auctioneer 2.0:
   * the user's Send (owner 2026-12-05), and Retry after a failed send.
   * Auctioneer files the same PDF once, so repeating it is harmless. The answer
   * is the outcome, a failed send included.
   */
  async sendAppraisalReport(workItemId: string): Promise<{
    workItemId: string;
    status: AuctioneerWorkItemStatus;
    salvageReturn: AuctioneerAppraisalReturn;
  }> {
    if (!id(workItemId)) throw new Error('Refresh Incoming to check this Appraisal.');
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/salvage-report/send`,
      {},
      { timeout: 120_000 }
    );
    const value = response.data?.data;
    const salvageReturn = record(value) ? parseAppraisalReturn(value.salvageReturn) : undefined;
    const status = record(value) ? value.status : undefined;
    if (
      response.data?.success !== true || !record(value) || value.workItemId !== workItemId || !salvageReturn ||
      (salvageReturn.state === 'sent' ? status !== 'sent' : status !== 'report_created')
    ) {
      throw new Error('Auctioneer 2.0 did not confirm the report. Refresh Incoming before trying again.');
    }
    return { workItemId, status: status as AuctioneerWorkItemStatus, salvageReturn };
  }

  async getCapturePermission(contractId: string): Promise<AuctioneerCapturePermission> {
    if (!id(contractId)) throw new Error('Refresh Incoming to check this contract.');
    const assertCurrent = captureAuthOperation();
    return withPermissionSlot(async () => {
      assertCurrent();
      const response = await api.get(
        `/auctioneer/contracts/${encodeURIComponent(contractId)}/capture-permission`
      );
      const value = response.data?.data;
      if (
        response.data?.success !== true || !record(value) || !record(value.reopen) ||
        typeof value.reopen.allowed !== 'boolean' ||
        !(value.reopen.reason === null || text(value.reopen.reason)) ||
        !(value.reopen.reopenUntil === null || text(value.reopen.reopenUntil)) ||
        (value.accessRevision != null && !accessRevision(value.accessRevision)) ||
        (value.eventTime != null && !text(value.eventTime)) ||
        (value.eventClosed != null && typeof value.eventClosed !== 'boolean') ||
        (value.confirmationPending != null && typeof value.confirmationPending !== 'boolean')
      ) throw new Error('Re-Open availability could not be verified. Refresh Incoming and try again.');
      return value as unknown as AuctioneerCapturePermission;
    });
  }

  async reopenContract(contractId: string): Promise<AuctioneerReopenReceipt> {
    if (!id(contractId)) throw new Error('Refresh Incoming to check this contract.');
    const response = await api.post(
      `/auctioneer/contracts/${encodeURIComponent(contractId)}/reopen`,
      {},
      { skipAuthRefreshReplay: true }
    );
    const value = response.data?.data;
    if (
      response.data?.success !== true || !record(value) || value.contractId !== contractId ||
      !accessRevision(value.accessRevision) ||
      !((value.reopened === true && (value.alreadyOpen === false || value.alreadyOpen == null)) ||
        (value.alreadyOpen === true && (value.reopened === false || value.reopened == null)))
    ) throw new Error('Re-Open was not confirmed. Refresh Incoming to check this contract before trying again.');
    return {
      contractId,
      reopened: value.reopened === true,
      alreadyOpen: value.alreadyOpen === true,
      accessRevision: value.accessRevision,
    };
  }

  async claim(
    cycleKey: string,
    reportType: AuctioneerReportType
  ): Promise<AuctioneerWorkItemSetup> {
    const response = await api.post(`/auctioneer/incoming/${encodeURIComponent(cycleKey)}/claim`, {
      reportType,
    });
    const value = response.data?.data;
    if (!record(value) || !id(value.workItemId))
      throw new Error(
        'The Auctioneer claim did not return a work item. Refresh Incoming before retrying.'
      );
    return this.getSetup(value.workItemId);
  }

  /** Claims an Appraisal pushed to one person as a Salvage report (owner 2026-12-19). */
  async claimSalvage(cycleKey: string): Promise<AuctioneerSalvageSetup> {
    const response = await api.post(`/auctioneer/incoming/${encodeURIComponent(cycleKey)}/claim`, {
      reportType: 'salvage',
    });
    const value = response.data?.data;
    if (!record(value) || !id(value.workItemId))
      throw new Error(
        'The Auctioneer claim did not return a work item. Refresh Incoming before retrying.'
      );
    return this.getSalvageSetup(value.workItemId);
  }

  async getSalvageSetup(workItemId: string): Promise<AuctioneerSalvageSetup> {
    const response = await api.get(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/setup`
    );
    return parseSalvageSetup(response.data?.data);
  }

  async getSetup(workItemId: string): Promise<AuctioneerWorkItemSetup> {
    const response = await api.get(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/setup`
    );
    return parseAuctioneerSetup(response.data?.data);
  }

  async continueWorkItem(workItemId: string, reportId: string): Promise<AuctioneerWorkItemSetup> {
    if (!id(workItemId) || !id(reportId))
      throw new Error('A server-accepted report is required before starting a new lot.');
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/continue`,
      { reportId }
    );
    return parseAuctioneerSetup(response.data?.data);
  }

  async continueUpload(
    workItemId: string,
    sessionId: string
  ): Promise<{ reservation: UploadContinuationReservation; setup: AuctioneerWorkItemSetup }> {
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/continue-upload`,
      { sessionId },
      { timeout: 30_000 }
    );
    const data = response.data?.data;
    if (
      !record(data) ||
      !record(data.reservation) ||
      data.reservation.status !== 'reserved' ||
      ![
        'id',
        'ownerId',
        'parentWorkItemId',
        'parentSessionId',
        'parentClientSubmissionId',
        'parentCaptureId',
        'successorWorkItemId',
      ].every((key) => id((data.reservation as Record<string, unknown>)[key]))
    ) {
      throw new Error(
        'The next-lot reservation could not be verified. Retry this same Continue request from Drafts.'
      );
    }
    return {
      reservation: data.reservation as UploadContinuationReservation,
      setup: parseAuctioneerSetup(data.setup),
    };
  }

  /**
   * Returns listed Proposal items to Auctioneer as not found (owner
   * 2026-10-28): the red outcome, for an item the user could not find. The
   * server returns them at once, with no report, and answers with the
   * refreshed setup. Needs a connection; it is never queued.
   */
  async markProposalItemsNotFound(
    workItemId: string,
    lineIds: string[]
  ): Promise<AuctioneerProposalNotFoundResult> {
    const requested = Array.isArray(lineIds) ? lineIds.map((lineId) => (text(lineId) ? lineId.trim() : '')) : [];
    if (
      !id(workItemId) ||
      !requested.length ||
      requested.length > 500 ||
      requested.some((lineId) => !lineId) ||
      new Set(requested).size !== requested.length
    ) {
      throw new Error('Choose the listed items to return as not found.');
    }
    const assertCurrent = captureAuthOperation();
    const response = await api.post(
      `/auctioneer/work-items/${encodeURIComponent(workItemId)}/proposal-items/not-found`,
      { lineIds: requested }
    );
    assertCurrent();
    const data = response.data?.data;
    if (
      response.data?.success !== true ||
      !record(data) ||
      !Array.isArray(data.notFound) ||
      !data.notFound.every(id) ||
      !(data.remainsInAssetInsight === null || data.remainsInAssetInsight === undefined ||
        typeof data.remainsInAssetInsight === 'boolean')
    ) {
      throw new Error('Auctioneer did not confirm the not-found items. Reopen the Proposal from Incoming to check them.');
    }
    const setup = parseAuctioneerSetup(data.setup);
    if (setup.workItemId !== workItemId) {
      throw new Error('This Incoming assignment changed. Close this form and reopen it from Incoming.');
    }
    const acknowledged = new Set<string>(data.notFound);
    if (
      acknowledged.size !== data.notFound.length ||
      data.notFound.some((lineId: string) => !requested.includes(lineId)) ||
      !setup.proposalList ||
      requested.some((lineId) => !acknowledged.has(lineId) &&
        !setup.proposalList!.items.some((item) => item.lineId === lineId && item.state === 'not_found'))
    ) {
      throw new Error('Auctioneer did not confirm the not-found items. Reopen the Proposal from Incoming to check them.');
    }
    return {
      notFound: data.notFound as string[],
      remainsInAssetInsight: typeof data.remainsInAssetInsight === 'boolean' ? data.remainsInAssetInsight : null,
      setup,
    };
  }
}

export default new AuctioneerService();
