/*
   CHANGE REPORT TYPE (owner, 2026-12-09; utils/reportTypeChange.ts).

   A user who claimed an Auctioneer 2.0 job and made its report as the wrong
   type (Asset report instead of Lot Listing, or the reverse) moves it to the
   other type here, without capturing the lots again:

     1. A new report of the other type is made from the linked one: its lots,
        lot numbers, titles, descriptions, condition report, photos, videos,
        values and serial numbers. Photos are shared, not copied (a photo is
        deleted only once no report uses it: utils/reportImageDeletion.ts).
        It opens at Preview, so the user checks it and submits it as usual;
        its files (Excel, condition report PDF…) are made then, because every
        file carries its report's type and id.
     2. The job moves to the new report in one write: its type, report and
        model together (the phone refuses a delivery whose type and model
        disagree). Its contract, lot numbers and place in Auctioneer stay.
     3. The old report is set aside: archived, out of the user's lists and of
        the contract's duplicate lot number check, out of the approval and
        release queues, and its submission identity freed so the job can be
        changed back. An admin can still find it.

   Allowed only while nothing can have reached Auctioneer: Send is the one
   thing that sends (approval and release never do), so the job must never
   have been sent, queued, failed or reconciled, and no lot may have started.
   Appraisals, continued jobs and reports still being made are refused.

   A retry after the job moved but before the old report was set aside (a
   crash between steps 2 and 3) finishes step 3 and answers as a success.
*/
import { Types } from "mongoose";
import AssetReport from "../models/asset.model.js";
import LotListing from "../models/lotListing.model.js";
import AuctioneerWorkItem from "../models/auctioneerWorkItem.model.js";
import ReportJob from "../models/reportJob.model.js";
import ReportUploadSession from "../models/reportUploadSession.model.js";
import { Auctioneer2ServiceError, clearAuctioneer2IncomingCacheForUser } from "./auctioneer2IntegrationService.js";
import { withAuctioneerContractOperation } from "./auctioneerContractCloseService.js";
import { savedContractCurrency } from "../utils/auctioneerSaleCurrency.js";
import { normalizeLotListingValuationMethods } from "../utils/lotListingValuationMethods.js";
import { resolvePhotoWatermark } from "../utils/photoWatermarkPolicy.js";
import {
  REPLACED_BY_TYPE_CHANGE_PATH,
  reportModelForType,
  reportTypeLabel,
  type ChangeableReportType,
} from "../utils/reportTypeChange.js";

export type ReportTypeChangeResult = {
  workItemId: string;
  reportType: ChangeableReportType;
  reportId: string;
  previousReportType: ChangeableReportType;
  previousReportId: string;
  /** True when a retry found the change already made. */
  alreadyChanged: boolean;
};

function fail(message: string, statusCode: number, code: string): never {
  throw new Auctioneer2ServiceError(message, statusCode, code);
}

function modelFor(type: ChangeableReportType): any {
  return type === "asset" ? AssetReport : LotListing;
}

/** Report states the change accepts: a finished preview, or later, never mid-generation. */
const CHANGEABLE_STATUSES: Record<ChangeableReportType, readonly string[]> = {
  asset: ["preview", "pending_approval", "approved", "declined"],
  lotListing: ["preview", "approved", "completed", "declined"],
};

/** Lot fields both report types store with the same meaning and shape. */
const SHARED_LOT_FIELDS = [
  "lot_id", "auctioneer_source_key", "auctioneer_source_parent_key", "schedule_a_parent_lot_id",
  "lot_number", "title", "description", "details", "damage_analysis",
  "condition_report_specs", "condition_report_specs_reviewed", "condition_report_specs_manual_overrides",
  "condition_report_specs_deleted", "condition_report_specs_custom_order", "condition_report_selections",
  "analysis_metadata", "lotted_by", "estimated_value", "quantity", "must_take", "categories",
  "serial_number", "show_on_website", "close_date", "bid_increment", "location", "opening_bid",
  "latitude", "longitude", "item_condition", "image_indexes", "image_urls", "extra_image_indexes",
  "extra_image_urls", "video_urls", "sub_mode", "tags",
] as const;

function plain<T>(value: T): T {
  return value === undefined ? value : JSON.parse(JSON.stringify(value));
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    const found = text(value);
    if (found) return found;
  }
  return "";
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];
}

function validDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function coordinate(value: unknown, limit: number): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= limit ? value : undefined;
}

