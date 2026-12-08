import mongoose, { Schema, Types } from "mongoose";

/**
 * One Auctioneer 2.0 lot handed from one Asset Insight user to another
 * because the office reassigned it (owner, 2026-12-03: "Auctioneer 2.0 gives
 * a lot to someone else, Asset Insight releases the first person's lock and
 * closes their draft for that lot. It tells them 'This lot was reassigned to
 * …'. The draft's photos are handed to the new person.").
 *
 * Written by service/auctioneerReassignmentService.ts. It is three things:
 *   - the hand-over's progress, so a hand-over cut off half way is finished
 *     on the next Incoming read rather than leaving the draft behind
 *     (status "moving" until the drafts and notices are done);
 *   - the reason a late save or send from the first person's phone is
 *     refused, and the name the refusal gives ("This lot was reassigned to …");
 *   - a history of who had the lot.
 *
 * `handOverKey` makes the hand-over idempotent: the work item, both users and
 * the moment the first person's claim began. Two Incoming reads racing to
 * hand the same claim over create one record.
 */
export type AuctioneerReassignmentStatus = "moving" | "done" | "raced";

/**
 * What changed hands: one lot, or (owner, 2026-12-08, contract 826105) a
 * whole Proposal contract the office moved from one person to another. A
 * record written before 2026-12-08 has no subject and is a lot.
 */
export type AuctioneerReassignmentSubject = "lot" | "contract";

export interface IAuctioneerReassignment {
  _id: Types.ObjectId;
  handOverKey: string;
  workItem: Types.ObjectId;
  cycleKey: string;
  contractId: string;
  contractNo?: string;
  subject?: AuctioneerReassignmentSubject;
  /** The lot's id; blank for a Proposal contract. */
  lotId: string;
  lotNumber?: string;
  fromUser: Types.ObjectId;
  fromUserName?: string;
  toUser: Types.ObjectId;
  toUserName?: string;
  /** When Auctioneer 2.0 recorded the change of hands, when it said. */
  reassignedAt?: Date;
  /** Which side's Incoming read noticed it first. */
  trigger: "new_holder" | "first_holder";
  status: AuctioneerReassignmentStatus;
  /** The drafts moved, by id and by the phone's own draft identity. */
  draftIds: Types.ObjectId[];
  clientDrafts: Array<{ type: string; clientDraftId: string }>;
  /** Photos and videos on the moved drafts that are saved online and so went with them. */
  mediaHandedOver: number;
  /** Media still only on the first person's phone (never uploaded); they could not go. */
  mediaLeftOnDevice: number;
  /** Fixed ids for the two inbox notices, so a retry never sends either twice. */
  fromNoticeId: Types.ObjectId;
  toNoticeId: Types.ObjectId;
  completedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const AuctioneerReassignmentSchema = new Schema<IAuctioneerReassignment>(
  {
    handOverKey: { type: String, required: true, unique: true },
    workItem: { type: Schema.Types.ObjectId, ref: "AuctioneerWorkItem", required: true },
    cycleKey: { type: String, required: true },
    contractId: { type: String, required: true },
    contractNo: { type: String },
    subject: { type: String, enum: ["lot", "contract"] },
    lotId: {
      type: String,
      // A Proposal contract has no lot; required as "" fails Mongoose's check.
      required(this: { subject?: AuctioneerReassignmentSubject }) { return this.subject !== "contract"; },
      default: "",
    },
    lotNumber: { type: String },
    fromUser: { type: Schema.Types.ObjectId, ref: "User", required: true },
    fromUserName: { type: String },
    toUser: { type: Schema.Types.ObjectId, ref: "User", required: true },
    toUserName: { type: String },
    reassignedAt: { type: Date },
    trigger: { type: String, enum: ["new_holder", "first_holder"], required: true },
    status: { type: String, enum: ["moving", "done", "raced"], default: "moving", required: true },
    draftIds: { type: [Schema.Types.ObjectId], default: [] },
    clientDrafts: {
      type: [new Schema({ type: { type: String, required: true }, clientDraftId: { type: String, required: true } }, { _id: false })],
      default: [],
    },
    mediaHandedOver: { type: Number, default: 0 },
    mediaLeftOnDevice: { type: Number, default: 0 },
    fromNoticeId: { type: Schema.Types.ObjectId, required: true },
    toNoticeId: { type: Schema.Types.ObjectId, required: true },
    completedAt: { type: Date },
  },
  { timestamps: true }
);

// The refusal of a late save: "was this user's work on this item handed on?"
AuctioneerReassignmentSchema.index({ workItem: 1, fromUser: 1, createdAt: -1 });
// Resuming an unfinished hand-over for the item's current holder.
AuctioneerReassignmentSchema.index({ workItem: 1, toUser: 1, status: 1 });
// The refusal by the phone's own draft identity, for a draft that names no work item.
AuctioneerReassignmentSchema.index({ fromUser: 1, "clientDrafts.clientDraftId": 1 });

const AuctioneerReassignment = mongoose.model<IAuctioneerReassignment>(
  "AuctioneerReassignment",
  AuctioneerReassignmentSchema
);

export default AuctioneerReassignment;
