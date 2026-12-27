import mongoose, { Document, Schema, Types } from "mongoose";
import { reportActivityPlugin } from "../utils/reportActivityPlugin.js";

/*
   "salvage" and "salvageAppraisal" (owner 2026-12-03): an Auctioneer 2.0
   Salvage Appraisal is worked as a Salvage report and never becomes lots. Its
   work item returns one PDF (salvageReturn below) instead of a lot delivery.

   Owner 2026-12-04: "Just Appraisal, remove salvage." An Appraisal claimed
   since then is worked as an Asset report (selectedReportType "asset", kind
   still "salvageAppraisal") and still returns one PDF, never lots. "salvage"
   remains only for work claimed before that.
*/
export type AuctioneerReportType = "asset" | "lotListing" | "salvage";
export type AuctioneerWorkItemKind = "scheduleA" | "unknown" | "salvageAppraisal";
/** The report types that become lots; only these reach a lot delivery or upload session. */
export type AuctioneerLotReportType = Exclude<AuctioneerReportType, "salvage">;
export type AuctioneerWorkItemStatus =
  | "claimed"
  | "report_created"
  | "abandoned"
  | "sent";
export type AuctioneerDeliveryStatus =
  | "not_ready"
  | "ready"
  | "queued"
  | "sending"
  | "failed"
  | "needs_reconciliation"
  | "sent";
export type AuctioneerDeliveryDestination = "LottingBoard" | "OpToDoBoard";
export type AuctioneerDeliveryLotStatus =
  | "pending"
  | "processing"
  | "needs_reconciliation"
  | "failed"
  | "sent";

export interface IAuctioneerContractSnapshot {
  id: string;
  contractNo: string;
  customerName?: string;
  consignorName?: string;
  salespersonName?: string;
  description?: string;
  eventId?: string;
  eventTitle?: string;
  eventDate?: string;
  location?: string;
  /** The sale's currency from Auctioneer 2.0, e.g. "USD" (owner, 2026-10-31: "US sales come through as USD"). */
  currency?: string;
  categories?: string;
  hasScheduleA?: boolean;
  hasUnknownLots?: boolean;
}

export interface IAuctioneerSourceLot {
  sourceKey: string;
  lotId?: string;
  submissionId?: string;
  lotNumber?: string | number;
  title?: string;
  description?: string;
  details?: string;
  categories?: string;
  serialNumber?: string;
  make?: string;
  model?: string;
  year?: string | number;
  conditionReport?: string;
  /** The Auctioneer Schedule A line this lot was created for, when it has one. */
  scheduleALineId?: string;
  /**
   * That line's Schedule A item is ticked "Several lots" in Auctioneer: it may
   * come back as more than one lot (owner 2026-10-28). Missing on older
   * snapshots; read it as false.
   */
  severalLots?: boolean;
  scheduleAItemTitle?: string;
  services?: Array<Record<string, unknown>>;
  sourcePhotos?: Array<Record<string, unknown>>;
  raw?: Record<string, unknown>;
}

/**
 * A Schedule A item a lot on this contract may be linked to (owner
 * 2026-10-28): ticked "Several lots" and already holding an Auctioneer lot,
 * which is named as scheduleAParentRef when the extra lot is created.
 */
export interface IAuctioneerScheduleAChoice {
  lineId: string;
  title: string;
  parentLotId: string;
}

/**
 * One item of a Proposal's list that the office pushed to this work item's
 * user (owner 2026-10-28). The user works each item and returns it to
 * Auctioneer against its lineId; nothing here becomes an Auctioneer lot.
 */
export interface IAuctioneerProposalItem {
  lineId: string;
  title: string;
  lotNumber?: string;
  serialNumber?: string;
  year?: string;
  make?: string;
  model?: string;
  description?: string;
  /** Auctioneer already holds a return for it (captured, or not found). */
  returned: boolean;
}

/** A listed item this user returned to Auctioneer as not found. */
export interface IAuctioneerProposalNotFound {
  lineId: string;
  returnedAt: Date;
}