function hasLotNumber(lot: any): boolean {
  const value = lot?.lot_number;
  return (typeof value === "number" && Number.isFinite(value)) || (typeof value === "string" && value.trim() !== "");
}

function shared(lot: any): Record<string, any> {
  const out: Record<string, any> = {};
  for (const field of SHARED_LOT_FIELDS) {
    if (lot?.[field] !== undefined && lot?.[field] !== null) out[field] = plain(lot[field]);
  }
  if (!Array.isArray(out.image_indexes)) out.image_indexes = [];
  return out;
}

/** An Asset lot as a Lot Listing lot: what only Asset keeps folds into the Lot Listing fields. */
export function assetLotToLotListingLot(lot: any): Record<string, any> {
  const out = shared(lot);
  const serial = firstText(lot?.serial_number, lot?.serial_no_or_label);
  if (serial) out.serial_number = serial;
  if (out.details === undefined && text(lot?.condition)) out.details = lot.condition;
  if (!text(out.item_condition) && text(lot?.condition)) out.item_condition = lot.condition;
  const cover = Array.isArray(lot?.image_urls) && text(lot?.image_url) ? lot.image_urls.indexOf(lot.image_url) : -1;
  if (cover >= 0) out.cover_index = cover;
  return out;
}

/** A Lot Listing lot as an Asset lot: Asset requires a title. */
export function lotListingLotToAssetLot(lot: any, index: number): Record<string, any> {
  const out = shared(lot);
  out.title = firstText(lot?.title, String(lot?.description || "").split("\n")[0])
    || `Lot ${hasLotNumber(lot) ? String(lot.lot_number).trim() : index + 1}`;
  const cover = lot?.cover_index;
  if (Number.isInteger(cover) && Array.isArray(lot?.image_urls) && typeof lot.image_urls[cover] === "string") {
    out.image_url = lot.image_urls[cover];
  }
  return out;
}

function totalValue(lots: any[]): number {
  return lots.reduce((sum, lot) => {
    const numeric = parseFloat(String(lot?.estimated_value ?? "").replace(/[^0-9.-]+/g, ""));
    return sum + (Number.isFinite(numeric) ? numeric : 0);
  }, 0);
}

function valuationMethods(...values: unknown[]): string[] {
  for (const value of values) {
    if (value === undefined || value === null) continue;
    const methods = normalizeLotListingValuationMethods(value);
    if (methods.length) return methods;
  }
  return ["FML"];
}

/** The lots a report shows: its preview's, else the saved ones. */
function reportLots(report: any): any[] {
  const previewLots = report?.preview_data?.lots;
  if (Array.isArray(previewLots) && previewLots.length) return previewLots;
  return Array.isArray(report?.lots) ? report.lots : [];
}

/** Why the job may already have reached Auctioneer, or null when nothing was ever sent. */
export function auctioneerSendStartedReason(work: any): string | null {
  const delivery = work?.delivery || {};
  if (work?.status === "sent" || work?.status === "abandoned") return "it was already sent or released";
  if (!["not_ready", "ready", undefined, null].includes(delivery.status)) return "Send to Auctioneer was already pressed";
  if (Number(delivery.attempts || 0) > 0 || delivery.manifest || delivery.payloadHash ||
    delivery.queuedAt || delivery.startedAt || delivery.completedAt || delivery.failedAt) {
    return "Send to Auctioneer was already pressed";
  }
  if (delivery.contractCompletedAt || delivery.contractClose?.closedAt || delivery.proposalReturn?.returnedAt) {
    return "its part of the contract was already closed in Auctioneer";
  }
  if (delivery.reconciliation?.required === true || delivery.reconciliation?.requestedAt) {
    return "it is waiting to be checked against Auctioneer";
  }
  for (const lot of Array.isArray(delivery.lots) ? delivery.lots : []) {
    const started = (lot?.status && lot.status !== "pending") || (lot?.step && lot.step !== "pending") ||
      lot?.createdLotId || lot?.createdSubmissionId || lot?.patchedAt || lot?.photosUploadedAt ||
      lot?.videoUploadedAt || lot?.videoSentLateAt || lot?.conditionReportCompletedAt ||
      lot?.conditionReportPdfStoredAt || lot?.arrivedAt || lot?.pushedAt;
    if (started) return "some of its lots already started going to Auctioneer";
  }
  if (work?.salvageReturn?.state || work?.salvageReturn?.sentAt) return "its report was already returned to Auctioneer";
  return null;
}

