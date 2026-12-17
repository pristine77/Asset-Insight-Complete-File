import { createHash } from "node:crypto";
import { Types } from "mongoose";
import AssetReport from "../models/asset.model.js";
import LotListing from "../models/lotListing.model.js";
import User from "../models/user.model.js";
import AuctioneerWorkItem, { type AuctioneerLotReportType, type AuctioneerDeliveryDestination } from "../models/auctioneerWorkItem.model.js";
import { ReportActivityDeletion } from "../models/reportActivity.model.js";
import ReportUploadSession from "../models/reportUploadSession.model.js";
import { firstReportImageManifest, createLotPhotoResolver } from "../utils/lotPhotoOrder.js";
import { resolveReportGenerationStateForProfile } from "../utils/reportFileState.js";
import { assertAuctioneerContractSendOpen, withAuctioneerContractOperation } from "./auctioneerContractCloseService.js";
import { normalizeRecoverySerial, recoverySerialMatches, verifyAuctioneerRecoveryIdentity } from "./auctioneerRecoveryIdentity.js";
import { AuctioneerDeliveryError } from "./auctioneer2DeliveryError.js";
import { AUCTIONEER2_INCOMING_CONTRACT_STATUS } from "./auctioneer2Client.js";

type Target = { reportId: string; reportType: AuctioneerLotReportType; actor: string };
export type RecoveryRequest = Target & (
  | { action: "check" }
  | { action: "reconnect"; revision: string }
  | { action: "send"; revision: string; destination: AuctioneerDeliveryDestination; opTaskDescription?: string }
);
export type RecoverySend = Extract<RecoveryRequest, { action: "send" }>;
export class AuctioneerRecoveryError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); }
}
const changed = "The report or assignment changed. Check the match again.";
const attached = "This assignment already has a report. Check My Reports for its delivery status.";
function requireMatch(condition: unknown, message = changed): asserts condition {
  if (!condition) throw new AuctioneerRecoveryError(message);
}

const messages = {
  available: "The VIN or serial number matches the original assignment. Reconnecting keeps both lot numbers and does not send anything.",
  connected: "Connected to the original assignment. Sending will keep Auctioneer’s lot number and leave the contract open.",
  queued: "The transfer is queued. Check My Reports for delivery progress.",
  sending: "The transfer is in progress. Check My Reports for delivery progress.",
  sent: "Auctioneer received this report.",
  blocked: "A transfer was already attempted. Check its status in My Reports before retrying.",
};
type State = keyof typeof messages;
function stateFor(status: string, connected: boolean): State {
  if (status === "queued" || status === "sending" || status === "sent") return status;
  if (status === "not_ready" || status === "ready") return connected ? "connected" : "available";
  return "blocked";
}
function singleLot(lots: any) {
  requireMatch(Array.isArray(lots) && lots.length === 1 && lots[0] && !lots[0].auctioneer_source_parent_key
    && !lots[0].schedule_a_parent_lot_id, "Only a single, unsplit Schedule A lot can be reconnected here.");
  return lots[0];
}