export interface IAuctioneerDeliveryLotCheckpoint {
  sourceKey: string;
  sourceLotId?: string;
  sourceSubmissionId?: string;
  createdLotId?: string;
  createdSubmissionId?: string;
  status: AuctioneerDeliveryLotStatus;
  step?: string;
  patchedAt?: Date;
  photosUploadedAt?: Date;
  videoUploadedAt?: Date;
  /** The video link reached Auctioneer after the lot was sent, because the clip went Public later (owner 2026-11-20). */
  videoSentLateAt?: Date;
  conditionReportCompletedAt?: Date;
  /** The lot's own condition-report PDF was stored in Auctioneer (2026-10-29). */
  conditionReportPdfStoredAt?: Date;
  arrivedAt?: Date;
  pushedAt?: Date;
  lastError?: string;
  /**
   * The report's lot number was already used in the sale, so the lot went in
   * under Auctioneer's own number instead of failing (owner 2026-12-19, "remove
   * all this blocks and let the report go through").
   */
  lotNumberKept?: { requested: string; at: Date };
  /** Auctioneer would not take the lot's video, so the lot went without it (owner 2026-12-19). */
  videoSkipped?: { reason: string; at: Date };
  /**
   * The send had failed and the office finished the lot itself: it was already
   * online (or sold, `status` says which), so the rest was not sent and nothing
   * there was changed (owner 2026-12-22, auctioneerOnlineLotService.ts).
   */
  finishedInAuctioneer?: { status: string; at: Date };
  /**
   * The office deleted the lot in Auctioneer, so this part of the send has
   * nowhere to go (owner 2026-12-26, auctioneerRemovedLotService.ts).
   */
  removedInAuctioneer?: Date;
  /** The office pushed a deleted lot again, and the report was moved to the new one. */
  pushedAgain?: { previousLotId: string; at: Date };
}

/**
 * One user's part of a contract, closed in Auctioneer.
 *
 * Several Asset Insight users can be assigned to one contract; Auctioneer
 * completes the contract only once every one of them has closed theirs. This
 * records that THIS work item's user closed theirs, and what Auctioneer said
 * about the contract as a whole at that moment.
 */
export interface IAuctioneerContractClose {
  /** The Asset Insight user whose part was closed (their assignmentUserId). */
  userId: string;
  /** When Auctioneer confirmed the close. */
  closedAt: Date;
  /** Auctioneer reported every assigned user closed: the contract is complete. */
  taskCompleted: boolean;
  /** The user's assignment status Auctioneer reported back, when it named one. */
  userStatus?: string;
  /** Closed after this work item's delivery, or by the user directly. */
  via: "delivery" | "manual";
}

export interface IAuctioneerDelivery {
  status: AuctioneerDeliveryStatus;
  destination?: AuctioneerDeliveryDestination;
  opTaskDescription?: string;
  /**
   * Close the contract once every lot of this delivery has landed. For work
   * assigned to a user this closes THAT user's part only (see contractClose);
   * for older unassigned work it closes the contract itself.
   */
  completeContract: boolean;
  payloadHash?: string;
  manifest?: Record<string, unknown>;
  attempts: number;
  queuedAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  failedAt?: Date;
  lastError?: string;
  /**
   * When a queued send tries again by itself, after Auctioneer 2.0 did not
   * answer in time (A SEND TRIES AGAIN BY ITSELF, auctioneer2DeliveryError.ts).
   */
  retryAt?: Date;
  lots: IAuctioneerDeliveryLotCheckpoint[];
  /**
   * The delivery's contract close was confirmed by Auctioneer. This is the
   * worker's checkpoint: once set, a retry of the same delivery never calls
   * task-completed again.
   */
  contractCompletedAt?: Date;
  /** Whose part that close was, and Auctioneer's answer (assigned work only). */
  contractClose?: IAuctioneerContractClose;
  /**
   * Every lot was sent, but "Close my part" could not be done yet, so the send
   * counts as sent and the part stays open (owner 2026-12-19). The user closes
   * it later with Close my part.
   */
  closeLeftOpen?: { reason: string; at: Date };
  /**
   * A Proposal list's items went back to Auctioneer in one review-items call
   * (owner 2026-10-28), and whether the Proposal stayed in the Asset Insight
   * queue afterwards: it leaves only once every listed item is back.
   */
  proposalReturn?: { returnedAt: Date; itemCount: number; remainsInAssetInsight: boolean };
  reconciliation?: {
    required: boolean;
    sourceKey?: string;
    reason?: string;
    existingLotId?: string;
    confirmedNoLot?: boolean;
    requestedAt?: Date;
    resolvedAt?: Date;
  };
}