function changeMarker(input: { userId: string; at: Date }) {
  return { changed_at: input.at, changed_by: new Types.ObjectId(input.userId) };
}

function lotListingFrom(source: any, work: any, userId: string, at: Date) {
  const preview = source.preview_data || {};
  const contract = work.contract || {};
  const lots = reportLots(source).map(assetLotToLotListingLot);
  const salesDate = validDate(contract.eventDate) || validDate(preview.effective_date) || validDate(source.effective_date) || at;
  const location = firstText(preview.location, source.location, contract.location) || "Location not set";
  const latitude = coordinate(preview.latitude ?? source.latitude, 90);
  const longitude = coordinate(preview.longitude ?? source.longitude, 180);
  const currency = firstText(source.currency, preview.currency, savedContractCurrency(work)) || "CAD";
  const methods = valuationMethods(preview.valuation_methods, source.valuation_methods);
  const includeDamage = (preview.include_damage_analysis ?? source.include_damage_analysis) !== false;
  const bankPhotos = (preview.bank_photos_enabled ?? source.bank_photos_enabled) === true;
  const watermark = resolvePhotoWatermark(preview.watermark_images, source.watermark_images);
  const videoUrls = strings(source.videoUrls).length ? strings(source.videoUrls) : strings(preview.videoUrls);
  const total = totalValue(lots);
  const contractNo = firstText(contract.contractNo, source.contract_no, preview.contract_no);
  return {
    user: new Types.ObjectId(userId),
    client_submission_id: work.clientSubmissionId,
    ...(text(source.capture_id) ? { capture_id: source.capture_id } : {}),
    contract_no: contractNo,
    sales_date: salesDate,
    location,
    ...(latitude !== undefined ? { latitude } : {}),
    ...(longitude !== undefined ? { longitude } : {}),
    imageUrls: strings(source.imageUrls),
    videoUrls,
    lots: plain(lots),
    mixed_lots: [],
    status: "preview",
    job_status: "done",
    processing_completed_at: at,
    language: firstText(source.language, preview.language) || "en",
    currency,
    include_damage_analysis: includeDamage,
    bank_photos_enabled: bankPhotos,
    watermark_images: watermark,
    valuation_methods: methods,
    total_value: total,
    preview_data: {
      contract_no: contractNo,
      sales_date: salesDate.toISOString(),
      location,
      ...(latitude !== undefined ? { latitude } : {}),
      ...(longitude !== undefined ? { longitude } : {}),
      inspector_name: firstText(preview.appraiser, source.appraiser),
      currency,
      total_value: total,
      include_damage_analysis: includeDamage,
      bank_photos_enabled: bankPhotos,
      watermark_images: watermark,
      valuation_methods: methods,
      ...(preview.cr_disclaimers !== undefined ? { cr_disclaimers: plain(preview.cr_disclaimers) } : {}),
      ...(preview.cr_disclaimers_by_lot !== undefined ? { cr_disclaimers_by_lot: plain(preview.cr_disclaimers_by_lot) } : {}),
      deleted_image_indexes: Array.isArray(preview.deleted_image_indexes) ? plain(preview.deleted_image_indexes) : [],
      deleted_image_urls: strings(preview.deleted_image_urls),
      lots,
      videoUrls,
    },
    auctioneerWorkItem: work._id,
    report_type_change: {
      replaces_type: "asset",
      replaces_report_id: String(source._id),
      source_updated_at: source.updatedAt ?? null,
      source_delivery_status: work.delivery?.status ?? "not_ready",
      ...changeMarker({ userId, at }),
    },
  };
}

