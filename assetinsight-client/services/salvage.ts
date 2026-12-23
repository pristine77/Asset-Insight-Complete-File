import API, { type RetriableAxiosConfig } from "@/lib/api";
import { assertAuthSessionCurrent, captureAuthSession, type AuthSessionSnapshot } from "@/lib/auth-storage";
import { uploadReportFilesDirectToR2 } from "./directUpload";
import type { AxiosProgressEvent } from "axios";
import type { SalvageAssessmentInputs, SalvageAssessmentV2 } from "@/lib/salvageAssessment";
import { editableSalvageReportContext, type SalvageReportContext, type SalvageReportEnrichment } from "@/lib/salvageReportEnrichment";
import type { SalvageSoftwareDrafts, SalvageUnitSoftwareDrafts } from "@/lib/salvageSoftwareDrafts";
export type { SalvageAssessmentInputs, SalvageAssessmentV2, SalvageComparableEvidence, SalvageReference } from "@/lib/salvageAssessment";

// One budget shared by the primary and additional units.
export const SALVAGE_MAX_IMAGES = 500;
const MAX_PHOTO_BYTES = 25 * 1024 * 1024;
const IMAGE_TYPES = new Map([
  ["jpg", "image/jpeg"], ["jpeg", "image/jpeg"], ["png", "image/png"], ["webp", "image/webp"],
  ["heic", "image/heic"], ["heif", "image/heif"], ["gif", "image/gif"], ["bmp", "image/bmp"],
  ["tiff", "image/tiff"], ["tif", "image/tiff"],
]);

function photoType(file: File) {
  const type = file.type.toLowerCase();
  if (!type || type === "application/octet-stream") return IMAGE_TYPES.get(file.name.split(".").pop()?.toLowerCase() || "");
  if (type === "image/jpg" || type === "image/pjpeg") return "image/jpeg";
  return Array.from(IMAGE_TYPES.values()).includes(type) ? type : undefined;
}

export function salvagePhotoError(files: File[]): string | undefined {
  for (const file of files) {
    if (!file.size) return `${file.name} is empty. Select the original photo.`;
    if (file.size > MAX_PHOTO_BYTES) return `${file.name} is too large. Choose a photo up to 25 MB.`;
    if (!photoType(file)) return `${file.name} is not a supported photo. Choose JPEG, PNG, WebP, HEIC, HEIF, TIFF, BMP or GIF.`;
  }
}