/**
 * A Salvage Appraisal as Auctioneer pushed it (owner 2026-12-03), kept
 * unchanged with the work item so the form can be prefilled from it later.
 */
export interface IAuctioneerSalvageAppraisalSnapshot {
  contractNumber: string | null;
  description: string | null;
  contractDate: string | null;
  notes: string | null;
  taxJurisdiction: string | null;
  currency: "CAD" | "USD";
  sentAt: string | null;
  sentBy: string | null;
  customer: Record<string, unknown> | null;
  event: Record<string, unknown> | null;
  items: Array<Record<string, unknown>>;
  /** Everyone the contract was pushed to (owner 2026-12-04, "Multi People"). */
  assignedUsers?: Array<{ userId: string; userName: string | null }>;
}

/**
 * The approved Salvage report's PDF on its way back to the contract (owner
 * 2026-12-03: "when the user is completed, the pdf reports comes back to the
 * contract as others"). One row per work item; a newer approved generation
 * replaces it and is sent again. Auctioneer files the same bytes once, so
 * resending after a lost answer is harmless.
 */
export type AuctioneerSalvageReturnStatus = "pending" | "sending" | "failed" | "sent";
export interface IAuctioneerSalvageReturn {
  status: AuctioneerSalvageReturnStatus;
  reportId: Types.ObjectId;
  artifactGeneration?: string;
  ambiguousArtifactGeneration?: string;
  attempts: number;
  queuedAt?: Date;
  lastAttemptAt?: Date;
  leaseUntil?: Date;
  leaseToken?: string;
  lastError?: string;
  failedAt?: Date;
  sha256?: string;
  filename?: string;
  folderFileId?: string;
  fileUrl?: string;
  alreadyStored?: boolean;
  sentAt?: Date;
  /**
   * Owner 2026-12-04, "the multi people doing same report can merge": set on
   * a person's work item that was finished by another work item's upload (the
   * merged report, or the first report returned for the contract). Names that
   * work item; this one never uploads on its own.
   */
  sentWithWorkItemId?: Types.ObjectId;
}

/**
 * A shared Proposal (owner 2026-12-11): "when everyone is done, they can send
 * to the Originator ... The originator can now merge together as 1 file."
 * Set on a person's work item when they send their report to the Originator,
 * the salesperson named on the Proposal. Only the Originator's merged report
 * goes back to Auctioneer; this work item is finished with it.
 */
export interface IAuctioneerProposalHandover {
  toUserId: Types.ObjectId;
  toUserName?: string;
  /** The person's report as it was sent (their own linked report). */
  reportId: Types.ObjectId;
  at: Date;
  /** The Originator's work item whose delivery returned this report's lots. */
  sentWithWorkItemId?: Types.ObjectId;
  /** This person's part of the contract, closed in Auctioneer after that delivery. */
  partClosedAt?: Date;
  partCloseError?: string;
}

export interface IAuctioneerProposalMerge {
  mergedReportId: Types.ObjectId;
  /**
   * The Originator's own report, as linked before their first merge, if they
   * captured one. Every merge starts again from it and the reports currently
   * sent to them, so a report taken back is simply left out.
   */
  ownReportId?: Types.ObjectId;
  /** The people's work items whose reports went into the merged report. */
  sourceWorkItemIds: Types.ObjectId[];
  at: Date;
}