function assetReportFrom(source: any, work: any, userId: string, at: Date) {
  const preview = source.preview_data || {};
  const contract = work.contract || {};
  const lots = reportLots(source).map(lotListingLotToAssetLot);
  const location = firstText(preview.location, source.location, contract.location);
  const latitude = coordinate(preview.latitude ?? source.latitude, 90);
  const longitude = coordinate(preview.longitude ?? source.longitude, 180);
  const currency = firstText(source.currency, preview.currency, savedContractCurrency(work)) || "CAD";
  const language = ["en", "fr", "es"].includes(text(source.language)) ? text(source.language) : "en";
  const methods = valuationMethods(preview.valuation_methods, source.valuation_methods);
  const includeDamage = (preview.include_damage_analysis ?? source.include_damage_analysis) !== false;
  const bankPhotos = (preview.bank_photos_enabled ?? source.bank_photos_enabled) === true;
  const watermark = resolvePhotoWatermark(preview.watermark_images, source.watermark_images);
  const videoUrls = strings(source.videoUrls).length ? strings(source.videoUrls) : strings(preview.videoUrls);
  const total = totalValue(lots);
  const contractNo = firstText(contract.contractNo, source.contract_no, preview.contract_no);
  const customer = text(contract.customerName);
  const effectiveDate = text(contract.eventDate) || undefined;
  const appraisal = {
    client_name: customer,
    owner_name: customer,
    prepared_for: customer,
    effective_date: effectiveDate,
    industry: "",
  };
  return {
    user: new Types.ObjectId(userId),
    client_submission_id: work.clientSubmissionId,
    ...(text(source.capture_id) ? { capture_id: source.capture_id } : {}),
    grouping_mode: "mixed",
    imageUrls: strings(source.imageUrls),
    videoUrls,
    lots: plain(lots),
    status: "preview",
    job_status: "done",
    processing_completed_at: at,
    ...appraisal,
    contract_no: contractNo,
    language,
    currency,
    include_damage_analysis: includeDamage,
    bank_photos_enabled: bankPhotos,
    watermark_images: watermark,
    valuation_methods: methods,
    preview_data: {
      lots,
      videoUrls,
      ...appraisal,
      contract_no: contractNo,
      location,
      ...(latitude !== undefined ? { latitude } : {}),
      ...(longitude !== undefined ? { longitude } : {}),
      currency,
      language,
      valuation_methods: methods,
      include_damage_analysis: includeDamage,
      bank_photos_enabled: bankPhotos,
      watermark_images: watermark,
      total_appraised_value: total,
      total_value: total,
      ...(preview.cr_disclaimers !== undefined ? { cr_disclaimers: plain(preview.cr_disclaimers) } : {}),
      ...(preview.cr_disclaimers_by_lot !== undefined ? { cr_disclaimers_by_lot: plain(preview.cr_disclaimers_by_lot) } : {}),
      deleted_image_indexes: Array.isArray(preview.deleted_image_indexes) ? plain(preview.deleted_image_indexes) : [],
      deleted_image_urls: strings(preview.deleted_image_urls),
    },
    auctioneerWorkItem: work._id,
    report_type_change: {
      replaces_type: "lotListing",
      replaces_report_id: String(source._id),
      source_updated_at: source.updatedAt ?? null,
      source_delivery_status: work.delivery?.status ?? "not_ready",
      ...changeMarker({ userId, at }),
    },
  };
}

/** Refuses a report the change cannot copy faithfully. */
function assertCopyable(source: any, from: ChangeableReportType, target: ChangeableReportType) {
  if (source.adminArchivedAt) {
    fail("This report was archived. Ask an admin to restore it first.", 409, "report_type_change_archived");
  }
  if (["queued", "processing", "uploading"].includes(String(source.job_status || "")) ||
    source.files_generating === true || source.files_regenerating === true || source.excel_regenerating === true) {
    fail("This report is still being made. Wait until it finishes, then change it.", 409, "report_type_change_report_busy");
  }
  if (!CHANGEABLE_STATUSES[from].includes(String(source.status || ""))) {
    fail("Only a report that has reached Preview can be changed. Wait until it finishes, or retry it first.", 409, "report_type_change_report_not_ready");
  }
  if (from === "asset" && (source.is_merged_report === true || source.merge_lot_storage_version === 1 ||
    (Array.isArray(source.merged_from_report_ids) && source.merged_from_report_ids.length))) {
    fail("A merged Asset report can't be changed to a Lot Listing.", 409, "report_type_change_merged");
  }
  const lots = reportLots(source);
  if (!lots.length) fail("This report has no lots to copy.", 409, "report_type_change_no_lots");
  if (target === "lotListing") {
    if (source.grouping_mode === "catalogue" || lots.some((lot: any) => Array.isArray(lot?.items) && lot.items.length)) {
      fail("An Asset report in catalogue layout (one lot with sub-items) can't become a Lot Listing, which has no sub-items.",
        409, "report_type_change_catalogue");
    }
    if (!lots.every(hasLotNumber)) {
      fail("Every lot needs a lot number before the report can become a Lot Listing. Add the missing numbers in Preview, then try again.",
        409, "report_type_change_lot_number_missing");
    }
  }
}