async function inspect(target: Target) {
  const { reportId, reportType } = target;
  const model = reportType === "asset" ? AssetReport : LotListing;
  const report = await model.collection.findOne({ _id: new Types.ObjectId(reportId) });
  if (!report) throw new AuctioneerRecoveryError("The report was not found.", 404);
  const ready = resolveReportGenerationStateForProfile(reportType, report, report.preview_files, report.files);
  requireMatch(report.status === "approved" && report.release_status === "released" && !report.adminArchivedAt
    && !report.activity_delete_token && !report.is_draft_preview && !report.report_type_change?.replaced_by_report_id
    && !report.files_generating && !report.files_regenerating && !report.excel_regenerating
    && ready.files_ready && ready.generation_state === "ready", "Use an active, approved and released report with finished files.");
  const preview = report.preview_data;
  const lot = singleLot(preview?.lots);
  const root = singleLot(report.lots);
  const serial = normalizeRecoverySerial(lot.serial_number);
  const reportLot = String(lot.lot_number ?? "").trim();
  const contractNo = String(report.contract_no || "").trim();
  requireMatch(serial.length >= 5 && recoverySerialMatches(lot, serial) && recoverySerialMatches(root, serial),
    "A matching VIN or serial number is required on the saved and approved lot.");
  requireMatch(reportLot && reportLot === String(root.lot_number ?? "").trim() && contractNo
    && (!preview.contract_no || String(preview.contract_no).trim() === contractNo) && report.user);
  const owner = String(report.user);
  requireMatch(await User.exists({ _id: report.user, isBlocked: { $ne: true } }), "The report owner is unavailable.");
  const rows = await AuctioneerWorkItem.find({
    source: "auctioneer2", claimedBy: report.user, "contract.contractNo": contractNo, kind: "scheduleA",
    selectedReportType: reportType, linkedReportModel: model.modelName, status: { $ne: "abandoned" },
  }).select("+queuedContinuation +activity_outbox +activity_delete_token").lean();
  const matches = rows.filter(row => row.snapshot?.lots?.some(source => normalizeRecoverySerial(source.serialNumber) === serial));
  requireMatch(matches.length === 1, matches.length ? "More than one assignment matches. Ask support to verify the original lot."
    : "No matching Schedule A assignment was found for this owner, contract and serial number.");
  const work = matches[0];
  const source = work.snapshot.lots[0];
  const workId = String(work._id);
  const delivery = work.delivery;
  const recovered = work.reportRecovery;
  const connected = String(work.linkedReportId) === reportId;
  requireMatch(work.snapshot.lots.length === 1 && source.sourceKey && source.lotId && source.scheduleALineId
    && source.submissionId && String(source.lotNumber ?? "").trim() && !source.severalLots
    && !work.proposalList && work.snapshot.contract?.status !== AUCTIONEER2_INCOMING_CONTRACT_STATUS
    && work.linkedReportId && String(work.assignmentUserId) === owner && !("activity_delete_token" in work),
    "Only one assigned Schedule A item with a verified Auctioneer lot can be recovered.");
  const linkedHere = String(report.auctioneerWorkItem) === workId;
  if (linkedHere) {
    requireMatch(root.auctioneer_source_key === source.sourceKey && lot.auctioneer_source_key === source.sourceKey);
  } else {
    requireMatch(!report.auctioneerWorkItem && !root.auctioneer_source_key && !lot.auctioneer_source_key && !connected, attached);
  }
  const state = stateFor(delivery.status, connected);
  if (connected) {
    requireMatch(recovered && String(recovered.reportId) === reportId && recovered.serial === serial
      && recovered.lotId === source.lotId && recovered.sourceKey === source.sourceKey
      && recovered.lotNumber === String(source.lotNumber), attached);
  } else {
    requireMatch(!recovered && state === "available" && work.status === "report_created" && work.activeContractKey, attached);
    requireMatch(!("activity_outbox" in work && Array.isArray(work.activity_outbox) && work.activity_outbox.length),
      "The last activity is still being recorded. Please check again in a moment.");
    const [oldReport, deleted, competing] = await Promise.all([
      model.collection.findOne({ _id: work.linkedReportId }, { projection: { _id: 1 } }),
      ReportActivityDeletion.findOne({ target: work.linkedReportId, model: model.modelName, state: "completed" }).select("_id createdAt").lean(),
      AuctioneerWorkItem.exists({ linkedReportId: report._id }),
    ]);
    requireMatch(!oldReport && deleted && !competing && report.createdAt >= deleted.createdAt, attached);
    // A phone can reserve its next capture before this upload settles. Only
    // tolerate a receipt for the original, processed (now deleted) upload.
    const continuation = work.queuedContinuation;
    if (continuation) requireMatch(continuation.state === "reserved" && await ReportUploadSession.exists({
      _id: continuation.sessionId, user: report.user, type: reportType, status: "processed", reportId: String(work.linkedReportId),
      "details.auctioneer_work_item_id": workId,
    }), "The original upload is still pending. Verify it before reconnecting.");
  }
  if (state === "available" || state === "connected") {
    const cp = delivery.lots[0];
    requireMatch(work.status === "report_created" && work.activeContractKey && !delivery.attempts && !delivery.payloadHash
      && !delivery.manifest && !delivery.startedAt && !delivery.queuedAt && !delivery.completedAt && !delivery.failedAt
      && !delivery.retryAt && !delivery.reconciliation?.required && !delivery.contractClose && !delivery.contractCompletedAt
      && delivery.lots.length === 1 && cp.status === "pending" && cp.sourceKey === source.sourceKey
      && cp.sourceLotId === source.lotId && cp.sourceSubmissionId === source.submissionId
      && !cp.step && !cp.patchedAt && !cp.photosUploadedAt && !cp.videoUploadedAt && !cp.conditionReportCompletedAt
      && !cp.conditionReportPdfStoredAt && !cp.createdLotId && !cp.createdSubmissionId && !cp.arrivedAt && !cp.pushedAt,
      "This assignment has delivery history. Review its existing transfer before proceeding.");
  }
  const urls = firstReportImageManifest(preview.imageUrls, preview.image_urls, report.imageUrls, report.image_urls);
  const photoCount = createLotPhotoResolver(urls, preview.deleted_image_indexes, preview.deleted_image_urls)(lot).length;
  const revision = createHash("sha256").update(JSON.stringify([
    reportType, reportId, report.updatedAt, report.job_id, report.released_at, report.auctioneerWorkItem, report.user,
    preview, root, urls, workId, work.updatedAt, work.linkedReportId, work.contractAccessRevision, source.sourceKey,
    source.lotId, source.lotNumber, source.submissionId, delivery.status, delivery.attempts,
  ])).digest("hex");
  const view = { state, contractNo, reportLot, auctioneerLot: String(source.lotNumber), serial,
    photoCount, title: String(lot.title || root.title || "").slice(0, 240), revision, message: messages[state] };
  return { work, workId, report, owner, source, linkedHere, view, model };
}