export interface IAuctioneerWorkItem extends Document {
  source: "auctioneer2";
  cycleKey: string;
  activeContractKey?: string;
  assignmentUserId?: Types.ObjectId;
  contractAccessRevision?: string | number;
  /**
   * A capture made before its contract was re-opened, never sent, and carried
   * into the current opening when it was sent (owner 2026-10-29; see
   * carryUnsentCaptureIntoCurrentOpening). The opening it was made in — null
   * when that was before openings were numbered — and when it moved.
   */
  carriedFromAccessRevision?: string | number | null;
  carriedIntoOpeningAt?: Date;
  contract: IAuctioneerContractSnapshot;
  kind: AuctioneerWorkItemKind;
  snapshot: {
    contract?: Record<string, unknown>;
    event?: Record<string, unknown>;
    customer?: Record<string, unknown>;
    tasks: Array<Record<string, unknown>>;
    lots: IAuctioneerSourceLot[];
    capturedAt: Date;
  };
  claimedBy: Types.ObjectId;
  claimedAt: Date;
  auctioneerReassignedAt?: Date;
  selectedReportType: AuctioneerReportType;
  clientSubmissionId: string;
  continuationOfWorkItemId?: Types.ObjectId;
  queuedContinuation?: Record<string, any>;
  linkedReportModel?: "AssetReport" | "LotListing" | "SalvageReport";
  linkedReportId?: Types.ObjectId;
  /** A replacement for a deleted, never-delivered Schedule A report. The
   * original claim, upload receipts and Auctioneer lot number stay immutable. */
  reportRecovery?: {
    previousReportId: Types.ObjectId;
    reportId: Types.ObjectId;
    sourceKey: string;
    lotId: string;
    serial: string;
    lotNumber: string;
    actor: string;
    at: Date;
    sendRequestedBy?: string;
    sendRequestedAt?: Date;
  };
  eventIdentityRecovery?: { eventId: string; source: "saved_snapshot" | "assigned_contract" | "contract_lots"; resolvedAt: Date };
  /**
   * The contract's choosable Schedule A items, for a work item whose lots must
   * name one (see auctioneerScheduleAItemLink). Unlike the snapshot this is
   * refreshed from Auctioneer, because the office may tick "Several lots"
   * after the work item was created.
   */
  scheduleAChoices?: IAuctioneerScheduleAChoice[];
  /**
   * Whether the contract has a Schedule A, as Auctioneer answered when asked.
   * It wins over contract.hasScheduleA, which is immutable and may be missing
   * or, on a next form created before 2026-12-23, wrong.
   */
  scheduleAConfirmed?: boolean;
  /**
   * Present only on a Proposal worked item by item (owner 2026-10-28): the
   * list's items pushed to this user. Its presence is what makes the work
   * item return its lots through review-items instead of creating lots.
   * Refreshed from Auctioneer, like scheduleAChoices, because the office can
   * push more items after the claim.
   */
  proposalList?: { items: IAuctioneerProposalItem[]; refreshedAt: Date };
  /**
   * The listed items this work item's last submitted report captured, so a
   * "Create Lot & Continue" successor does not offer them a second time
   * while that report is still on its way to Auctioneer.
   */
  proposalCapturedLineIds?: string[];
  /** Listed items this work item returned to Auctioneer as not found. */
  proposalNotFound?: IAuctioneerProposalNotFound[];
  /** Present only on a Salvage Appraisal: what Auctioneer sent with the push. */
  salvageAppraisal?: IAuctioneerSalvageAppraisalSnapshot;
  /** Present only on a Salvage Appraisal once its report is approved. */
  salvageReturn?: IAuctioneerSalvageReturn;
  /**
   * A whole-contract Proposal claimed by this person alone (owner 2026-12-11):
   * everyone it was pushed to claims their own, so one claim no longer locks
   * the others out. Older claims carry the one contract-wide cycle key instead.
   */
  sharedProposal?: boolean;
  /** This person's report, sent to the Proposal's Originator to merge (owner 2026-12-11). */
  proposalHandover?: IAuctioneerProposalHandover;
  /** On the Originator's work item: the merged report it now sends, and what went into it. */
  proposalMerge?: IAuctioneerProposalMerge;
  status: AuctioneerWorkItemStatus;
  delivery: IAuctioneerDelivery;
  createdAt: Date;
  updatedAt: Date;
}

const ContractSnapshotSchema = new Schema<IAuctioneerContractSnapshot>(
  {
    id: { type: String, required: true },
    contractNo: { type: String, required: true },
    customerName: { type: String },
    consignorName: { type: String },
    salespersonName: { type: String },
    description: { type: String },
    eventId: { type: String },
    eventTitle: { type: String },
    eventDate: { type: String },
    location: { type: String },
    currency: { type: String },
    categories: { type: String },
    hasScheduleA: { type: Boolean },
    hasUnknownLots: { type: Boolean },
  },
  { _id: false }
);