function sourceReportSnapshot(input: {
  oldReportId: string;
  clientSubmissionId: string;
  userId: string;
  sourceUpdatedAt: Date | null;
}) {
  return {
    _id: input.oldReportId,
    user: input.userId,
    client_submission_id: input.clientSubmissionId,
    adminArchivedAt: null,
    updatedAt: input.sourceUpdatedAt,
    [REPLACED_BY_TYPE_CHANGE_PATH]: { $exists: false },
  };
}

/** Step 3: archive the old report and free its submission identity. Safe to repeat. */
async function setOldReportAside(input: {
  from: ChangeableReportType;
  oldReportId: string;
  target: ChangeableReportType;
  newReportId: string;
  clientSubmissionId: string;
  userId: string;
  at: Date;
  sourceUpdatedAt: Date | null;
}) {
  const Model = modelFor(input.from);
  const old: any = await Model.findById(input.oldReportId)
    .select("status release_status report_type_change client_submission_id").lean();
  if (!old) return true;
  if (old.report_type_change?.replaced_by_report_id) {
    return old.report_type_change.replaced_by_report_id === input.newReportId;
  }
  const awaitingApproval = old.status === "pending_approval";
  const awaitingRelease = old.release_status === "pending_release";
  const archived = await Model.updateOne(
    sourceReportSnapshot(input),
    {
      $set: {
        adminArchivedAt: input.at,
        adminArchivedBy: new Types.ObjectId(input.userId),
        // The (user, client_submission_id) pair is unique per report type: freed,
        // the job can be changed back to this type later.
        client_submission_id: `${input.clientSubmissionId}:changed-to-${input.target}:${input.newReportId}`,
        report_type_change: {
          ...(old.report_type_change || {}),
          replaced_by_type: input.target,
          replaced_by_report_id: input.newReportId,
          status_before: old.status,
          ...(old.release_status ? { release_status_before: old.release_status } : {}),
          ...changeMarker({ userId: input.userId, at: input.at }),
        },
        // Out of the approval queue: no one should approve a report the job no longer uses.
        ...(awaitingApproval ? { status: "preview" } : {}),
      },
      $unset: {
        ...(awaitingApproval
          ? { approval_assigned_to: 1, approval_assigned_at: 1, approval_assigned_source: 1, generation_target_status: 1 }
          : {}),
        // Out of the release queue for the same reason.
        ...(awaitingRelease
          ? { release_assigned_to: 1, release_assigned_at: 1, release_assigned_source: 1 }
          : {}),
      },
    }
  );
  return archived.matchedCount === 1;
}

/** Restore the original link when archiving detects an edit made during the copy. */
async function rejectChangedSource(input: {
  workItemId: string;
  from: ChangeableReportType;
  target: ChangeableReportType;
  oldReportId: string;
  newReportId: string;
  userId: string;
  sourceDeliveryStatus: "ready" | "not_ready";
  assertOwned: () => Promise<void>;
}) {
  await input.assertOwned();
  const reverted = await AuctioneerWorkItem.updateOne({
    _id: input.workItemId,
    claimedBy: input.userId,
    status: "report_created",
    selectedReportType: input.target,
    linkedReportId: input.newReportId,
    "delivery.status": "not_ready",
    "delivery.attempts": { $in: [0, null] },
    "delivery.manifest": null,
  }, {
    $set: {
      selectedReportType: input.from,
      linkedReportModel: reportModelForType(input.from),
      linkedReportId: input.oldReportId,
      "delivery.status": input.sourceDeliveryStatus,
    },
  }, { overwriteImmutable: true });
  if (reverted.modifiedCount === 1) {
    await modelFor(input.target).deleteOne({ _id: input.newReportId, "report_type_change.replaces_report_id": input.oldReportId });
  }
  fail("The original report changed while it was being copied. Refresh and try again.", 409, "report_type_change_source_changed");
}

