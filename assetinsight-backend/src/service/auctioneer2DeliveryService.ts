/**
 * Executes the resumable, checkpointed delivery state machine for an Auctioneer2 work
 * item. Each irreversible provider action is reconciled and persisted before advancing;
 * retries resume from durable lot/photo checkpoints, while uncertain create outcomes
 * stop for explicit reconciliation rather than risking duplicate upstream lots.
 */
import mongoose from "mongoose";
import AssetReport from "../models/asset.model.js";
import AuctioneerWorkItem, {
  type AuctioneerDeliveryDestination,
  type AuctioneerLotReportType,
  type IAuctioneerDeliveryLotCheckpoint,
  type IAuctioneerSourceLot,
  type IAuctioneerWorkItem,
} from "../models/auctioneerWorkItem.model.js";
import LotListing from "../models/lotListing.model.js";
import User from "../models/user.model.js";
import { assertReportFilesReadyForWorkflow } from "./reportReleaseService.js";
import {
  AUCTIONEER2_PHOTO_MAX_BATCH_BYTES,
  AUCTIONEER2_PHOTO_MAX_FILES_PER_REQUEST,
  Auctioneer2ClientError,
  closeContractPartForUser,
  completeConditionReport,
  completeContractTask,
  getContractScheduleAItems,
  getLot,
  markArrived,
  patchLot,
  pushToAssetInsight,
  returnProposalReviewItems,
  submitLot,
  uploadLotPhotos,
  setLotVideo,
  type Auctioneer2ProposalReviewItem,
  type Auctioneer2Record,
} from "./auctioneer2Client.js";
import {
  isProposalListWorkItem,
  proposalExtraItemRef,
  proposalListedItemRef,
  proposalLotLineIds,
  proposalReturnDescription,
} from "./auctioneerProposalList.js";
import { assertAuctioneerContractCaptureRevision, assertNoQueuedContinuationUpload, beginAuctioneerContractClose, confirmAuctioneerContractClose, withAuctioneerContractOperation } from "./auctioneerContractCloseService.js";
import { AUCTIONEER2_INCOMING_CONTRACT_STATUS, uploadConditionReportPdf } from "./auctioneer2Client.js";
import { buildLotConditionReportPdf } from "./auctioneer2ConditionReportDocument.js";
import {
  buildAuctioneerConditionReport,
  buildAuctioneerKnownLotPatch,
  buildAuctioneerUnknownLotPayload,
  resolveAuctioneerEstimatedValue,
  resolveAuctioneerLotNumber,
} from "./auctioneer2PayloadMapper.js";
import { collectApprovedPhotoUrls, loadAuctioneerPhoto, trustedPhotoSource } from "./auctioneer2PhotoService.js";
import { photoBatchSender } from "./auctioneerSmallerPhotos.js";
import { refusedBecauseLotRemoved, removedLotsMessage } from "./auctioneerRemovedLotService.js";
import { createLotPhotoResolver, firstReportImageManifest } from "../utils/lotPhotoOrder.js";
import {
  AUCTIONEER_CONTRACT_WAIT_DELAYS_MS,
  AUCTIONEER_DELIVERY_RETRY_DELAYS_MS,
  AuctioneerDeliveryError,
  AuctioneerDeliveryRetryLater,
  auctioneerContractBusy,
  auctioneerWasUnavailable,
  deliveryErrorDiagnostic,
} from "./auctioneer2DeliveryError.js";
import { frozenAuctioneerVideo } from "./auctioneer2VideoPolicy.js";
import { resolveScheduleAMapping } from "./auctioneerScheduleAMapping.js";
import { requiresScheduleAItem, scheduleAParentLotId } from "./auctioneerScheduleAItemLink.js";
import { assertAuctioneerVideoReceipt } from "./auctioneer2VideoManifest.js";
import { isSaleEventPendingWorkItem } from "./auctioneerSaleEventPending.js";
import { onlineOrSoldStatus } from "./auctioneerOnlineLotService.js";
import {
  assertAuctioneerRecoveryLot,
  normalizeRecoverySerial,
  recoverySerialMatches,
  verifyAuctioneerRecoveryIdentity,
} from "./auctioneerRecoveryIdentity.js";