const SourceLotSchema = new Schema<IAuctioneerSourceLot>(
  {
    sourceKey: { type: String, required: true },
    lotId: { type: String },
    submissionId: { type: String },
    lotNumber: { type: Schema.Types.Mixed },
    title: { type: String },
    description: { type: String },
    details: { type: String },
    categories: { type: String },
    serialNumber: { type: String },
    make: { type: String },
    model: { type: String },
    year: { type: Schema.Types.Mixed },
    conditionReport: { type: String },
    scheduleALineId: { type: String },
    // No schema default: snapshot.lots is immutable, and a default applied
    // when an older snapshot is loaded must never become a write to it.
    // normalizeAuctioneer2Lot always stores a boolean for new snapshots.
    severalLots: { type: Boolean },
    scheduleAItemTitle: { type: String },
    services: { type: [Schema.Types.Mixed], default: undefined },
    sourcePhotos: { type: [Schema.Types.Mixed], default: undefined },
    raw: { type: Schema.Types.Mixed },
  },
  { _id: false }
);

const ScheduleAChoiceSchema = new Schema<IAuctioneerScheduleAChoice>(
  {
    lineId: { type: String, required: true },
    title: { type: String, required: true },
    parentLotId: { type: String, required: true },
  },
  { _id: false }
);

const ProposalItemSchema = new Schema<IAuctioneerProposalItem>(
  {
    lineId: { type: String, required: true },
    title: { type: String, required: true },
    lotNumber: { type: String },
    serialNumber: { type: String },
    year: { type: String },
    make: { type: String },
    model: { type: String },
    description: { type: String },
    returned: { type: Boolean, required: true },
  },
  { _id: false }
);

const ProposalListSchema = new Schema(
  {
    items: { type: [ProposalItemSchema], default: [] },
    refreshedAt: { type: Date, required: true },
  },
  { _id: false }
);

const ProposalNotFoundSchema = new Schema<IAuctioneerProposalNotFound>(
  {
    lineId: { type: String, required: true },
    returnedAt: { type: Date, required: true },
  },
  { _id: false }
);