async function changeLocked(input: {
  workItemId: string;
  userId: string;
  target: ChangeableReportType;
  expectedReportId: string;
  assertOwned: () => Promise<void>;
}): Promise<ReportTypeChangeResult> {
  const { workItemId, userId, target, expectedReportId, assertOwned } = input;
  const work: any = await AuctioneerWorkItem.findOne({ _id: workItemId, claimedBy: userId })
    .select("+queuedContinuation").lean();
  if (!work) fail("Job not found.", 404, "work_item_not_found");

  // A retry of a change that already moved the job: finish setting the old report aside.
  if (work.selectedReportType === target && work.linkedReportId && String(work.linkedReportId) !== expectedReportId) {
    const current: any = await modelFor(target).findById(work.linkedReportId).select("report_type_change").lean();
    if (current?.report_type_change?.replaces_report_id === expectedReportId) {
      const from = current.report_type_change.replaces_type as ChangeableReportType;
      const newReportId = String(current._id);
      const update = { from, oldReportId: expectedReportId, target, newReportId, userId };
      const archived = await setOldReportAside({
        ...update,
        clientSubmissionId: work.clientSubmissionId,
        at: new Date(),
        sourceUpdatedAt: validDate(current.report_type_change.source_updated_at),
      });
      if (!archived) {
        await rejectChangedSource({
          ...update, workItemId, assertOwned,
          sourceDeliveryStatus: current.report_type_change.source_delivery_status === "ready" ? "ready" : "not_ready",
        });
      }
      return {
        workItemId: String(work._id), reportType: target, reportId: String(current._id),
        previousReportType: from, previousReportId: expectedReportId, alreadyChanged: true,
      };
    }
  }

  if (work.kind === "salvageAppraisal" || work.selectedReportType === "salvage") {
    fail("An Appraisal's report type can't be changed.", 409, "report_type_change_appraisal");
  }
  const from = work.selectedReportType as ChangeableReportType;
  if (from !== "asset" && from !== "lotListing") fail("This job's report type can't be changed.", 409, "report_type_change_unsupported");
  if (from === target) fail(`This job is already a ${reportTypeLabel(target)}.`, 409, "report_type_change_same_type");
  if (work.status !== "report_created" || !work.linkedReportId) {
    fail("This job has no submitted report yet. Release the claim in Incoming and claim it again with the other type.",
      409, "report_type_change_no_report");
  }
  if (String(work.linkedReportId) !== expectedReportId) {
    fail("This job's report has changed. Refresh the page and try again.", 409, "report_type_change_stale");
  }
  const started = auctioneerSendStartedReason(work);
  if (started) {
    fail(`The report type can't be changed because ${started}.`, 409, "report_type_change_sent");
  }
  if (work.queuedContinuation || work.continuationOfWorkItemId) {
    fail("A job continued with Create Lot & Continue keeps the report type it started with.", 409, "report_type_change_continuation");
  }
  const [child, deliveryJob, upload] = await Promise.all([
    AuctioneerWorkItem.exists({ continuationOfWorkItemId: work._id }),
    ReportJob.exists({ type: "auctioneer-delivery", "payload.workItemId": String(work._id) }),
    ReportUploadSession.exists({ "details.auctioneer_work_item_id": String(work._id), status: { $in: ["created", "uploading"] } }),
  ]);
  if (child) fail("A job continued with Create Lot & Continue keeps the report type it started with.", 409, "report_type_change_continuation");
  if (deliveryJob) fail("The report type can't be changed because Send to Auctioneer was already pressed.", 409, "report_type_change_sent");
  if (upload) fail("Photos for this job are still uploading. Wait until they finish, then change the report type.", 409, "report_type_change_upload_active");

  const SourceModel = modelFor(from);
  const TargetModel = modelFor(target);
  const source: any = await SourceModel.findById(work.linkedReportId).lean();
  if (!source) fail("This job's report was not found.", 404, "report_type_change_report_missing");
  if (String(source.user) !== userId) fail("Only the person who made this report can change its type.", 403, "report_type_change_not_owner");
  if (String(source.auctioneerWorkItem || "") !== String(work._id) || source.client_submission_id !== work.clientSubmissionId) {
    fail("This report does not belong to the job. Refresh the page and try again.", 409, "report_type_change_mismatch");
  }
  assertCopyable(source, from, target);

  // A copy left by an earlier attempt that never moved the job (the job still
  // names the source) is never linked: replace it rather than refuse.
  const leftover: any = await TargetModel.findOne({ user: userId, client_submission_id: work.clientSubmissionId })
    .select("report_type_change").lean();
  if (leftover) {
    if (leftover.report_type_change?.replaces_report_id !== String(source._id)) {
      fail("Another report already uses this job's identity. Ask an admin to check the job.", 409, "report_type_change_identity_taken");
    }
    await TargetModel.deleteOne({ _id: leftover._id, "report_type_change.replaces_report_id": String(source._id) });
  }

  const at = new Date();
  const created = await TargetModel.create(
    target === "lotListing" ? lotListingFrom(source, work, userId, at) : assetReportFrom(source, work, userId, at)
  );
  const newReportId = String(created._id);
  const sourceSnapshot = {
    oldReportId: String(source._id), clientSubmissionId: work.clientSubmissionId, userId,
    sourceUpdatedAt: validDate(source.updatedAt),
  };
  if (!await SourceModel.exists(sourceReportSnapshot(sourceSnapshot))) {
    await TargetModel.deleteOne({ _id: created._id });
    fail("The original report changed while it was being copied. Refresh and try again.", 409, "report_type_change_source_changed");
  }

  await assertOwned();
  const moved = await AuctioneerWorkItem.updateOne(
    {
      _id: work._id,
      claimedBy: work.claimedBy,
      status: "report_created",
      selectedReportType: from,
      linkedReportId: work.linkedReportId,
      clientSubmissionId: work.clientSubmissionId,
      "delivery.status": { $in: ["not_ready", "ready"] },
      "delivery.attempts": { $in: [0, null] },
      "delivery.manifest": null,
      "delivery.queuedAt": null,
      "delivery.startedAt": null,
      "delivery.completedAt": null,
      "delivery.failedAt": null,
      "delivery.contractCompletedAt": null,
      "delivery.lots": {
        $not: {
          $elemMatch: {
            $or: [
              { status: { $nin: ["pending", null] } },
              { step: { $nin: [null, "pending"] } },
              { createdLotId: { $ne: null } },
              { createdSubmissionId: { $ne: null } },
              { patchedAt: { $ne: null } },
              { photosUploadedAt: { $ne: null } },
              { arrivedAt: { $ne: null } },
              { pushedAt: { $ne: null } },
            ],
          },
        },
      },
      continuationOfWorkItemId: null,
      queuedContinuation: null,
    },
    {
      $set: {
        selectedReportType: target,
        linkedReportModel: reportModelForType(target),
        linkedReportId: created._id,
        "delivery.status": "not_ready",
      },
    },
    { overwriteImmutable: true }
  );
  if (moved.modifiedCount !== 1) {
    await TargetModel.deleteOne({ _id: created._id });
    fail("This job changed while the report was being copied. Refresh the page and try again.", 409, "report_type_change_conflict");
  }

  const update = { ...sourceSnapshot, from, target, newReportId };
  const archived = await setOldReportAside({ ...update, at });
  if (!archived) {
    await rejectChangedSource({
      ...update, workItemId, assertOwned,
      sourceDeliveryStatus: work.delivery?.status === "ready" ? "ready" : "not_ready",
    });
  }
  return {
    workItemId: String(work._id), reportType: target, reportId: newReportId,
    previousReportType: from, previousReportId: String(source._id), alreadyChanged: false,
  };
}