/*
   Moved to its own module so the photo service can throw it too. It used to be
   defined here and therefore unavailable anywhere else, which is why that
   service threw bare Errors and had to be recognised by the wording of its
   messages instead of by what they are.
*/

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function isRecord(value: unknown): value is Auctioneer2Record {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getPath(record: Auctioneer2Record, path: string): unknown {
  let current: unknown = record;
  for (const segment of path.split(".")) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function firstText(record: Auctioneer2Record, paths: string[]): string {
  for (const path of paths) {
    const value = getPath(record, path);
    if (typeof value === "string" || typeof value === "number") {
      const text = clean(value);
      if (text) return text;
    }
  }
  return "";
}

function firstBoolean(record: Auctioneer2Record, paths: string[]): boolean {
  for (const path of paths) {
    const value = getPath(record, path);
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    if (typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (["true", "yes", "1"].includes(normalized)) return true;
      if (["false", "no", "0"].includes(normalized)) return false;
    }
  }
  return false;
}

function assertSuccessfulResponse(
  response: Auctioneer2Record,
  operation: string
): Auctioneer2Record {
  if (!isRecord(response) || response.success !== true) {
    throw new Auctioneer2ClientError(
      `Auctioneer 2.0 returned an invalid response while ${operation}.`,
      {
        statusCode: 502,
        code: "auctioneer2_invalid_response",
      }
    );
  }
  return response;
}

function isDeliverySaveConflict(error: unknown): boolean {
  return error instanceof mongoose.Error.DocumentNotFoundError || error instanceof mongoose.Error.VersionError;
}

function safeDeliveryError(error: unknown): string {
  const message = error instanceof Error ? clean(error.message) : "";
  if (isDeliverySaveConflict(error)) {
    return "The delivery changed while a checkpoint was being saved. Refresh its status before retrying; existing confirmed checkpoints have been preserved.";
  }
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  if (code === "FILES_GENERATING") {
    return "The latest report files are still being generated. Wait for them to finish, then retry the same Auctioneer delivery.";
  }
  if (code === "FILES_UNAVAILABLE") {
    return "The latest report files are incomplete or generation failed. Open the saved preview and regenerate its files before retrying the same Auctioneer delivery.";
  }
  if (
    error instanceof Auctioneer2ClientError ||
    error instanceof AuctioneerDeliveryError ||
    message.startsWith("A report photo") ||
    message.startsWith("Auctioneer delivery accepts") ||
    message.startsWith("Unable to resolve the report photo") ||
    message.startsWith("R2_BUCKET_NAME") ||
    message.startsWith("A selected report attachment") ||
    message.startsWith("A selected Cloudinary attachment")
  ) {
    return message.slice(0, 500);
  }
  return "Auctioneer delivery failed while preparing or uploading the approved report data.";
}

function normalizeStatus(value: unknown): string {
  return clean(value).toLowerCase().replace(/[^a-z0-9]/g, "");
}

function remoteLotStatus(lot: Auctioneer2Record): string {
  return normalizeStatus(
    firstText(lot, ["status", "lot.status", "newStatus", "data.status"])
  );
}

function responseStatus(response: Auctioneer2Record): string {
  return normalizeStatus(
    firstText(response, ["newStatus", "status", "lot.status", "data.status"])
  );
}

function remoteConditionReportDone(lot: Auctioneer2Record): boolean {
  return firstBoolean(lot, [
    "conditionReportDone",
    "condition_report_done",
    "lot.conditionReportDone",
    "lot.condition_report_done",
  ]);
}

/*
   ── A LOT SENT BACK FOR RE-INSPECTION IS NOT FINISHED ─────────────────────

   The Operations To-Do Board can push a lot back to Asset Insight to be looked
   at again. Such a lot usually still carries conditionReportDone from its FIRST
   report, and sits at OpToDo — exactly what a finished OpToDoBoard delivery
   looks like. Read that way, a re-inspection delivered to the To-Do Board was
   taken as already done and nothing was sent: no PATCH, no photos, and no
   complete-cr, which is the call that tells Auctioneer the job came back.

   Auctioneer now says so outright: awaitingAssetInsightReinspection is true
   while a To-Do Board job for the lot is out with Asset Insight and not yet
   finished. While it is true the lot is never treated as finished, whatever
   its status and flags say, so it gets the full send of an unfinished lot.

   Missing — an older Auctioneer — or false keeps the earlier reading exactly.
   It also stays safe across a retry: once complete-cr lands, Auctioneer
   finishes the job, the flag drops, and a retry that lost the response sees
   the lot as finished again instead of sending it twice.
*/
function remoteAwaitingReinspection(lot: Auctioneer2Record): boolean {
  return firstBoolean(lot, [
    "awaitingAssetInsightReinspection",
    "lot.awaitingAssetInsightReinspection",
  ]);
}

function isFinalRemoteState(
  remote: Auctioneer2Record,
  destination: AuctioneerDeliveryDestination
): boolean {
  if (remoteAwaitingReinspection(remote)) return false;
  const status = remoteLotStatus(remote);
  if (destination === "LottingBoard") return status === "lotting";
  return status === "optodo" && remoteConditionReportDone(remote);
}

async function persistDelivery(workItem: IAuctioneerWorkItem): Promise<void> {
  workItem.markModified("delivery");
  // The audit hook adds a revision-specific $where for this save. A delivery
  // deliberately reuses its document across checkpoints; retaining that fence
  // after a successful save makes the next save query the already-consumed
  // revision. Keep caller predicates, but do not carry the hook's transient CAS
  // into the next operation. Every save still obtains a fresh audit preimage.
  const originalWhere = workItem.$where;
  try {
    await workItem.save();
  } finally {
    workItem.$where = originalWhere;
  }
}

function approvedLots(report: any, manifest: any): any[] {
  const previewData =
    isRecord(manifest?.previewData) ? manifest.previewData : report?.preview_data;
  if (Array.isArray(previewData?.lots)) return previewData.lots;
  if (Array.isArray(report?.lots)) return report.lots;
  return [];
}

// A recovered assignment is permission to return one released report to
// one existing lot. Never let an edited or stale alias turn this into a
// positional match, split, new lot or Proposal return.
function assertRecoveredDeliveryScope(work: IAuctioneerWorkItem, report: any, manifest: any) {
  const link = work.reportRecovery;
  if (!link) return;
  const source = work.snapshot?.lots?.[0];
  const checkpoint = work.delivery.lots?.[0];
  const owner = clean(work.claimedBy);
  const matches = (rows: any) => Array.isArray(rows) && rows.length === 1 &&
    rows[0]?.auctioneer_source_key === link.sourceKey && !clean(rows[0]?.auctioneer_source_parent_key) &&
    !clean(rows[0]?.schedule_a_parent_lot_id) && recoverySerialMatches(rows[0], link.serial);
  if (work.kind !== "scheduleA" || isProposalWorkItem(work) || !owner || clean(work.assignmentUserId) !== owner ||
      !["asset", "lotListing"].includes(work.selectedReportType) ||
      work.snapshot?.lots?.length !== 1 || !source || source.severalLots || !link.lotId || !link.sourceKey ||
      work.linkedReportModel !== (work.selectedReportType === "asset" ? "AssetReport" : "LotListing") ||
      work.delivery.lots?.length !== 1 || checkpoint?.sourceKey !== link.sourceKey ||
      checkpoint.sourceLotId !== link.lotId || checkpoint.sourceSubmissionId !== source.submissionId ||
      checkpoint.createdLotId || checkpoint.createdSubmissionId || manifest.destination !== work.delivery.destination ||
      source.lotId !== link.lotId || source.sourceKey !== link.sourceKey || clean(source.lotNumber) !== link.lotNumber ||
      normalizeRecoverySerial(source.serialNumber) !== link.serial ||
      clean(link.reportId) !== clean(report._id) || clean(report.auctioneerWorkItem) !== clean(work._id) ||
      clean(report.user) !== owner || clean(report.contract_no) !== clean(work.contract.contractNo) ||
      report.status !== "approved" || report.release_status !== "released" || report.adminArchivedAt ||
      report.is_draft_preview || report.report_type_change?.replaced_by_report_id ||
      clean(manifest.workItemId) !== clean(work._id) || clean(manifest.reportId) !== clean(link.reportId) ||
      manifest.reportType !== work.selectedReportType || !matches(manifest.previewData?.lots) ||
      !matches(report.lots) || !matches(report.preview_data?.lots)) {
    throw new AuctioneerDeliveryError("This recovered report no longer matches the approved Schedule A assignment. Review the link before sending.");
  }
}

function resolveSourceLot(
  workItem: IAuctioneerWorkItem,
  lot: any,
  index: number
): IAuctioneerSourceLot | undefined {
  const sources = Array.isArray(workItem.snapshot?.lots)
    ? workItem.snapshot.lots
    : [];
  const requestedKey = clean(lot?.auctioneer_source_key);
  /*
     A split lot's own key matches no source — it is minted downstream as
     "<parent>:split:<id>" precisely so Auctioneer's (contractId, contractLotRef)
     de-duplication treats each split as its own lot rather than a replay of the
     first. Its PARENT key is the one that names a real Schedule A line, and
     resolving through it keeps the split away from the positional fallback
     below, which would otherwise hand it whichever source sits at its index.
  */
  const parentKey = clean(lot?.auctioneer_source_parent_key);
  if (parentKey) return sources.find((source) => source.sourceKey === parentKey);
  return (
    (requestedKey
      ? sources.find((source) => source.sourceKey === requestedKey)
      : undefined) ||
    (parentKey
      ? sources.find((source) => source.sourceKey === parentKey)
      : undefined) ||
    sources[index] ||
    (workItem.kind === "unknown" ? sources[0] : undefined)
  );
}

function sourceLotForMapping(source: IAuctioneerSourceLot | undefined): any {
  if (!source) return {};
  return {
    ...(source.raw && typeof source.raw === "object" ? source.raw : {}),
    ...source,
  };
}

function deterministicUnknownSourceKey(
  workItem: IAuctioneerWorkItem,
  lot: any,
  index: number
): string {
  return (
    clean(lot?.auctioneer_source_key) ||
    (index === 0 ? clean(workItem.snapshot?.lots?.[0]?.sourceKey) : "") ||
    `${String(workItem._id)}:unknown:${index + 1}`
  );
}

// Schedule A lines are a locked one-to-one mapping: index/key drift could update
// the wrong upstream lot and must fail closed. Lots SPLIT out of a line are the
// exception — they are new lots naming a known parent, so they are matched by
// that parent rather than by position, and counted separately from the lines.
// Unknown lots may be new, so they receive stable local keys that survive
// retries and anchor their delivery checkpoints.
function synchronizeCheckpoints(
  workItem: IAuctioneerWorkItem,
  lots: any[]
): IAuctioneerDeliveryLotCheckpoint[] {
  const existing = new Map(
    (workItem.delivery?.lots || []).map((checkpoint) => [
      checkpoint.sourceKey,
      checkpoint,
    ])
  );

  if (workItem.kind === "scheduleA") {
    let mappings: ReturnType<typeof resolveScheduleAMapping>;
    try {
      mappings = resolveScheduleAMapping(workItem.snapshot?.lots || [], lots.map(lot => ({
        key: lot?.auctioneer_source_key,
        parentKey: lot?.auctioneer_source_parent_key,
      })));
    } catch (error) {
      throw new AuctioneerDeliveryError(error instanceof Error ? error.message : "Invalid Schedule A mapping.");
    }
    // The delivery loop indexes report photos by checkpoint position.
    return mappings.map(({ source, key }) => {
      const previous = existing.get(key);
      if (previous && (clean(previous.sourceLotId) !== clean(source.lotId) ||
          clean(previous.sourceSubmissionId) !== clean(source.submissionId))) {
        throw new AuctioneerDeliveryError("The saved Schedule A delivery lineage has changed. Contact support before retrying.");
      }
      return previous || {
        sourceKey: key,
        sourceLotId: source.lotId,
        sourceSubmissionId: source.submissionId,
        status: "pending" as const,
      };
    });
  }

  if (lots.length === 0) {
    throw new AuctioneerDeliveryError(
      "The approved report does not contain any lots to send."
    );
  }
  return lots.map((lot, index) => {
    const sourceKey = deterministicUnknownSourceKey(workItem, lot, index);
    return (
      existing.get(sourceKey) || {
        sourceKey,
        status: "pending",
      }
    );
  });
}

function globalReportImageUrls(report: any, manifest: any): string[] {
  const previewData = manifest?.previewData || {};
  return firstReportImageManifest(
    previewData.imageUrls, previewData.image_urls, report?.imageUrls, report?.image_urls,
  );
}

function approvedPhotoUrls(report: any, manifest: any, lot: any, lotIndex: number): string[] {
  if (manifest?.photoOrderVersion === 2) {
    const saved = manifest.photoUrlsByLot?.[lotIndex];
    if (!Array.isArray(saved) || saved.some((url) => typeof url !== "string" || !url.trim())) {
      throw new AuctioneerDeliveryError("The saved delivery photo manifest is incomplete. Contact support before retrying.");
    }
    return saved;
  }
  const previewData = manifest?.previewData || {};
  const globalUrls = globalReportImageUrls(report, manifest);
  return createLotPhotoResolver(globalUrls, previewData.deleted_image_indexes, previewData.deleted_image_urls)(lot).map((photo) => photo.url);
}

// Compatibility comparison only. Old checkpoints refer to this exact derived
// order; changing it after a confirmed or ambiguous upload would skip/relabel
// photos. Never replay a partial legacy delivery against the corrected order.
function legacyApprovedPhotoUrls(report: any, manifest: any, lot: any): string[] {
  const preview = manifest?.previewData || {};
  const array = (value: unknown): any[] => Array.isArray(value) ? value : [];
  const globals = [...new Set([...array(report?.imageUrls), ...array(preview.imageUrls), ...array(preview.image_urls)].map(clean).filter(Boolean))];
  const deletedUrls = new Set([...array(preview.deleted_image_urls), ...array(lot?.deleted_image_urls)].map(clean).filter(Boolean));
  const deletedIndexes = new Set(array(preview.deleted_image_indexes).map(Number).filter(Number.isInteger));
  const indexed = [...array(lot?.image_indexes), ...array(lot?.extra_image_indexes)]
    .map(Number).filter((index) => Number.isInteger(index) && index >= 0 && !deletedIndexes.has(index) && globals[index])
    .map((index) => globals[index]);
  const nested = array(lot?.items).flatMap((item) => [item?.image_url, ...array(item?.image_urls)]).map(clean).filter(Boolean);
  return [...new Set([...collectApprovedPhotoUrls(lot), ...indexed, ...nested])].filter((url) => !deletedUrls.has(url));
}

function remotePhotoNames(remote: Auctioneer2Record): string[] {
  const photos = Array.isArray(remote.photos)
    ? remote.photos
    : Array.isArray(getPath(remote, "lot.photos"))
      ? (getPath(remote, "lot.photos") as unknown[])
      : [];
  return photos
    .map((photo) => {
      if (typeof photo === "string") return photo;
      if (!isRecord(photo)) return "";
      return firstText(photo, ["filename", "fileName", "name", "url"]);
    })
    .map((value) => clean(value).toLowerCase())
    .filter(Boolean);
}

function uploadedRangeFromStep(step: unknown): number {
  const match = /^photos_uploaded:(\d+)$/.exec(clean(step));
  return match ? Number(match[1]) : 0;
}

function inFlightPhotoRange(step: unknown): { start: number; end: number } | null {
  const match = /^uploading_photos:(\d+):(\d+)$/.exec(clean(step));
  if (!match) return null;
  return { start: Number(match[1]), end: Number(match[2]) };
}

function remoteContainsPhotoRange(
  remote: Auctioneer2Record,
  lotIndex: number,
  start: number,
  end: number
): boolean {
  const names = remotePhotoNames(remote);
  for (let index = start; index < end; index += 1) {
    const prefix = `lot-${String(lotIndex + 1).padStart(3, "0")}-photo-${String(
      index + 1
    ).padStart(3, "0")}`;
    if (!names.some((name) => name.includes(prefix))) return false;
  }
  return end > start;
}

async function uploadApprovedPhotos(input: {
  workItem: IAuctioneerWorkItem;
  checkpoint: IAuctioneerDeliveryLotCheckpoint;
  report: any;
  manifest: any;
  lot: any;
  lotId: string;
  lotIndex: number;
}): Promise<void> {
  const { workItem, checkpoint, report, manifest, lot, lotId, lotIndex } = input;
  if (checkpoint.photosUploadedAt) return;

  const urls = approvedPhotoUrls(report, manifest, lot, lotIndex);
  if (urls.length === 0) {
    checkpoint.photosUploadedAt = new Date();
    checkpoint.step = "photos_uploaded:0";
    await persistDelivery(workItem);
    return;
  }

  let offset = uploadedRangeFromStep(checkpoint.step);
  // Persisting "uploading" before the provider call leaves an ambiguous window on crash.
  // Deterministic filenames let a retry inspect the remote lot and advance without
  // uploading a confirmed batch twice.
  const inFlight = inFlightPhotoRange(checkpoint.step);
  if (inFlight) {
    const remote = await getLot(lotId);
    if (
      remoteContainsPhotoRange(
        remote,
        lotIndex,
        inFlight.start,
        inFlight.end
      )
    ) {
      offset = inFlight.end;
      checkpoint.step = `photos_uploaded:${offset}`;
      await persistDelivery(workItem);
    } else {
      offset = inFlight.start;
    }
  }

  const sendBatch = photoBatchSender((photos) => uploadLotPhotos(lotId, photos));
  while (offset < urls.length) {
    // Load only the next bounded JSON/Base64 batch. The provider limit is based
    // on decoded bytes, so the worker must partition by both image count and
    // binary size before the client expands the buffers into Base64 strings.
    const photos = [];
    let end = offset;
    let decodedBatchBytes = 0;
    while (
      end < urls.length &&
      photos.length < AUCTIONEER2_PHOTO_MAX_FILES_PER_REQUEST
    ) {
      const photo = await loadAuctioneerPhoto(urls[end], lotIndex, end);
      if (
        photos.length > 0 &&
        decodedBatchBytes + photo.buffer.byteLength >
          AUCTIONEER2_PHOTO_MAX_BATCH_BYTES
      ) {
        break;
      }
      photos.push({ ...photo, order: end });
      decodedBatchBytes += photo.buffer.byteLength;
      end += 1;
    }

    if (photos.length === 0 || end <= offset) {
      throw new AuctioneerDeliveryError(
        "Unable to construct a valid Auctioneer photo upload batch."
      );
    }
    // Loading a batch may take time. Confirm the same push is still active
    // before recording an in-flight write, including after a worker restart.
    if (workItem.reportRecovery) await verifyAuctioneerRecoveryIdentity(workItem);
    checkpoint.status = "processing";
    checkpoint.step = `uploading_photos:${offset}:${end}`;
    checkpoint.lastError = undefined;
    await persistDelivery(workItem);

    assertSuccessfulResponse(
      await sendBatch(
        photos.map(({ buffer, filename, contentType, order }) => ({
          buffer,
          filename,
          contentType,
          order,
        }))
      ),
      "uploading lot photos"
    );
    offset = end;
    checkpoint.step = `photos_uploaded:${offset}`;
    await persistDelivery(workItem);
  }

  checkpoint.photosUploadedAt = new Date();
  await persistDelivery(workItem);
}

function completeCrBody(input: {
  lot: any;
  destination: AuctioneerDeliveryDestination;
  opTaskDescription?: string;
  completedBy: string;
  submissionGuid?: string;
  /**
   * A lot sent before it has a sale (auctioneerSaleEventPending.ts): no
   * number goes back, so Auctioneer keeps its own until it assigns the sale.
   */
  keepAuctioneerLotNumber?: boolean;
}) {
  const lotNumber = input.keepAuctioneerLotNumber ? undefined : resolveAuctioneerLotNumber(input.lot);
  return {
    ...(lotNumber ? { lotNumber } : {}),
    estimatedValue: resolveAuctioneerEstimatedValue(input.lot),
    conditionReport: buildAuctioneerConditionReport(input.lot),
    destination: input.destination,
    ...(input.opTaskDescription
      ? { opTaskDescription: input.opTaskDescription }
      : {}),
    completedBy: input.completedBy,
    ...(input.submissionGuid ? { submissionGuid: input.submissionGuid } : {}),
  };
}

/*
   ── A SEND GOES THROUGH (owner 2026-12-19) ───────────────────────────────

   "remove all this blocks and let the report go through." Sends kept failing
   for reasons that never needed to stop the lot itself (Erik Parker's 826110
   and 826258, Cullen Sutherland's 826188, Jacob Adams' NB93571), and Retry
   repeated the same refusal forever. So a send now carries on wherever
   Auctioneer's refusal is about something the lot can go without, and says
   so on the delivery instead:

     - LOT NUMBER ALREADY TAKEN. The report's number (often read off the lot
       tag in the first photo) is already used by another lot. Since
       2026-12-19 Auctioneer refuses only a number another lot on the SAME
       CONTRACT holds (owner: "Only refuse if the contract has same lot
       number"); other contracts in the sale may share it. When it still
       refuses, the condition report is completed again without the number:
       the lot keeps Auctioneer's own number, and the delivery records the
       number that was refused (lotNumberKept).
     - VIDEO REFUSED. Auctioneer would not take the lot's video link, or the
       saved link is no longer published. The lot goes without it (videoSkipped).
     - CLOSE MY PART NOT POSSIBLE YET. Every lot is sent, but the part cannot
       be closed (another of the user's sends failed, a reserved next lot, the
       work belongs to someone else, the other send never finished). The send
       counts as sent and the part stays open (closeLeftOpen); the user closes
       it later with Close my part.

   What still stops a send: Auctioneer slow or down (it tries again by
   itself), a refusal of the lot itself (contract completed, Schedule A item
   missing), and the checks that stop a lot being sent twice or onto the
   wrong lot. A close already asked of Auctioneer that did not confirm also
   keeps retrying: it may have closed, and sending on as if it had not could
   clash with it.
*/
function isLotNumberTaken(error: unknown): boolean {
  return error instanceof Auctioneer2ClientError && error.code === "LOT_NUMBER_CONFLICT";
}

/** complete-cr, sent again without the lot number when Auctioneer says it is taken. */
async function completeCrKeepingNumberOnClash(
  checkpoint: IAuctioneerDeliveryLotCheckpoint,
  lotId: string,
  body: ReturnType<typeof completeCrBody>,
  operation: string
): Promise<Auctioneer2Record> {
  try {
    return assertSuccessfulResponse(await completeConditionReport(lotId, body), operation);
  } catch (error) {
    if (!body.lotNumber || !isLotNumberTaken(error)) throw error;
    const { lotNumber, ...withoutNumber } = body;
    // A 409 completed nothing, so asking again without the number is safe.
    const response = assertSuccessfulResponse(await completeConditionReport(lotId, withoutNumber), operation);
    checkpoint.lotNumberKept = { requested: String(lotNumber), at: new Date() };
    return response;
  }
}

async function reconcileCompletedLotNumber(
  lotId: string,
  lot: any,
  remote: Auctioneer2Record,
  keepAuctioneerLotNumber = false,
  checkpoint?: IAuctioneerDeliveryLotCheckpoint
): Promise<void> {
  // A sale-pending lot keeps Auctioneer's number (auctioneerSaleEventPending.ts).
  if (keepAuctioneerLotNumber) return;
  const lotNumber = resolveAuctioneerLotNumber(lot);
  const numberPaths = ["lotNumber", "lot_number", "lot.lotNumber", "lot.lot_number"];
  const remoteNumber = firstText(remote, numberPaths);
  if (!lotNumber || lotNumber === remoteNumber) return;

  // A prior completion (including an older worker) may have moved the CR but
  // left its number unset. Update only that field; never replay photos or CR.
  // A lost response is safe to retry because assigning the same number is a no-op.
  let response: Auctioneer2Record;
  try {
    response = assertSuccessfulResponse(
      await patchLot(lotId, { lotNumber }),
      "returning the completed CR lot number"
    );
  } catch (error) {
    // Taken by another lot in the sale: the lot keeps Auctioneer's number (A SEND GOES THROUGH).
    if (!isLotNumberTaken(error)) throw error;
    if (checkpoint) checkpoint.lotNumberKept = { requested: lotNumber, at: new Date() };
    return;
  }
  if (
    Array.isArray(response.updatedFields) &&
    response.updatedFields.includes("lotNumber")
  ) return;
  const verified = await getLot(lotId);
  if (firstText(verified, numberPaths) !== lotNumber) {
    throw new AuctioneerDeliveryError(
      "Auctioneer did not confirm the lot number for the completed CR. Retry sending or contact support."
    );
  }
}

/**
 * Stores the lot's own condition-report PDF in Auctioneer, once its condition
 * report is complete there (owner 2026-10-29; auctioneer2ConditionReportDocument).
 * Checkpointed, so a retry only does what is left. A report with no lot at
 * this position has no PDF to send, and the lot still counts as sent; any
 * other failure fails the delivery, so it is retried rather than lost, as the
 * PDFs were from 2026-08-31.
 */
async function storeLotConditionReportPdf(input: {
  workItem: IAuctioneerWorkItem;
  checkpoint: IAuctioneerDeliveryLotCheckpoint;
  report: any;
  manifest: any;
  lotIndex: number;
  lotId: string;
  completedBy: string;
}): Promise<void> {
  const { workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy } = input;
  if (checkpoint.conditionReportPdfStoredAt) return;
  checkpoint.status = "processing";
  checkpoint.step = "storing_condition_report_pdf";
  await persistDelivery(workItem);
  const pdf = await buildLotConditionReportPdf({
    report, manifest, lotIndex, contractNo: workItem.contract.contractNo,
    ...(workItem.reportRecovery ? { auctioneerLotNumber: workItem.reportRecovery.lotNumber } : {}),
  });
  if (!pdf) {
    checkpoint.step = "condition_report_pdf_unavailable";
    await persistDelivery(workItem);
    return;
  }
  if (workItem.reportRecovery) {
    // The task may already have left Incoming, but the PDF must still go
    // to the same completed lot, never to a subsequent reinspection.
    const remote = await getLot(lotId);
    assertAuctioneerRecoveryLot(workItem, remote);
    if (!isFinalRemoteState(remote, manifest.destination) || remote.conditionReportDone !== true ||
        remote.awaitingAssetInsightReinspection !== false) {
      throw new AuctioneerDeliveryError("Auctioneer has not confirmed completion of this recovered lot. Check its status before retrying the PDF.");
    }
  }
  assertSuccessfulResponse(
    await uploadConditionReportPdf(lotId, pdf, completedBy),
    "storing the lot's condition-report PDF"
  );
  checkpoint.conditionReportPdfStoredAt = new Date();
  checkpoint.step = "condition_report_pdf_stored";
  await persistDelivery(workItem);
}

/**
 * A retried send whose lot the office has already put online, or sold, is
 * finished without writing to the lot (A LOT ALREADY ONLINE IS LEFT ALONE,
 * auctioneerOnlineLotService.ts). A first send is not covered: its photos are
 * the work itself.
 */
async function finishIfAlreadyOnline(
  workItem: IAuctioneerWorkItem,
  checkpoint: IAuctioneerDeliveryLotCheckpoint,
  remote: Auctioneer2Record
): Promise<boolean> {
  const status = onlineOrSoldStatus(remote);
  if (!status) return false;
  checkpoint.finishedInAuctioneer = { status, at: new Date() };
  checkpoint.status = "sent";
  checkpoint.step = "sent";
  checkpoint.lastError = undefined;
  await persistDelivery(workItem);
  return true;
}

async function deliverScheduleALot(input: {
  workItem: IAuctioneerWorkItem;
  checkpoint: IAuctioneerDeliveryLotCheckpoint;
  report: any;
  manifest: any;
  lot: any;
  source: IAuctioneerSourceLot;
  lotIndex: number;
  destination: AuctioneerDeliveryDestination;
  opTaskDescription?: string;
  completedBy: string;
  retrying: boolean;
}): Promise<void> {
  const {
    workItem,
    checkpoint,
    report,
    manifest,
    lot,
    source,
    lotIndex,
    destination,
    opTaskDescription,
    completedBy,
    retrying,
  } = input;
  const lotId = clean(checkpoint.sourceLotId || source.lotId);
  if (!lotId) {
    throw new AuctioneerDeliveryError(
      "A locked Schedule A lot is missing its Auctioneer lot ID."
    );
  }

  const recovered = workItem.reportRecovery;
  const keepNumber = !!recovered || isSaleEventPendingWorkItem(workItem);
  if (recovered || !checkpoint.conditionReportCompletedAt) {
    // The provider may have committed a previous completion whose response was lost.
    // Remote final state is stronger evidence than the missing local timestamp.
    const remote = await getLot(lotId);
    if (retrying && !recovered && await finishIfAlreadyOnline(workItem, checkpoint, remote)) return;
    const final = isFinalRemoteState(remote, destination);
    if (recovered) {
      if (final) {
        // Only our own complete-cr attempt can consume this assignment. A
        // completed task may legitimately have disappeared from Incoming.
        assertAuctioneerRecoveryLot(workItem, remote);
        if (!checkpoint.patchedAt || !checkpoint.photosUploadedAt ||
            (!checkpoint.conditionReportCompletedAt && checkpoint.step !== "completing_condition_report") ||
            remote.conditionReportDone !== true || remote.awaitingAssetInsightReinspection !== false) {
          throw new AuctioneerDeliveryError("Auctioneer already shows this recovered lot as finished. Verify the existing delivery before retrying.");
        }
      } else {
        if (checkpoint.conditionReportCompletedAt) {
          throw new AuctioneerDeliveryError("The recovered lot changed after completion. Verify the existing delivery before retrying.");
        }
        await verifyAuctioneerRecoveryIdentity(workItem, remote);
      }
    }
    if (final && !checkpoint.conditionReportCompletedAt) {
      await reconcileCompletedLotNumber(lotId, lot, remote, keepNumber, checkpoint);
      checkpoint.conditionReportCompletedAt = new Date();
      await storeLotConditionReportPdf({ workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy });
      checkpoint.status = "sent";
      checkpoint.step = "sent";
      checkpoint.lastError = undefined;
      await persistDelivery(workItem);
      return;
    }
  }

  if (!checkpoint.patchedAt) {
    checkpoint.status = "processing";
    checkpoint.step = "patching";
    await persistDelivery(workItem);
    const patch = buildAuctioneerKnownLotPatch(
      lot,
      sourceLotForMapping(source),
      { useSourceFallbacks: false }
    );
    if (recovered) {
      // These fields establish identity and may not be replaced with local
      // capture labels or differently formatted serials.
      delete patch.serialNumber;
      delete patch.lotNumber;
      delete patch.lot_number;
    }
    if (Object.keys(patch).length > 0) {
      assertSuccessfulResponse(
        await patchLot(lotId, patch),
        "updating a Schedule A lot"
      );
    }
    checkpoint.patchedAt = new Date();
    checkpoint.step = "patched";
    await persistDelivery(workItem);
  }

  await uploadApprovedPhotos({
    workItem,
    checkpoint,
    report,
    manifest,
    lot,
    lotId,
    lotIndex,
  });
  await uploadApprovedVideo({ workItem, checkpoint, report, manifest, lot, lotId, lotIndex });

  if (!checkpoint.conditionReportCompletedAt) {
    if (recovered) await verifyAuctioneerRecoveryIdentity(workItem);
    checkpoint.status = "processing";
    checkpoint.step = "completing_condition_report";
    await persistDelivery(workItem);
    await completeCrKeepingNumberOnClash(
      checkpoint,
      lotId,
      completeCrBody({
        lot,
        destination,
        opTaskDescription,
        completedBy,
        submissionGuid: checkpoint.sourceSubmissionId || source.submissionId,
        keepAuctioneerLotNumber: keepNumber,
      }),
      "completing a Schedule A condition report"
    );
    checkpoint.conditionReportCompletedAt = new Date();
  }
  await storeLotConditionReportPdf({ workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy });

  checkpoint.status = "sent";
  checkpoint.step = "sent";
  checkpoint.lastError = undefined;
  await persistDelivery(workItem);
}

async function requireUnknownLotReconciliation(
  workItem: IAuctioneerWorkItem,
  checkpoint: IAuctioneerDeliveryLotCheckpoint,
  reason: string
): Promise<never> {
  checkpoint.status = "needs_reconciliation";
  checkpoint.lastError = reason;
  workItem.delivery.status = "needs_reconciliation";
  workItem.delivery.failedAt = new Date();
  workItem.delivery.lastError = reason;
  workItem.delivery.reconciliation = {
    required: true,
    sourceKey: checkpoint.sourceKey,
    reason,
    requestedAt: new Date(),
  };
  await persistDelivery(workItem);
  throw new AuctioneerDeliveryError(reason);
}

/**
 * Auctioneer answered a lot submitted on its own by holding it for the
 * Proposal's review (BUG-501, 202 with no lot). The runner then returns the
 * report's lots together through review-items instead; the held lot is
 * replaced there, under the same reference.
 */
class ProposalHeldForReview extends Error {}

/**
 * A Proposal's work: worked from its list, or the older single-user flow
 * (owner 2026-10-29). Recognised by the status Auctioneer gave the contract
 * when it was claimed, which a Re-Open or a Create Lot & Continue capture
 * carries too.
 */
function isProposalWorkItem(workItem: IAuctioneerWorkItem): boolean {
  if (isProposalListWorkItem(workItem)) return true;
  const status = clean((workItem.snapshot?.contract as Record<string, unknown> | undefined)?.status);
  return status.toLowerCase() === AUCTIONEER2_INCOMING_CONTRACT_STATUS.toLowerCase();
}

async function deliverUnknownLot(input: {
  workItem: IAuctioneerWorkItem;
  checkpoint: IAuctioneerDeliveryLotCheckpoint;
  report: any;
  manifest: any;
  lot: any;
  source?: IAuctioneerSourceLot;
  lotIndex: number;
  destination: AuctioneerDeliveryDestination;
  opTaskDescription?: string;
  completedBy: string;
  retrying: boolean;
}): Promise<void> {
  const {
    workItem,
    checkpoint,
    report,
    manifest,
    lot,
    source,
    lotIndex,
    destination,
    opTaskDescription,
    completedBy,
    retrying,
  } = input;

  let lotId = clean(checkpoint.createdLotId);
  if (lotId && retrying) {
    const created = await getLot(lotId);
    if (checkpoint.conditionReportCompletedAt && onlineOrSoldStatus(created)) {
      // Its condition report went in before the office posted it: only the PDF is left.
      await storeLotConditionReportPdf({ workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy });
      checkpoint.status = "sent";
      checkpoint.step = "sent";
      checkpoint.lastError = undefined;
      await persistDelivery(workItem);
      return;
    }
    if (await finishIfAlreadyOnline(workItem, checkpoint, created)) return;
  }
  if (!lotId) {
    if (checkpoint.step === "submitting") {
      await requireUnknownLotReconciliation(
        workItem,
        checkpoint,
        "The Unknown Lot submission outcome is uncertain. Reconcile the upstream lot before retrying."
      );
    }
    const eventId = clean(workItem.contract.eventId);
    if (!eventId) {
      throw new AuctioneerDeliveryError(
        "The Auctioneer contract is missing the event ID required to create an Unknown Lot."
      );
    }

    /*
       Present only for a lot split out of a Schedule A line. It names the
       PARENT LOT in Auctioneer — source.lotId, the same id the patch path
       uses — and Auctioneer copies that lot's commission onto both the new
       Schedule A line and the new lot, so the consignor is charged the rate
       they signed for.

       Owner 2026-10-28: a lot captured on a Schedule A contract's extra
       (unknown) work names its Schedule A item the same way, through the
       parent lot the appraiser chose (schedule_a_parent_lot_id). Send has
       already refused a lot without a valid one; Auctioneer refuses it too.
       A link is never sent for work that does not require one.

       Absent for a genuinely new Unknown lot on a contract with no Schedule
       A, which has no line to inherit from and takes the contract's terms.
    */
    const scheduleAParentRef =
      (clean((lot as any)?.auctioneer_source_parent_key) && source?.lotId
        ? clean(source.lotId)
        : "") ||
      (requiresScheduleAItem(workItem) ? scheduleAParentLotId(lot) : "");

    checkpoint.status = "processing";
    checkpoint.step = "submitting";
    checkpoint.lastError = undefined;
    await persistDelivery(workItem);
    let response: Auctioneer2Record;
    try {
      response = assertSuccessfulResponse(
        await submitLot(
          buildAuctioneerUnknownLotPayload({
            lot,
            sourceLot: sourceLotForMapping(source),
            contractId: workItem.contract.id,
            eventId,
            contractLotRef: `${workItem.clientSubmissionId}:${lotIndex + 1}`,
            ...(scheduleAParentRef ? { scheduleAParentRef } : {}),
            destination,
            opTaskDescription,
            submittedBy: completedBy,
          })
        ),
        "creating an Unknown Lot"
      );
      if (response.proposalReview === true) {
        checkpoint.status = "pending";
        checkpoint.step = "pending";
        await persistDelivery(workItem);
        throw new ProposalHeldForReview();
      }
    } catch (error) {
      if (error instanceof ProposalHeldForReview) throw error;
      // A gateway error can arrive after Auctioneer has created the lot.
      // Require confirmation before repeating this creation.
      if (
        error instanceof Auctioneer2ClientError &&
        (error.ambiguousWrite || (error.upstreamStatus ?? 0) >= 500)
      ) {
        await requireUnknownLotReconciliation(
          workItem,
          checkpoint,
          "Auctioneer did not confirm whether the Unknown Lot was created. Reconcile it before retrying."
        );
      }
      checkpoint.step = "pending";
      await persistDelivery(workItem);
      throw error;
    }

    lotId = firstText(response, [
      "rowGuid",
      "row_guid",
      "lotRowGuid",
      "lot_row_guid",
      "lot.rowGuid",
      "lot.row_guid",
      "lot.id",
      "lotId",
      "data.rowGuid",
      "data.row_guid",
      "data.lotRowGuid",
      "data.lot_row_guid",
      "data.lot.rowGuid",
      "data.lot.row_guid",
      "data.lot.id",
      "data.lotId",
    ]);
    const submissionId = firstText(response, [
      "submissionId",
      "submissionGuid",
      "data.submissionId",
    ]);
    if (!lotId) {
      await requireUnknownLotReconciliation(
        workItem,
        checkpoint,
        "Auctioneer accepted the Unknown Lot request without returning a lot ID. Reconcile it before retrying."
      );
    }
    checkpoint.createdLotId = lotId;
    checkpoint.createdSubmissionId = submissionId || undefined;
    checkpoint.status = "processing";
    checkpoint.step = "submitted";
    await persistDelivery(workItem);
  }

  await uploadApprovedPhotos({
    workItem,
    checkpoint,
    report,
    manifest,
    lot,
    lotId,
    lotIndex,
  });
  await uploadApprovedVideo({ workItem, checkpoint, report, manifest, lot, lotId, lotIndex });

  let remote = await getLot(lotId);
  if (isFinalRemoteState(remote, destination)) {
    await reconcileCompletedLotNumber(lotId, lot, remote, false, checkpoint);
    checkpoint.conditionReportCompletedAt =
      checkpoint.conditionReportCompletedAt || new Date();
    await storeLotConditionReportPdf({ workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy });
    checkpoint.status = "sent";
    checkpoint.step = "sent";
    checkpoint.lastError = undefined;
    await persistDelivery(workItem);
    return;
  }

  let status = remoteLotStatus(remote);
  if (status === "awaitingarrival") {
    checkpoint.status = "processing";
    checkpoint.step = "marking_arrived";
    await persistDelivery(workItem);
    const response = assertSuccessfulResponse(
      await markArrived(lotId, { arrivedBy: completedBy }),
      "marking an Unknown Lot as arrived"
    );
    status = responseStatus(response);
    if (status !== "arrived") {
      remote = await getLot(lotId);
      status = remoteLotStatus(remote);
    }
    if (status !== "arrived") {
      throw new AuctioneerDeliveryError(
        "Auctioneer returned an unexpected state after marking the Unknown Lot as arrived."
      );
    }
    checkpoint.arrivedAt = new Date();
    checkpoint.step = "arrived";
    await persistDelivery(workItem);
  }

  if (status === "arrived") {
    checkpoint.status = "processing";
    checkpoint.step = "pushing_to_asset_insight";
    await persistDelivery(workItem);
    const response = assertSuccessfulResponse(
      await pushToAssetInsight(lotId, { pushedBy: completedBy }),
      "pushing an Unknown Lot to Asset Insight"
    );
    const returnedSubmissionId = firstText(response, [
      "submissionId",
      "submissionGuid",
      "data.submissionId",
    ]);
    if (returnedSubmissionId) {
      checkpoint.createdSubmissionId = returnedSubmissionId;
    }
    status = responseStatus(response);
    if (status !== "optodo") {
      remote = await getLot(lotId);
      status = remoteLotStatus(remote);
    }
    if (status !== "optodo") {
      throw new AuctioneerDeliveryError(
        "Auctioneer returned an unexpected state after pushing the Unknown Lot to Asset Insight."
      );
    }
    checkpoint.pushedAt = new Date();
    checkpoint.step = "pushed";
    await persistDelivery(workItem);
  }

  if (status !== "optodo") {
    throw new AuctioneerDeliveryError(
      `Auctioneer stopped the Unknown Lot workflow in an unexpected state (${status || "unknown"}).`
    );
  }

  if (!checkpoint.conditionReportCompletedAt) {
    checkpoint.status = "processing";
    checkpoint.step = "completing_condition_report";
    await persistDelivery(workItem);
    const response = await completeCrKeepingNumberOnClash(
      checkpoint,
      lotId,
      completeCrBody({
        lot,
        destination,
        opTaskDescription,
        completedBy,
        submissionGuid: checkpoint.createdSubmissionId,
      }),
      "completing an Unknown Lot condition report"
    );
    const finalStatus = responseStatus(response);
    if (
      (destination === "LottingBoard" && finalStatus && finalStatus !== "lotting") ||
      (destination === "OpToDoBoard" && finalStatus && finalStatus !== "optodo")
    ) {
      throw new AuctioneerDeliveryError(
        "Auctioneer returned an unexpected state after completing the Unknown Lot condition report."
      );
    }
    checkpoint.conditionReportCompletedAt = new Date();
  }
  await storeLotConditionReportPdf({ workItem, checkpoint, report, manifest, lotIndex, lotId, completedBy });

  checkpoint.status = "sent";
  checkpoint.step = "sent";
  checkpoint.lastError = undefined;
  await persistDelivery(workItem);
}

async function uploadApprovedVideo(input: {
  workItem: IAuctioneerWorkItem; checkpoint: IAuctioneerDeliveryLotCheckpoint;
  report: any; manifest: any; lot: any; lotId: string; lotIndex: number;
}): Promise<void> {
  const { workItem, checkpoint, report, manifest, lot, lotId, lotIndex } = input;
  if (checkpoint.videoUploadedAt || checkpoint.videoSkipped) return;
  // The lot goes without its video rather than failing (A SEND GOES THROUGH).
  const skipVideo = async (reason: string) => {
    checkpoint.videoSkipped = { reason, at: new Date() };
    checkpoint.step = "video_skipped";
    await persistDelivery(workItem);
  };
  let url: string | null;
  try { url = frozenAuctioneerVideo(manifest, lot, lotIndex); }
  catch { return skipVideo("The saved video link could not be read."); }
  if (!url) return;
  const receiptId = manifest.videoReceiptIdsByLot?.[lotIndex];
  // A Salvage Appraisal is never queued as a lot delivery (queueAuctioneerDelivery refuses it).
  if (receiptId) {
    try { await assertAuctioneerVideoReceipt(report, workItem.selectedReportType as AuctioneerLotReportType, receiptId, url); }
    catch (error) {
      if (!(error instanceof AuctioneerDeliveryError)) throw error;
      return skipVideo("The video is no longer published on YouTube.");
    }
  }
  if (workItem.reportRecovery) await verifyAuctioneerRecoveryIdentity(workItem);
  checkpoint.step = "setting_video";
  await persistDelivery(workItem);
  // Photos are checkpointed separately; same-link retries are idempotent upstream.
  try { assertSuccessfulResponse(await setLotVideo(lotId, url), "setting the lot video"); }
  catch (error) {
    const status = error instanceof Auctioneer2ClientError ? Number(error.upstreamStatus) : NaN;
    // A refusal of the link itself. Auctioneer slow or down still waits and tries again.
    if (error instanceof Auctioneer2ClientError && !auctioneerWasUnavailable(error) &&
        (error.code === "auctioneer2_invalid_video" || (status >= 400 && status < 500))) {
      return skipVideo("Auctioneer would not take the video link.");
    }
    throw error;
  }
  checkpoint.videoUploadedAt = new Date();
  checkpoint.step = "video_uploaded";
  await persistDelivery(workItem);
}

async function loadLinkedReport(workItem: IAuctioneerWorkItem): Promise<any> {
  if (!workItem.linkedReportId) return null;
  return workItem.selectedReportType === "asset"
    ? AssetReport.findById(workItem.linkedReportId).select("+youtube_submission").lean()
    : LotListing.findById(workItem.linkedReportId).select("+youtube_submission").lean();
}

async function completedByFor(workItem: IAuctioneerWorkItem): Promise<string> {
  const user = await User.findById(workItem.claimedBy)
    .select("username email")
    .lean();
  return (
    clean((user as any)?.username) ||
    clean((user as any)?.email) ||
    `Asset Insight user ${String(workItem.claimedBy)}`
  );
}

/**
 * Close my part, or, when it cannot be done yet, leave the part open and let
 * the send count as sent (A SEND GOES THROUGH). Every lot is already sent.
 * Still thrown: a save conflict, a wait the job queue will run again by
 * itself, and any failure once Auctioneer was asked to close.
 */
async function closeContractOrLeaveOpen(
  workItem: IAuctioneerWorkItem,
  completedBy: string,
  run?: { attempt: number }
): Promise<void> {
  const progress = { asked: false };
  try {
    await closeContractAfterDelivery(workItem, completedBy, progress);
  } catch (error) {
    if (progress.asked || isDeliverySaveConflict(error)) throw error;
    const waitsAgain = Boolean(run) && (
      (auctioneerContractBusy(error) && AUCTIONEER_CONTRACT_WAIT_DELAYS_MS[run!.attempt - 1] !== undefined) ||
      (auctioneerWasUnavailable(error) && AUCTIONEER_DELIVERY_RETRY_DELAYS_MS[run!.attempt - 1] !== undefined));
    if (waitsAgain) throw error;
    workItem.delivery.closeLeftOpen = { reason: closeLeftOpenReason(error), at: new Date() };
    console.warn("[Auctioneer2Delivery] lots sent; Close my part left open", {
      workItemId: String(workItem._id),
      contractNo: clean(workItem.contract?.contractNo),
      reason: workItem.delivery.closeLeftOpen.reason,
    });
  }
}

/** Why the part stayed open, without the "every lot was sent" and "retry" wording of a failed send. */
export function closeLeftOpenReason(error: unknown): string {
  const text = safeDeliveryError(error)
    .replace(/^Every lot(?: in this delivery)? was (?:sent|delivered)(?:, but|\.)\s*/i, "")
    .split(/(?<=\.)\s+/)
    .filter((sentence) => !/^Retry\b/i.test(sentence))
    .join(" ")
    .trim();
  const reason = text ? text.charAt(0).toUpperCase() + text.slice(1) : "Auctioneer could not close it yet.";
  return reason.slice(0, 400);
}

/*
   ── CLOSING THE CONTRACT AFTER A DELIVERY ─────────────────────────────────

   Runs once every lot of the delivery is checkpointed as sent, and only when
   the user asked for it ("I've finished this contract — close my part").

   Work assigned to a user closes THAT USER'S PART, never the contract: the
   call names them (completedByUserId = the work item's assignmentUserId, their
   Asset Insight id), and Auctioneer completes the contract only once every
   assigned user has closed theirs. Closing for user-assigned work used to be
   refused outright, because an unnamed close could sign off other people's
   lots; naming the user is what makes it safe.

   Older work with no assignment has nobody to name and closes the contract
   itself, exactly as before.

   Retry safety: contractCompletedAt is the checkpoint and is written only
   after Auctioneer confirms. A crash between the two repeats the call on the
   next attempt, which Auctioneer answers with the first outcome and changes
   nothing. A failure leaves the delivery failed with every lot still marked
   sent, so the same retry goes straight back to this step.
*/
async function closeContractAfterDelivery(
  workItem: IAuctioneerWorkItem,
  completedBy: string,
  /** Set once Auctioneer is asked to close: from then on a failure keeps retrying (A SEND GOES THROUGH). */
  progress: { asked: boolean } = { asked: false }
): Promise<void> {
  const assignedUserId = workItem.assignmentUserId
    ? String(workItem.assignmentUserId)
    : "";
  if (!assignedUserId) {
    progress.asked = true;
    assertSuccessfulResponse(
      await completeContractTask(workItem.contract.id, { completedBy }),
      "completing the contract task"
    );
    workItem.delivery.contractCompletedAt = new Date();
    await persistDelivery(workItem);
    return;
  }
  // The person closing is the assigned user. A work item claimed by somebody
  // else would close that other person's part under this one's delivery.
  if (assignedUserId !== String(workItem.claimedBy)) {
    throw new AuctioneerDeliveryError(
      "Every lot was delivered, but this work is assigned to another user, so only they can close their part of the contract."
    );
  }

  await withAuctioneerContractOperation(workItem.contract.id, assignedUserId, async (lease) => {
    await assertAuctioneerContractCaptureRevision(workItem.contract.id, assignedUserId, workItem.contractAccessRevision);
    await assertNoQueuedContinuationUpload(workItem.contract.id, assignedUserId);
    const outstanding: any = await AuctioneerWorkItem.findOne({
      _id: { $ne: workItem._id }, "contract.id": workItem.contract.id,
      claimedBy: workItem.claimedBy,
      ...(workItem.contractAccessRevision !== undefined ? { contractAccessRevision: workItem.contractAccessRevision } : {}),
      "delivery.status": { $in: ["queued", "sending", "failed", "needs_reconciliation"] },
      // Two deliveries may both ask to close this user's part. A peer that
      // has sent every lot only awaits the same idempotent close; treating it
      // as unfinished media would leave both retries blocking one another.
      $or: [
        { "delivery.status": "needs_reconciliation" },
        { "delivery.completeContract": { $ne: true } },
        { "delivery.lots.0": { $exists: false } },
        { "delivery.lots": { $elemMatch: { status: { $ne: "sent" } } } },
      ],
    }).select("delivery.status delivery.manifest.previewData.lots.lot_number snapshot.lots.lotNumber").lean();
    if (outstanding) {
      // Named by its lot numbers (the report's, else Auctioneer's), so the user can tell which send it is.
      const numbers = (lots: unknown, field: string) => (Array.isArray(lots) ? lots : [])
        .map((lot: any) => clean(lot?.[field])).filter(Boolean)
        .filter((value, index, all) => all.indexOf(value) === index);
      const reportNumbers = numbers(outstanding.delivery?.manifest?.previewData?.lots, "lot_number");
      const lotNumbers = reportNumbers.length ? reportNumbers : numbers(outstanding.snapshot?.lots, "lotNumber");
      const which = lotNumbers.length
        ? ` (lot${lotNumbers.length === 1 ? "" : "s"} ${lotNumbers.slice(0, 3).join(", ")}${lotNumbers.length > 3 ? "…" : ""})`
        : "";
      // Still sending: wait for it and close afterwards (A SEND WAITS FOR THE
      // OTHER SEND ON ITS CONTRACT, auctioneer2DeliveryError.ts).
      if (["queued", "sending"].includes(clean(outstanding.delivery?.status))) {
        throw new AuctioneerDeliveryError(
          `Every lot in this delivery was sent. Your other delivery for this contract${which} is still sending, so this one waits and closes your part once it finishes.`,
          { waitForContract: true }
        );
      }
      throw new AuctioneerDeliveryError(
        `Every lot in this delivery was sent, but your other delivery for this contract${which} failed or needs attention. Retry that delivery first, then retry this one to close your part.`
      );
    }
    await lease.assertOwned();
    progress.asked = true;
    await beginAuctioneerContractClose(workItem.contract.id, assignedUserId);
    let outcome: Awaited<ReturnType<typeof closeContractPartForUser>>;
    try {
      outcome = await closeContractPartForUser(workItem.contract.id, {
        completedBy,
        completedByUserId: assignedUserId,
      });
    } catch (error) {
      const reason =
        error instanceof Auctioneer2ClientError
          ? clean(error.message)
          : "Auctioneer could not be asked to close it.";
      throw new AuctioneerDeliveryError(
        `Every lot was delivered, but Auctioneer did not confirm closing your part of the contract. ${reason} Retry the same delivery to close it; lots already sent are not sent again.`,
        { auctioneerUnavailable: auctioneerWasUnavailable(error) }
      );
    }

    const closedAt = new Date();
    await lease.assertOwned();
    await confirmAuctioneerContractClose(workItem.contract.id, assignedUserId, outcome, closedAt);
    workItem.delivery.contractCompletedAt = closedAt;
    workItem.delivery.contractClose = {
      userId: assignedUserId,
      closedAt,
      taskCompleted: outcome.taskCompleted,
      ...(outcome.userStatus ? { userStatus: outcome.userStatus } : {}),
      via: "delivery",
    };
    await persistDelivery(workItem);
  });
}

/*
   ── RETURNING A PROPOSAL (owner 2026-10-28; older flow 2026-10-29) ───────

   A Proposal without a list (one user, an empty Proposal) used to send its
   lots one by one through /lots/submit. Since Auctioneer holds those for the
   Proposal's review (BUG-501) it answers with no lot, which this treated as
   an uncertain write: the first lot arrived and the rest never left (owner,
   2026-10-29: "3 - 6 lots done ... only one lot arrive back to the
   proposal"). Its lots now go back the way a list Proposal's do, as items
   that were not on a list, with moreLotsExpected so the Proposal stays in
   the queue; Close my part closes it as for any contract. A lot already held
   under /lots/submit is replaced, not duplicated: proposalExtraItemRef is the
   reference that call received.

   Every lot of the approved report goes back in ONE review-items call:
     - a lot carrying a listed item's source key returns against that item
       (scheduleALineId) — the owner's green;
     - any other lot is an item that was not on the list and returns without
       one — blue.
   Red items (not found) were returned when the user marked them, outside any
   report. One call, not one per lot, because Auctioneer closes the Proposal
   the moment its last listed item is back: a report's own extras must land
   with its listed items, not after them.

   Retry safety: Auctioneer replaces an item returned again under the same
   proposalItemRef, so repeating the call after a lost response is harmless
   while the Proposal is open. If that lost call was the one that completed
   the list, the repeat is refused as CONTRACT_ALREADY_COMPLETED; the
   delivery then counts as sent only when Auctioneer's list shows this
   report's listed items back. Photos are sent as the report's stored image
   addresses, as Auctioneer shows them on the returned item.
*/
async function returnProposalLots(input: {
  workItem: IAuctioneerWorkItem;
  report: any;
  manifest: any;
  lots: any[];
  completedBy: string;
}): Promise<void> {
  const { workItem, report, manifest, lots, completedBy } = input;
  const listMode = isProposalListWorkItem(workItem);
  const checkpoints = workItem.delivery.lots;
  if (checkpoints.length > 0 && checkpoints.every((checkpoint) => checkpoint.status === "sent")) return;
  const userId = clean(workItem.assignmentUserId);
  if (!userId || userId !== clean(workItem.claimedBy)) {
    throw new AuctioneerDeliveryError(
      "Only the user these Proposal items were pushed to can return them."
    );
  }
  const contractId = clean(workItem.contract.id);
  const listed = new Map((workItem.proposalList?.items || []).map((item) => [item.lineId, item]));
  // Without a list every lot is an item added in Asset Insight.
  const lineIds = listMode ? proposalLotLineIds(lots) : lots.map(() => undefined);
  const seen = new Set<string>();
  const items: Auctioneer2ProposalReviewItem[] = lots.map((lot, index) => {
    const lineId = lineIds[index];
    const entry = lineId ? listed.get(lineId) : undefined;
    if (lineId && (!entry || seen.has(lineId))) {
      throw new AuctioneerDeliveryError(
        `Lot ${index + 1} names a listed Proposal item that is no longer pushed to you, or that another lot already returns. Correct the report's lots, then send again.`
      );
    }
    if (lineId) seen.add(lineId);
    const patch = buildAuctioneerKnownLotPatch(lot, undefined, { useSourceFallbacks: false });
    const optional = (key: keyof Auctioneer2ProposalReviewItem, value: unknown) =>
      clean(value) ? { [key]: clean(value) } : {};
    return {
      proposalItemRef: lineId
        ? proposalListedItemRef(contractId, lineId)
        : proposalExtraItemRef(workItem.clientSubmissionId, index),
      ...(lineId ? { scheduleALineId: lineId } : {}),
      description: proposalReturnDescription(patch.description, entry?.title, `Item ${index + 1}`),
      ...optional("year", patch.year),
      ...optional("make", patch.make),
      ...optional("model", patch.model),
      ...optional("serialNumber", patch.serialNumber),
      ...optional("hours", patch.hours),
      ...optional("category", patch.categories),
      ...optional("conditionReport", patch.conditionReport),
      photos: approvedPhotoUrls(report, manifest, lot, index),
    } as Auctioneer2ProposalReviewItem;
  });
  if (!items.length) {
    throw new AuctioneerDeliveryError("The approved report does not contain any items to return.");
  }

  const attemptedBefore = checkpoints.some((checkpoint) => checkpoint.step === "returning");
  for (const checkpoint of checkpoints) {
    checkpoint.status = "processing";
    checkpoint.step = "returning";
    checkpoint.lastError = undefined;
  }
  await persistDelivery(workItem);

  // Auctioneer takes at most 500 items per call. Items that were not listed go
  // first, so the call that completes the list is never followed by another.
  const ordered = [
    ...items.filter((item) => !item.scheduleALineId),
    ...items.filter((item) => item.scheduleALineId),
  ];
  let itemCount = 0;
  let remainsInAssetInsight = true;
  try {
    for (let start = 0; start < ordered.length; start += 500) {
      const outcome = await returnProposalReviewItems(contractId, {
        completedBy,
        completedByUserId: userId,
        items: ordered.slice(start, start + 500),
        // The older flow stays open for more lots; Close my part closes it.
        ...(listMode ? {} : { moreLotsExpected: true }),
      });
      itemCount += outcome.reviewItemCount;
      remainsInAssetInsight = outcome.remainsInAssetInsight;
    }
  } catch (error) {
    const listedLineIds = [...seen];
    const landedEarlier =
      attemptedBefore &&
      error instanceof Auctioneer2ClientError &&
      error.code === "CONTRACT_ALREADY_COMPLETED" &&
      listedLineIds.length > 0 &&
      (await getContractScheduleAItems(contractId, { userId })
        .then(({ items: current }) => listedLineIds.every((lineId) =>
          current.some((item) => item.lineId === lineId && item.returned === true)))
        .catch(() => false));
    if (!landedEarlier) {
      for (const checkpoint of checkpoints) checkpoint.status = "pending";
      if (error instanceof Auctioneer2ClientError && error.code === "CONTRACT_ALREADY_COMPLETED") {
        throw new AuctioneerDeliveryError(
          "Auctioneer has already closed this Proposal, so these items were not returned. Ask the office to check the Proposal before sending again."
        );
      }
      throw error;
    }
    itemCount = items.length;
    remainsInAssetInsight = false;
  }
  for (const checkpoint of checkpoints) {
    checkpoint.status = "sent";
    checkpoint.step = "returned";
    checkpoint.lastError = undefined;
  }
  workItem.delivery.proposalReturn = { returnedAt: new Date(), itemCount, remainsInAssetInsight };
  await persistDelivery(workItem);
}

/**
 * Executes a persisted delivery manifest. Every successful upstream step is
 * checkpointed before the next call, so an explicit retry resumes only the
 * incomplete work. Unknown Lot creation is deliberately never retried when
 * the transport outcome is ambiguous.
 */
export async function runAuctioneerDeliveryJob(
  workItemId: string,
  /** Which run of this job this is (1 for the first), when the job queue runs it. */
  run?: { attempt: number }
): Promise<void> {
  const workItem = await AuctioneerWorkItem.findById(workItemId);
  if (!workItem) {
    throw new AuctioneerDeliveryError("Auctioneer delivery work item not found.");
  }
  if (workItem.delivery.status === "sent") return;
  if (workItem.delivery.status === "needs_reconciliation") {
    throw new AuctioneerDeliveryError(
      "Auctioneer delivery requires reconciliation before it can continue."
    );
  }
  if (!["queued", "sending"].includes(workItem.delivery.status)) {
    throw new AuctioneerDeliveryError(
      "Auctioneer delivery is not queued for processing."
    );
  }

  let activeCheckpoint: IAuctioneerDeliveryLotCheckpoint | undefined;
  try {
    if (workItem.assignmentUserId) await assertAuctioneerContractCaptureRevision(
      workItem.contract.id, String(workItem.assignmentUserId), workItem.contractAccessRevision);
    workItem.delivery.status = "sending";
    workItem.delivery.startedAt = workItem.delivery.startedAt || new Date();
    workItem.delivery.failedAt = undefined;
    workItem.delivery.lastError = undefined;
    workItem.delivery.retryAt = undefined;
    await persistDelivery(workItem);

    const report = await loadLinkedReport(workItem);
    if (!report) {
      throw new AuctioneerDeliveryError(
        "The linked Asset Insight report could not be found."
      );
    }
    if (
      workItem.selectedReportType === "asset" &&
      (clean(report.status).toLowerCase() !== "approved" ||
        clean(report.release_status).toLowerCase() !== "released")
    ) {
      throw new AuctioneerDeliveryError(
        "The linked Asset Listing is no longer approved and released."
      );
    }
    assertReportFilesReadyForWorkflow(
      workItem.selectedReportType === "asset" ? "asset" : "lotListing",
      report
    );

    const manifest = (workItem.delivery.manifest || {}) as any;
    const destination =
      manifest.destination || workItem.delivery.destination;
    if (destination !== "LottingBoard" && destination !== "OpToDoBoard") {
      throw new AuctioneerDeliveryError(
        "The Auctioneer delivery destination is missing or invalid."
      );
    }
    const opTaskDescription = clean(
      manifest.opTaskDescription || workItem.delivery.opTaskDescription
    );
    if (destination === "OpToDoBoard" && !opTaskDescription) {
      throw new AuctioneerDeliveryError(
        "An OpToDoBoard delivery requires a note."
      );
    }
    const lots = approvedLots(report, manifest);
    assertRecoveredDeliveryScope(workItem, report, manifest);
    // Synchronize and persist the complete checkpoint set before the first outbound
    // action so every later attempt has the same lot ordering and source mapping.
    workItem.delivery.lots = synchronizeCheckpoints(workItem, lots);
    if (manifest.photoOrderVersion !== 2) {
      for (let index = 0; index < lots.length; index += 1) {
        const checkpoint = workItem.delivery.lots[index];
        if (checkpoint.status === "sent") continue;
        const photoUploadStarted = checkpoint.photosUploadedAt || uploadedRangeFromStep(checkpoint.step) > 0 || inFlightPhotoRange(checkpoint.step);
        if (photoUploadStarted && JSON.stringify(legacyApprovedPhotoUrls(report, manifest, lots[index])) !== JSON.stringify(approvedPhotoUrls(report, manifest, lots[index], index))) {
          throw new AuctioneerDeliveryError(`Photo delivery for lot ${index + 1} already started with a different saved photo order. Contact support to review the existing auction photos before retrying; no photos have been resent.`);
        }
      }
    }
    // Validate sources before upstream writes; never silently drop frozen photos.
    for (let index = 0; index < lots.length; index += 1) {
      const checkpoint = workItem.delivery.lots[index];
      if (checkpoint.status === "sent" || checkpoint.photosUploadedAt) continue;
      activeCheckpoint = checkpoint;
      const urls = approvedPhotoUrls(report, manifest, lots[index], index);
      for (let photoIndex = 0; photoIndex < urls.length; photoIndex += 1) {
        try { trustedPhotoSource(urls[photoIndex]); }
        catch (error) {
          if (error instanceof AuctioneerDeliveryError) throw new AuctioneerDeliveryError(`Lot ${index + 1}, photo ${photoIndex + 1}: ${error.message}`);
          throw error;
        }
      }
    }
    await persistDelivery(workItem);
    const completedBy = await completedByFor(workItem);
    // The user pressed Retry, or this job is trying again by itself.
    const retrying = Number(workItem.delivery.attempts) > 1 || Number(run?.attempt) > 1;

    // A Proposal returns its items for review and creates no lot (owner
    // 2026-10-28, list; 2026-10-29, the older flow). A list Proposal never
    // closes the contract; the older flow closes it with Close my part below.
    let returnedForReview = false;
    if (isProposalWorkItem(workItem)) {
      activeCheckpoint = undefined;
      await returnProposalLots({ workItem, report, manifest, lots, completedBy });
      returnedForReview = true;
    }

    for (let index = 0; index < lots.length && !returnedForReview; index += 1) {
      const checkpoint = workItem.delivery.lots[index];
      activeCheckpoint = checkpoint;
      if (checkpoint.status === "sent") continue;
      checkpoint.status = "processing";
      checkpoint.lastError = undefined;
      checkpoint.removedInAuctioneer = undefined;
      await persistDelivery(workItem);

      const source = resolveSourceLot(workItem, lots[index], index);
      /*
         A lot split out of a Schedule A line takes the CREATE path even though
         its work item is of kind scheduleA. The Schedule A path patches the lot
         that already exists for that line and completes its condition report —
         correct for the line itself, and wrong for its splits, which would all
         patch the same lot with the last one winning and nothing reporting it.
      */
      const splitParentKey = clean((lots[index] as any)?.auctioneer_source_parent_key);
      try {
        if (workItem.kind === "scheduleA" && !splitParentKey) {
          if (!source) {
            throw new AuctioneerDeliveryError(
              "A locked Schedule A source lot could not be resolved."
            );
          }
          await deliverScheduleALot({
            workItem,
            checkpoint,
            report,
            manifest,
            lot: lots[index],
            source,
            lotIndex: index,
            destination,
            opTaskDescription: opTaskDescription || undefined,
            completedBy,
            retrying,
          });
        } else {
          await deliverUnknownLot({
            workItem,
            checkpoint,
            report,
            manifest,
            lot: lots[index],
            source,
            lotIndex: index,
            destination,
            opTaskDescription: opTaskDescription || undefined,
            completedBy,
            retrying,
          });
        }
      } catch (error) {
        if (error instanceof ProposalHeldForReview) {
          // Auctioneer held the lot for a Proposal's review: send them all
          // there together, with their photos.
          activeCheckpoint = undefined;
          await returnProposalLots({ workItem, report, manifest, lots, completedBy });
          returnedForReview = true;
          continue;
        }
        // A LOT DELETED IN AUCTIONEER (auctioneerRemovedLotService.ts): it, or
        // for an extra lot not made yet the one it is split from. The other
        // lots of the report still go.
        const lotId = clean(checkpoint.createdLotId) || (workItem.kind === "scheduleA" ? clean(source?.lotId) : "");
        if (!(await refusedBecauseLotRemoved(error, lotId))) throw error;
        checkpoint.removedInAuctioneer = new Date();
        checkpoint.status = "failed";
        checkpoint.lastError = safeDeliveryError(error);
        await persistDelivery(workItem);
      }
    }

    if (workItem.delivery.lots.some((lot) => lot.removedInAuctioneer && lot.status !== "sent")) {
      activeCheckpoint = undefined;
      throw new AuctioneerDeliveryError(removedLotsMessage(lots.map((lot, index) => ({
        lotNumber: lot?.lot_number,
        removed: Boolean(workItem.delivery.lots[index].removedInAuctioneer),
      }))));
    }

    const completeContract =
      manifest.completeContract === true ||
      workItem.delivery.completeContract === true;
    if (completeContract && !workItem.delivery.contractCompletedAt && !isProposalListWorkItem(workItem)) {
      // Every lot is checkpointed as sent by now and nothing below resends one,
      // so a failure from here is the contract close, not the last lot.
      activeCheckpoint = undefined;
      await closeContractOrLeaveOpen(workItem, completedBy, run);
    }

    // Clear the active uniqueness key only after all lot and optional contract actions
    // are durably checkpointed. Until then, the source contract cannot be reclaimed.
    workItem.delivery.status = "sent";
    workItem.delivery.completedAt = new Date();
    workItem.delivery.failedAt = undefined;
    workItem.delivery.lastError = undefined;
    workItem.delivery.reconciliation = { required: false };
    workItem.status = "sent";
    workItem.activeContractKey = undefined;
    await persistDelivery(workItem);
    // The Originator's merged report of a shared Proposal (owner 2026-12-11):
    // everyone whose report went into it is finished with it now.
    // Fenced: the delivery is sent and saved, so nothing here may mark it failed.
    if (workItem.proposalMerge?.sourceWorkItemIds?.length) {
      try {
        const { finishSharedProposalParts } = await import("./auctioneerSharedProposalService.js");
        await finishSharedProposalParts(workItem);
      } catch (error) {
        console.error("[Auctioneer2Delivery] shared Proposal parts not finished", {
          workItemId: String(workItem._id),
          message: safeDeliveryError(error),
        });
      }
    }
  } catch (error) {
    console.error("[Auctioneer2Delivery] delivery failed", {
      workItemId: String(workItem._id),
      reportId: String(workItem.linkedReportId || ""),
      contractId: clean(workItem.contract?.id),
      contractNo: clean(workItem.contract?.contractNo),
      checkpoint: activeCheckpoint ? { sourceKey: activeCheckpoint.sourceKey, step: activeCheckpoint.step, status: activeCheckpoint.status } : null,
      message: safeDeliveryError(error),
      ...deliveryErrorDiagnostic(error),
    });
    let message = safeDeliveryError(error);
    const needsReconciliation =
      clean((workItem.delivery as any).status) === "needs_reconciliation";
    const canWait = Boolean(run) && !needsReconciliation && !isDeliverySaveConflict(error);
    // Another send or close of this contract is still running: wait for it and
    // close afterwards (A SEND WAITS FOR THE OTHER SEND ON ITS CONTRACT,
    // auctioneer2DeliveryError.ts).
    const contractBusy = auctioneerContractBusy(error);
    // Auctioneer 2.0 slow, busy or unreachable: wait and resume from the saved
    // checkpoints (A SEND TRIES AGAIN BY ITSELF, auctioneer2DeliveryError.ts).
    const retryDelay = !canWait
      ? undefined
      : contractBusy
        ? AUCTIONEER_CONTRACT_WAIT_DELAYS_MS[run!.attempt - 1]
        : auctioneerWasUnavailable(error)
          ? AUCTIONEER_DELIVERY_RETRY_DELAYS_MS[run!.attempt - 1]
          : undefined;
    if (contractBusy) {
      message = retryDelay === undefined
        ? "Every lot in this delivery was sent, but your other delivery for this contract has still not finished. Retry this delivery once it has, to close your part."
        : error instanceof AuctioneerDeliveryError
          ? message
          : "Every lot in this delivery was sent. Another delivery or close for this contract is in progress, so this one waits and closes your part once it finishes.";
    }
    if (retryDelay !== undefined) {
      const retryAt = new Date(Date.now() + retryDelay);
      if (activeCheckpoint && activeCheckpoint.status !== "sent") {
        activeCheckpoint.status = "pending";
        activeCheckpoint.lastError = message;
      }
      workItem.delivery.status = "queued";
      workItem.delivery.retryAt = retryAt;
      workItem.delivery.lastError = message;
      const waiting = await persistDelivery(workItem).then(
        () => true,
        (saveError: unknown) => {
          if (isDeliverySaveConflict(saveError)) throw new Error(safeDeliveryError(saveError));
          return false;
        }
      );
      if (waiting) {
        console.warn(contractBusy ? "[Auctioneer2Delivery] contract busy; the send waits" : "[Auctioneer2Delivery] Auctioneer unavailable; the send tries again", {
          workItemId: String(workItem._id),
          contractNo: clean(workItem.contract?.contractNo),
          attempt: run!.attempt,
          retryAt: retryAt.toISOString(),
        });
        throw new AuctioneerDeliveryRetryLater(message, retryAt);
      }
      workItem.delivery.retryAt = undefined;
    }
    // A failed CAS means this document is stale. Saving a failure from it with
    // a fresh audit revision could erase another worker's confirmed checkpoints.
    // Stop immediately; never refresh-and-overwrite or blindly replay a write.
    if (!needsReconciliation && !isDeliverySaveConflict(error)) {
      if (activeCheckpoint && activeCheckpoint.status !== "sent") {
        activeCheckpoint.status = "failed";
        activeCheckpoint.lastError = message;
      }
      workItem.delivery.status = "failed";
      workItem.delivery.failedAt = new Date();
      workItem.delivery.lastError = message;
      workItem.delivery.retryAt = undefined;
      // Preserve the original provider failure. A secondary MongoDB outage is important
      // operationally but must not replace the actionable delivery error returned to the job.
      await persistDelivery(workItem).catch(() => undefined);
    }
    throw new Error(message);
  }
}