const DeliveryLotCheckpointSchema = new Schema<IAuctioneerDeliveryLotCheckpoint>(
  {
    sourceKey: { type: String, required: true },
    sourceLotId: { type: String },
    sourceSubmissionId: { type: String },
    createdLotId: { type: String },
    createdSubmissionId: { type: String },
    status: {
      type: String,
      enum: ["pending", "processing", "needs_reconciliation", "failed", "sent"],
      default: "pending",
      required: true,
    },
    step: { type: String },
    patchedAt: { type: Date },
    photosUploadedAt: { type: Date },
    videoUploadedAt: { type: Date },
    videoSentLateAt: { type: Date },
    conditionReportCompletedAt: { type: Date },
    conditionReportPdfStoredAt: { type: Date },
    arrivedAt: { type: Date },
    pushedAt: { type: Date },
    lastError: { type: String },
    lotNumberKept: {
      type: new Schema({ requested: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    videoSkipped: {
      type: new Schema({ reason: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    finishedInAuctioneer: {
      type: new Schema({ status: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    removedInAuctioneer: { type: Date },
    pushedAgain: {
      type: new Schema({ previousLotId: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
  },
  { _id: false }
);

const ReconciliationSchema = new Schema(
  {
    required: { type: Boolean, default: false },
    sourceKey: { type: String },
    reason: { type: String },
    existingLotId: { type: String },
    confirmedNoLot: { type: Boolean },
    requestedAt: { type: Date },
    resolvedAt: { type: Date },
  },
  { _id: false }
);

const ContractCloseSchema = new Schema<IAuctioneerContractClose>(
  {
    userId: { type: String, required: true },
    closedAt: { type: Date, required: true },
    taskCompleted: { type: Boolean, required: true },
    userStatus: { type: String },
    via: { type: String, enum: ["delivery", "manual"], required: true },
  },
  { _id: false }
);

const SalvageReturnSchema = new Schema<IAuctioneerSalvageReturn>(
  {
    status: { type: String, enum: ["pending", "sending", "failed", "sent"], required: true },
    reportId: { type: Schema.Types.ObjectId, required: true },
    artifactGeneration: { type: String },
    ambiguousArtifactGeneration: { type: String },
    attempts: { type: Number, default: 0 },
    queuedAt: { type: Date },
    lastAttemptAt: { type: Date },
    leaseUntil: { type: Date },
    leaseToken: { type: String },
    lastError: { type: String },
    failedAt: { type: Date },
    sha256: { type: String },
    filename: { type: String },
    folderFileId: { type: String },
    fileUrl: { type: String },
    alreadyStored: { type: Boolean },
    sentAt: { type: Date },
    sentWithWorkItemId: { type: Schema.Types.ObjectId },
  },
  { _id: false }
);

const AuctioneerWorkItemSchema = new Schema<IAuctioneerWorkItem>(
  {
    source: {
      type: String,
      enum: ["auctioneer2"],
      default: "auctioneer2",
      immutable: true,
      required: true,
    },
    cycleKey: { type: String, required: true, immutable: true },
    activeContractKey: { type: String },
    assignmentUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      immutable: true,
    },
    contract: { type: ContractSnapshotSchema, required: true, immutable: true },
    eventIdentityRecovery: {
      type: new Schema({ eventId: { type: String, required: true }, source: { type: String, enum: ["saved_snapshot", "assigned_contract", "contract_lots"], required: true }, resolvedAt: { type: Date, required: true } }, { _id: false }),
      default: undefined,
    },
    kind: {
      type: String,
      enum: ["scheduleA", "unknown", "salvageAppraisal"],
      required: true,
      immutable: true,
    },
    snapshot: {
      contract: { type: Schema.Types.Mixed, immutable: true },
      event: { type: Schema.Types.Mixed, immutable: true },
      customer: { type: Schema.Types.Mixed, immutable: true },
      tasks: { type: [Schema.Types.Mixed], default: [], immutable: true },
      lots: { type: [SourceLotSchema], default: [], immutable: true },
      capturedAt: {
        type: Date,
        required: true,
        default: Date.now,
        immutable: true,
      },
    },
    claimedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
      immutable: true,
    },
    claimedAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
    // The latest provider reassignment that changed this claim's owner.
    auctioneerReassignedAt: { type: Date },
    selectedReportType: {
      type: String,
      enum: ["asset", "lotListing", "salvage"],
      required: true,
      immutable: true,
    },
    clientSubmissionId: { type: String, required: true, immutable: true },
    // Immutable except for one deliberate move: a never-sent capture carried
    // into the current opening (auctioneerContractCloseService.ts).
    contractAccessRevision: { type: Schema.Types.Mixed, immutable: true },
    carriedFromAccessRevision: { type: Schema.Types.Mixed },
    carriedIntoOpeningAt: { type: Date },
    continuationOfWorkItemId: {
      type: Schema.Types.ObjectId,
      ref: "AuctioneerWorkItem",
      immutable: true,
      index: true,
    },
    queuedContinuation: { type: Schema.Types.Mixed, select: false },
    linkedReportModel: { type: String, enum: ["AssetReport", "LotListing", "SalvageReport"] },
    linkedReportId: { type: Schema.Types.ObjectId },
    reportRecovery: {
      type: new Schema({
        previousReportId: { type: Schema.Types.ObjectId, required: true },
        reportId: { type: Schema.Types.ObjectId, required: true },
        sourceKey: { type: String, required: true },
        lotId: { type: String, required: true },
        serial: { type: String, required: true },
        lotNumber: { type: String, required: true },
        actor: { type: String, required: true },
        at: { type: Date, required: true },
        sendRequestedBy: String,
        sendRequestedAt: Date,
      }, { _id: false }),
      default: undefined,
    },
    scheduleAChoices: { type: [ScheduleAChoiceSchema], default: undefined },
    scheduleAConfirmed: Boolean,
    // No defaults: absence is what marks an ordinary (non-list) work item.
    proposalList: { type: ProposalListSchema, default: undefined },
    proposalCapturedLineIds: { type: [String], default: undefined },
    proposalNotFound: { type: [ProposalNotFoundSchema], default: undefined },
    salvageAppraisal: { type: Schema.Types.Mixed, default: undefined, immutable: true },
    salvageReturn: { type: SalvageReturnSchema, default: undefined },
    sharedProposal: { type: Boolean, default: undefined },
    proposalHandover: {
      type: new Schema({
        toUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        toUserName: { type: String },
        reportId: { type: Schema.Types.ObjectId, required: true },
        at: { type: Date, required: true },
        sentWithWorkItemId: { type: Schema.Types.ObjectId },
        partClosedAt: { type: Date },
        partCloseError: { type: String },
      }, { _id: false }),
      default: undefined,
    },
    proposalMerge: {
      type: new Schema({
        mergedReportId: { type: Schema.Types.ObjectId, required: true },
        ownReportId: { type: Schema.Types.ObjectId },
        sourceWorkItemIds: { type: [Schema.Types.ObjectId], default: [] },
        at: { type: Date, required: true },
      }, { _id: false }),
      default: undefined,
    },
    status: {
      type: String,
      enum: ["claimed", "report_created", "abandoned", "sent"],
      default: "claimed",
      required: true,
      index: true,
    },
    delivery: {
      status: {
        type: String,
        enum: [
          "not_ready",
          "ready",
          "queued",
          "sending",
          "failed",
          "needs_reconciliation",
          "sent",
        ],
        default: "not_ready",
        required: true,
      },
      destination: { type: String, enum: ["LottingBoard", "OpToDoBoard"] },
      opTaskDescription: { type: String },
      completeContract: { type: Boolean, default: false },
      payloadHash: { type: String },
      manifest: { type: Schema.Types.Mixed },
      attempts: { type: Number, default: 0 },
      queuedAt: { type: Date },
      startedAt: { type: Date },
      completedAt: { type: Date },
      failedAt: { type: Date },
      lastError: { type: String },
      retryAt: { type: Date },
      lots: { type: [DeliveryLotCheckpointSchema], default: [] },
      contractCompletedAt: { type: Date },
      contractClose: { type: ContractCloseSchema, default: undefined },
      closeLeftOpen: {
        type: new Schema({ reason: { type: String, required: true }, at: { type: Date, required: true } }, { _id: false }),
        default: undefined,
      },
      proposalReturn: {
        type: new Schema({
          returnedAt: { type: Date, required: true },
          itemCount: { type: Number, required: true },
          remainsInAssetInsight: { type: Boolean, required: true },
        }, { _id: false }),
        default: undefined,
      },
      reconciliation: { type: ReconciliationSchema, default: { required: false } },
    },
  },
  {
    timestamps: true,
    minimize: false,
  }
);

AuctioneerWorkItemSchema.index({ cycleKey: 1 }, { unique: true });
AuctioneerWorkItemSchema.index(
  { activeContractKey: 1 },
  {
    unique: true,
    partialFilterExpression: { activeContractKey: { $type: "string" } },
  }
);
AuctioneerWorkItemSchema.index(
  { linkedReportId: 1 },
  {
    unique: true,
    partialFilterExpression: { linkedReportId: { $type: "objectId" } },
  }
);
AuctioneerWorkItemSchema.index({ claimedBy: 1, updatedAt: -1 });
AuctioneerWorkItemSchema.index({ assignmentUserId: 1, updatedAt: -1 });
AuctioneerWorkItemSchema.index({ "contract.id": 1, status: 1 });
AuctioneerWorkItemSchema.index({ "delivery.status": 1, "delivery.queuedAt": 1 });
AuctioneerWorkItemSchema.index(
  { "proposalHandover.toUserId": 1, "contract.id": 1 },
  { partialFilterExpression: { "proposalHandover.toUserId": { $exists: true } } }
);

AuctioneerWorkItemSchema.plugin(reportActivityPlugin, { model: "AuctioneerWorkItem" });
const AuctioneerWorkItem = mongoose.model<IAuctioneerWorkItem>(
  "AuctioneerWorkItem",
  AuctioneerWorkItemSchema
);

export default AuctioneerWorkItem;