export async function changeAuctioneerReportType(input: {
  workItemId: string;
  userId: string;
  reportType: unknown;
  reportId: unknown;
}): Promise<ReportTypeChangeResult> {
  const target = input.reportType;
  if (target !== "asset" && target !== "lotListing") {
    fail("Choose Asset report or Lot Listing.", 400, "report_type_change_invalid_type");
  }
  if (!Types.ObjectId.isValid(input.workItemId)) fail("Job not found.", 404, "work_item_not_found");
  const expectedReportId = typeof input.reportId === "string" && Types.ObjectId.isValid(input.reportId) ? input.reportId : "";
  if (!expectedReportId) fail("Name the report to change.", 400, "report_type_change_report_required");
  const work: any = await AuctioneerWorkItem.findOne({ _id: input.workItemId, claimedBy: input.userId })
    .select("contract.id").lean();
  if (!work) fail("Job not found.", 404, "work_item_not_found");
  // The same lease Send and Close take, so a Send cannot start while the job moves.
  const result = await withAuctioneerContractOperation(String(work.contract.id), input.userId, (lease) =>
    changeLocked({ workItemId: input.workItemId, userId: input.userId, target, expectedReportId, assertOwned: lease.assertOwned }));
  clearAuctioneer2IncomingCacheForUser(input.userId);
  return result;
}