type Match = Awaited<ReturnType<typeof inspect>>;
async function confirmLive({ work, owner }: Match) {
  try {
    await assertAuctioneerContractSendOpen(work.contract.id, owner, work.contractAccessRevision);
    await verifyAuctioneerRecoveryIdentity(work);
  } catch (e) {
    if (e instanceof AuctioneerDeliveryError) throw new AuctioneerRecoveryError(e.message);
    throw new AuctioneerRecoveryError("Could not verify the open assignment with Auctioneer. Check its status and try again.", 503);
  }
}

// Called under the existing delivery lease for both My Reports and Super Admin.
// Re-read after the upstream GETs so an intervening edit invalidates confirmation.
export async function guardRecoveredSend(workId: string, target: Target, revision?: string) {
  const before = await inspect(target);
  requireMatch(before.workId === workId && before.view.state === "connected" && (!revision || before.view.revision === revision));
  await confirmLive(before);
  const after = await inspect(target);
  requireMatch(after.view.revision === before.view.revision);
  return after.report.updatedAt as Date;
}

async function reconnect(input: Extract<RecoveryRequest, { action: "reconnect" }>, original: Match) {
  return withAuctioneerContractOperation(original.work.contract.id, original.owner, async lease => {
    const match = await inspect(input);
    requireMatch(match.view.state === "available" && match.view.revision === input.revision && match.workId === original.workId);
    await confirmLive(match);
    const fresh = await inspect(input);
    requireMatch(fresh.view.revision === input.revision);
    const { report, work, source, linkedHere, model, view } = fresh;
    const now = new Date();
    // MongoDB here runs standalone. Publish linkedReportId LAST. An interruption
    // after tagging the new report cannot enable a delivery. Checking again
    // recognizes only this exact owner, source key and work ID and can resume.
    await lease.assertOwned();
    if (!linkedHere) {
      const tagged = await model.collection.updateOne({
        _id: report._id, user: report.user, updatedAt: report.updatedAt, auctioneerWorkItem: null,
        status: "approved", release_status: "released", adminArchivedAt: null, activity_delete_token: { $exists: false },
        "lots.0.auctioneer_source_key": null, "preview_data.lots.0.auctioneer_source_key": null,
        "lots.0.serial_number": report.lots[0].serial_number, "preview_data.lots.0.serial_number": report.preview_data.lots[0].serial_number,
        "lots.1": { $exists: false }, "preview_data.lots.1": { $exists: false },
      }, { $set: {
        auctioneerWorkItem: work._id, "lots.0.auctioneer_source_key": source.sourceKey,
        "preview_data.lots.0.auctioneer_source_key": source.sourceKey, updatedAt: now,
      }, $inc: { __v: 1 } });
      requireMatch(tagged.modifiedCount === 1);
    }
    const tagged = await inspect(input);
    requireMatch(tagged.workId === match.workId && tagged.linkedHere && tagged.view.state === "available"
      && tagged.report.updatedAt.getTime() === (linkedHere ? report.updatedAt : now).getTime());
    await lease.assertOwned();
    // A linkage change does not generate new report files or a delivery. Move
    // future delivery events onto this report's activity stream, keeping the
    // deleted report's historical events and original upload identity intact.
    const linked = await AuctioneerWorkItem.collection.updateOne({
      _id: work._id, updatedAt: work.updatedAt, claimedBy: report.user, assignmentUserId: report.user,
      status: "report_created", linkedReportId: work.linkedReportId, reportRecovery: null,
      "delivery.attempts": 0, "delivery.status": work.delivery.status, "delivery.manifest": null,
      "activity_outbox.0": { $exists: false }, activity_delete_token: { $exists: false },
    }, {
      $set: {
        linkedReportId: report._id, updatedAt: now, activity_id: report.activity_id ?? null,
        activity_stream_id: report.activity_stream_id ?? null,
        reportRecovery: { reportId: report._id, previousReportId: work.linkedReportId, actor: input.actor, at: now,
          sourceKey: source.sourceKey, lotId: source.lotId, serial: view.serial, lotNumber: view.auctioneerLot },
      }, $inc: { __v: 1 },
    });
    requireMatch(linked.modifiedCount === 1);
    const result = await inspect(input);
    requireMatch(result.view.state === "connected" && result.workId === match.workId);
    return result.view;
  });
}

export async function recoverAuctioneerReport(input: RecoveryRequest) {
  const match = await inspect(input);
  const { view, workId, owner } = match;
  if (input.action === "check") {
    if (view.state === "available" || view.state === "connected") await confirmLive(match);
    return view;
  }
  requireMatch(input.revision === view.revision);
  if (input.action === "reconnect") {
    requireMatch(view.state === "available");
    return reconnect(input, match);
  }
  requireMatch(view.state === "connected");
  // Use the normal claimant's single queue and original delivery checkpoints.
  // This endpoint cannot close the user's contract or retry failed transfers.
  const { queueAuctioneerDelivery } = await import("./auctioneer2IntegrationService.js");
  const summary = await queueAuctioneerDelivery(workId, owner, {
    destination: input.destination, opTaskDescription: input.opTaskDescription, completeContract: false,
  }, input);
  const state = stateFor(summary.state, true);
  requireMatch(summary.reportId === input.reportId && ["queued", "sending", "sent"].includes(state));
  return { ...view, state, message: messages[state] };
}