async function photoChecksum(file: File) {
  if (!globalThis.crypto?.subtle || typeof file.arrayBuffer !== "function") return undefined;
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type SalvageDamageMark = {
  photoIndex: number;
  loops: { points: [number, number][] }[];
  regions?: { x: number; y: number; width: number; height: number }[];
};

/**
 * The full MCD Appraisals report (owner, 2026-11-01). Unit 1 is the report's
 * own fields; units 2 onward are additional_units. Each unit's photos and
 * research are server-owned: a new unit declares how many photos it uploads
 * (photo_count) and the server saves them; a saved unit keeps its id.
 */
export type SalvageRepairSummary = Partial<Record<"parts" | "labour" | "betterment" | "shop_supplies" | "miscellaneous" | "taxes", number | null>>;
export const SALVAGE_LOSS_STATUSES = ["Repairable", "Constructive Total Loss", "To Be Determined", "No Damage", "Not Listed on the Policy"] as const;
/**
 * Whether a unit was inspected (owner 2026-12-23: two stolen units, appraised
 * from the insured's photos). Blank is inspected. "Not inspected (stolen)" makes
 * the certification, limiting conditions and photo headings say so, and no as-is
 * value or repair estimate is worked out for the unit.
 */
export const SALVAGE_NOT_INSPECTED = "not_inspected_stolen";
export const SALVAGE_INSPECTION_CHOICES = [[SALVAGE_NOT_INSPECTED, "Not inspected (stolen)"]] as const;
export const SALVAGE_NOT_INSPECTED_NOTE = "The report certifies that this unit was not inspected and calls its photos pre-loss photographs. No salvage value or repair estimate is worked out for it.";
export const SALVAGE_MAX_ADDITIONAL_UNITS = 9;
export type SalvageUnitFields = {
  unit_label?: string; licence_plate?: string; limit_of_insurance?: string; coverage?: string; deductible?: string;
  hours?: string; pre_existing_damage?: string; damage_comments?: string; loss_status?: string;
  repair_estimate_appendix?: string; value_basis?: "" | "acv" | "replacement"; appraiser_reserve?: number | null;
  salvage_value?: string; repair_summary?: SalvageRepairSummary;
  /*
    From the owner's sample reports (2026-12-05): notes printed under the
    itemized estimate, a betterment % taken off each itemized part, one caption
    per photo (in photo order), and the declining-balance ACV worksheet.
  */
  repair_notes?: string; betterment_rate?: number | null; photo_captions?: string[]; acv_worksheet?: SalvageAcvWorksheet | null;
  /*
    Percentages used when no amount is typed: shop supplies as a share of
    labour, and the repair tax (drafted from the province). Null is blank.
  */
  shop_supplies_rate?: number | null; tax_rate?: number | null;
  /** Blank, or SALVAGE_NOT_INSPECTED. */
  inspection_status?: string;
};
export type SalvageAcvComponent = { name?: string; replacement_cost?: number | null; annual_rate?: number | null };
export type SalvageAcvWorksheet = { age_years?: number | null; components?: SalvageAcvComponent[]; basis_notes?: string; rate_support?: string };
const finite = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const cents = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
/** Mirrors the report: each component's cost × (1 − rate)^age, totalled, then rounded to the nearest 100. */
export function salvageAcvWorksheetTotals(sheet: SalvageAcvWorksheet | null | undefined) {
  const age = finite(sheet?.age_years);
  const rows = (sheet?.components || []).filter((c) => (c.name || "").trim() || finite(c.replacement_cost) !== null).map((c) => {
    const cost = finite(c.replacement_cost);
    const rate = finite(c.annual_rate);
    return { cost, retained: cost !== null && rate !== null && age !== null ? cents(cost * (1 - rate / 100) ** age) : null };
  });
  if (!rows.length) return null;
  const replacement = rows.some((r) => r.cost !== null) ? rows.reduce((sum, r) => sum + (r.cost ?? 0), 0) : null;
  const retained = rows.every((r) => r.retained !== null) ? cents(rows.reduce((sum, r) => sum + (r.retained ?? 0), 0)) : null;
  return { replacement, retained, rounded: retained === null ? null : Math.round(retained / 100) * 100 };
}
export type SalvageUnit = SalvageUnitFields & {
  /** Server-assigned; absent on a unit added in the preview until it is saved. */
  id?: string;
  item_type?: string; year?: string; make?: string; item_model?: string; vin?: string; item_condition?: string;
  inspection_comments?: string; damage_description?: string; is_repairable?: string; repair_facility?: string;
  repair_facility_comments?: string; replacement_cost_references?: string;
  actual_cash_value?: number | null; replacement_cost?: number | null;
  /** Run the market research for this unit (units with photos). */
  research?: boolean;
  damage_marks?: SalvageDamageMark[];
  /** Create only: how many of the uploaded unit photos are this unit's. */
  photo_count?: number;
  readonly imageUrls?: string[];
  readonly assessment?: SalvageAssessmentV2;
  /** The unit's Research tab: edited here, checked and recalculated by the server on save. */
  assessment_inputs?: Partial<SalvageAssessmentInputs>;
  /** What the software drafted for this unit; server-owned, never sent back. */
  readonly software_drafts?: SalvageUnitSoftwareDrafts;
};
export type SalvageAppendix = {
  id: string; title: string; note: string; kind: "pdf" | "image"; url: string; pageCount: number; filename: string; bytes: number; uploadedAt?: string;
};

export type SalvageDetails = SalvageUnitFields & {
  report_number?: number;
  /** yyyy-mm-dd; printed in the report's opening block. */
  inspection_date?: string;
  cause_of_loss_comments?: string;
  follow_up?: string;
  additional_units?: SalvageUnit[];
  report_date: string; // ISO date string (yyyy-mm-dd)
  file_number: string;
  date_received: string; // ISO date string
  claim_number: string;
  policy_number: string;
  appraiser_name: string;
  appraiser_phone: string;
  appraiser_email: string;
  adjuster_name: string;
  insured_name: string;
  company_name: string;
  company_address: string;
  appraiser_comments: string;
  next_report_due: string; // ISO date string
  language?: 'en' | 'fr' | 'es';
  currency?: string; // ISO code, e.g., CAD, USD, EUR
  // Background progress id (optional, server will use it if provided)
  progress_id?: string;
  client_submission_id?: string;
  /*
     Unit 1's identity. The server already takes these at create (its editable
     fields); the form sets them only when it is opened from an Auctioneer 2.0
     Salvage Appraisal (owner 2026-12-03), whose Schedule A items name them.
  */
  item_type?: string;
  year?: string;
  make?: string;
  item_model?: string;
  vin?: string;
  /**
   * The Incoming work item this report is made for: a Salvage Appraisal pushed
   * from Auctioneer 2.0 (owner 2026-12-03). The server checks it is this user's
   * and returns the approved PDF to that contract. Not stored in the report.
   */
  auctioneer_work_item_id?: string;
  /**
   * Damage the appraiser looped on photos (owner, 2026-11-01): per photo, by its
   * position in the uploaded list, each loop's points as fractions of the photo.
   * The server works out each loop's box (regions) and returns it.
   */
  damage_marks?: SalvageDamageMark[];
  assessment_inputs?: Partial<SalvageAssessmentInputs>;
};

export type SalvageCreateResponse = {
  message: string;
  // Background job ack
  jobId?: string;
  reportId?: string;
  phase?: "upload" | "processing" | "done" | "error";
  // Legacy immediate response fields (if any)
  filePath?: string;
  pdfPath?: string;
  docxPath?: string;
  xlsxPath?: string;
};

export type CreateOptions = {
  onUploadProgress?: (fraction: number) => void;
  authSession?: AuthSessionSnapshot;
};

export type SalvagePreviewData = Record<string, unknown> & {
  readonly assessment?: SalvageAssessmentV2;
  assessment_inputs?: Partial<SalvageAssessmentInputs>;
  readonly report_enrichment?: SalvageReportEnrichment;
  report_context?: SalvageReportContext;
  shop_supplies_rate?: number | null;
  tax_rate?: number | null;
  /** What the software drafted for unit 1 and the report; server-owned, never sent back. */
  readonly software_drafts?: SalvageSoftwareDrafts;
};
export type SalvageReport = {
  _id: string;
  reportId?: string;
  file_number: string;
  status: "processing" | "preview" | "pending_approval" | "approved" | "declined" | "error" | "cancelled";
  revision: number;
  createdAt: string;
  updatedAt?: string;
  currency?: string;
  valuation?: Record<string, unknown>;
  imageUrls: string[];
  preview_data: SalvagePreviewData;
  generation_state?: "queued" | "processing" | "ready" | "error" | "cancelled";
  workflow_stage?: string;
  workflow_message?: string;
  workflow_progress_percent?: number;
  files_ready?: boolean;
  files_generating?: boolean;
  job_status?: string;
  job_error?: string;
  job_id?: string;
  decline_reason?: string;
  downloadable?: boolean;
  download_access?: unknown;
  release_status?: "pending_release" | "released";
  files?: Partial<Record<"pdf" | "docx" | "xlsx" | "images", string>>;
  preview_available?: boolean;
  can_cancel?: boolean;
  workflow_steps?: Array<{ key: string; label: string; status: "pending" | "active" | "completed" | "error" | "cancelled" }>;
  /** Uploaded PDFs and photos printed as Appendix A, B, C (changed with their own requests). */
  appendices?: SalvageAppendix[];
  appendices_version?: number;
};

export function salvageIsProcessing(report: SalvageReport): boolean {
  if (report.status === "cancelled" || report.generation_state === "cancelled" || report.workflow_stage === "cancelled" || report.workflow_stage === "stopped") return false;
  if (report.workflow_stage === "error" || report.generation_state === "error") return false;
  return report.files_generating === true || report.status === "processing" ||
    ["queued", "processing"].includes(report.generation_state || "") ||
    ["preparing_preview", "generating_files"].includes(report.workflow_stage || "");
}

export function salvagePreviewPath(id: string): string {
  return `/salvage/preview/${encodeURIComponent(id)}`;
}

export function salvageStatusPath(id: string): string {
  return `/salvage/status/${encodeURIComponent(id)}`;
}

export function salvageHasPreview(report: SalvageReport): boolean {
  if (typeof report.preview_available === "boolean") return report.preview_available;
  // Legacy servers have no explicit flag: never infer readiness from intake fields or photos.
  return !salvageIsProcessing(report) && ["preview", "declined", "pending_approval", "approved"].includes(report.status)
    && Object.keys(report.preview_data || {}).length > 0;
}

// Send only report-editable fields. Ownership, workflow, media and AI evidence
// are server-owned even when present in a legacy flat preview snapshot.
const EDITABLE_FIELDS = [
  "report_date", "file_number", "date_received", "claim_number", "policy_number",
  "date_of_loss", "reported_loss_type", "appraiser_name", "appraiser_phone",
  "appraiser_email", "item_type", "year", "make", "item_model", "vin",
  "adjuster_name", "insured_name", "company_name", "company_address",
  "cause_of_loss_summary", "appraiser_comments", "next_report_due", "language",
  "currency", "valuation", "repair_items", "labour_breakdown", "procurement_notes",
  "assumptions", "safety_concerns", "priority_level", "labour_rate_default",
  "item_condition", "damage_description", "inspection_comments", "is_repairable",
  "repair_facility", "repair_facility_comments", "actual_cash_value", "replacement_cost",
  "recommended_reserve", "repair_estimate", "assessment_inputs", "report_context",
  // Damage loops edited in the preview (owner, 2026-11-01); the server checks them.
  "damage_marks",
  // The full MCD Appraisals report (owner, 2026-11-01): report and unit 1 fields, units 2 onward.
  "report_number", "cause_of_loss_comments", "follow_up", "unit_label", "licence_plate", "limit_of_insurance", "coverage",
  "deductible", "hours", "pre_existing_damage", "damage_comments", "loss_status", "repair_estimate_appendix", "value_basis",
  "appraiser_reserve", "salvage_value", "repair_summary", "additional_units",
  // From the owner's sample reports (2026-12-05).
  "inspection_date", "repair_notes", "betterment_rate", "shop_supplies_rate", "tax_rate", "photo_captions", "acv_worksheet", "replacement_cost_references",
  // "Not inspected (stolen)" for unit 1 (2026-12-23).
  "inspection_status",
  // The signature drawn in the preview (owner, 2026-12-05); "" clears it.
  "appraiser_signature_data_url",
] as const;

// What the software drafted is server-owned: a unit's copy is not sent back either.
const editableUnits = (value: unknown) => (Array.isArray(value) ? value.map((unit) => {
  if (!unit || typeof unit !== "object" || Array.isArray(unit) || !("software_drafts" in unit)) return unit;
  const copy: Record<string, unknown> = { ...unit };
  delete copy.software_drafts;
  return copy;
}) : value);

export function salvageEditableData(data: SalvagePreviewData): SalvagePreviewData {
  return Object.fromEntries(EDITABLE_FIELDS.filter((key) => key in data).map((key) =>
    [key, key === "report_context" ? editableSalvageReportContext(data[key]) : key === "additional_units" ? editableUnits(data[key]) : data[key]]));
}

// Hundreds of annotated photos can otherwise exceed the metadata limit even
// with all image bytes in storage. Thin only the new submission, preserving
// each loop's bounds, point order and most pronounced turns in each interval.
function compactCreateMarks(details: SalvageDetails): SalvageDetails {
  const loops = [details, ...(details.additional_units || [])].flatMap(unit =>
    (unit.damage_marks || []).flatMap(mark => mark.loops));
  const maxPoints = 120_000; // ~1.9 MB at the editor's 4-decimal precision.
  if (loops.reduce((sum, loop) => sum + loop.points.length, 0) <= maxPoints) return details;
  const limit = Math.floor(maxPoints / loops.length);
  const thin = (points: [number, number][]) => {
    if (points.length <= limit) return points;
    const keep = new Set([0, points.length - 1]);
    for (const axis of [0, 1]) {
      let min = 0, max = 0;
      points.forEach((point, index) => {
        if (point[axis] < points[min][axis]) min = index;
        if (point[axis] > points[max][axis]) max = index;
      });
      keep.add(min);
      keep.add(max);
    }
    const groups = limit - keep.size;
    for (let group = 0; group < groups; group++) {
      const a = Math.floor(group * (points.length - 1) / groups);
      const b = Math.floor((group + 1) * (points.length - 1) / groups);
      const [x, y] = points[a];
      let best = a, offset = -1;
      for (let i = a; i < b; i++) {
        const distance = Math.abs((points[b][0] - x) * (points[i][1] - y) - (points[b][1] - y) * (points[i][0] - x));
        if (distance > offset) { best = i; offset = distance; }
      }
      keep.add(best);
    }
    return points.filter((_, index) => keep.has(index));
  };
  const compact = <T extends { damage_marks?: SalvageDamageMark[] }>(unit: T) => ({
    ...unit,
    damage_marks: unit.damage_marks?.map(({ photoIndex, loops }) => ({
      photoIndex, loops: loops.map(({ points }) => ({ points: thin(points) })),
    })),
  });
  return { ...compact(details), additional_units: details.additional_units?.map(compact) };
}

export const SalvageService = {
  async getReports(view?: "previews"): Promise<{ data: SalvageReport[] }> {
    const { data } = await (view ? API.get<{ data: SalvageReport[] }>("/salvage", { params: { view }, timeout: 30000 }) : API.get<{ data: SalvageReport[] }>("/salvage"));
    return data;
  },
  async getPreview(id: string): Promise<{ data: SalvageReport }> {
    const { data } = await API.get<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/preview`);
    return data;
  },
  async savePreview(id: string, preview: SalvagePreviewData, baseRevision: number): Promise<{ data: SalvageReport }> {
    const { data } = await API.patch<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/preview`, {
      data: salvageEditableData(preview), baseRevision,
    });
    return data;
  },
  async submit(id: string, baseRevision: number, resubmit = false): Promise<{ data: SalvageReport }> {
    const { data } = await API.post<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/${resubmit ? "resubmit" : "submit"}`, { baseRevision });
    return data;
  },
  async retry(id: string, baseRevision?: number): Promise<{ data: SalvageReport }> {
    const { data } = await API.post<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/retry`, baseRevision === undefined ? {} : { baseRevision });
    return data;
  },
  async cancel(id: string, baseRevision: number, jobId: string): Promise<{ data: SalvageReport }> {
    const { data } = await API.post<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/cancel`, {
      baseRevision, jobId,
    });
    return data;
  },
  async research(id: string, baseRevision: number, clientRequestId: string): Promise<{ data: SalvageReport }> {
    const { data } = await API.post<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/research`, {
      baseRevision, client_request_id: clientRequestId,
    });
    return data;
  },
  /**
   * unitImages: the photos of units 2 onward, one list per unit in the order of
   * details.additional_units; each unit's photo_count is set from its list.
   */
  async create(details: SalvageDetails, images: File[], options?: CreateOptions, unitImages: File[][] = []): Promise<SalvageCreateResponse> {
    const units = (details.additional_units || []).map((unit, index) => ({ ...unit, photo_count: unitImages[index]?.length || 0 }));
    if (unitImages.slice(units.length).some((files) => files.length)) {
      throw new Error("Each photo must belong to a unit in the report.");
    }
    const payload = units.length ? { ...details, additional_units: units } : details;
    const photos = [...images, ...unitImages.flat()];
    if (photos.length > SALVAGE_MAX_IMAGES) {
      throw new Error(`Salvage reports support up to ${SALVAGE_MAX_IMAGES} images across all units. Remove extra images before submitting.`);
    }
    if (photos.length) {
      const error = salvagePhotoError(photos);
      if (error) throw new Error(error);
      const authSession = options?.authSession || captureAuthSession();
      const files = [];
      // Hash one file at a time so hundreds of full-resolution photos never
      // share an ArrayBuffer. Only the manifest and report fields go to the API.
      for (const [index, file] of photos.entries()) {
        assertAuthSessionCurrent(authSession);
        const fieldname: "images" | "unit_images" = index < images.length ? "images" : "unit_images";
        files.push({ file, fieldname, contentType: photoType(file)!, sha256: await photoChecksum(file) });
        options?.onUploadProgress?.(0.1 * (index + 1) / photos.length);
      }
      const receipt = await uploadReportFilesDirectToR2({
        endpoint: "/salvage",
        details: { ...compactCreateMarks(payload), client_submission_id: payload.client_submission_id || crypto.randomUUID() },
        files, authSession,
        onUploadProgress: (fraction) => options?.onUploadProgress?.(0.1 + 0.9 * fraction),
      });
      if (!receipt?.reportId || receipt.phase !== "processing") {
        throw new Error("The upload receipt could not be confirmed. Retry this same upload.");
      }
      return receipt;
    }

    // Existing reports with no photos need no storage session.
    const fd = new FormData();
    fd.append("details", JSON.stringify(payload));
    const { data } = await API.post<SalvageCreateResponse>("/salvage", fd, {
      ...(options?.authSession ? { _authSession: options.authSession, _retry: true } : {}),
      onUploadProgress: (e: AxiosProgressEvent) => {
        if (!options?.onUploadProgress) return;
        let fraction = typeof e.progress === "number" ? e.progress : 0;
        if (!fraction && typeof e.loaded === "number" && typeof e.total === "number" && e.total > 0) {
          fraction = e.loaded / e.total;
        }
        options.onUploadProgress(Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0);
      },
    } as RetriableAxiosConfig);
    return data;
  },
  /** Attach a PDF or photo as the next appendix. */
  async addAppendix(id: string, file: File, entry: { title: string; note?: string }, version: number): Promise<{ data: SalvageReport }> {
    const fd = new FormData();
    fd.append("title", entry.title);
    if (entry.note) fd.append("note", entry.note);
    fd.append("version", String(version));
    fd.append("file", file);
    const { data } = await API.post<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/appendices`, fd, { timeout: 120000 });
    return data;
  },
  /** Rename, annotate, reorder or remove appendices: send the list wanted, in order. */
  async updateAppendices(id: string, appendices: { id: string; title: string; note?: string }[], version: number): Promise<{ data: SalvageReport }> {
    const { data } = await API.patch<{ data: SalvageReport }>(`/salvage/${encodeURIComponent(id)}/appendices`, { appendices, version });
    return data;
  },
  async progress(id: string) {
    const { data } = await API.get(`/salvage/progress/${id}`);
    return data as {
      id: string;
      phase: "upload" | "processing" | "done" | "error";
      serverProgress01: number;
      steps: Array<{ key: string; label: string; startedAt?: string; endedAt?: string; durationMs?: number }>;
      message?: string;
      result?: { reportId: string; reportType: "Salvage"; status: string };
    };
  },
};
