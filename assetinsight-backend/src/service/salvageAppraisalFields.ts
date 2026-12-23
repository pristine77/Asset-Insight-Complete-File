import { SALVAGE_MAX_PHOTOS } from "../utils/salvagePhotoLimits.js";
import { randomUUID } from "node:crypto";
import { normalizeSalvageDamageMarks } from "../utils/salvageDamageMarks.js";
import { refreshReviewedSalvageUnitIdentity } from "./salvageUnitResearch.js";
import { softwareDrafts } from "./salvageSoftwareDrafts.js";
import { SALVAGE_NOT_INSPECTED_STOLEN, type SalvageInspectionStatus } from "./salvageInspectionStatus.js";

/**
 * Fields of the full MCD Appraisals Salvage report (owner, 2026-11-01): the
 * company's own report content (licence plate, limit of insurance, coverage,
 * deductible, pre-existing damage, repairable status, betterment, shop
 * supplies, taxes, Actual Cash Value or Replacement Cost, recommended reserve,
 * salvage value, follow-up) and several units in one report.
 *
 * Unit 1 is the report's own top-level fields, as every existing report is.
 * Units 2 onward live in `additional_units`, each with the same field names
 * plus server-owned ones: a stable `id`, its `imageUrls` (saved by the report
 * job from the photos uploaded with the report), and its market research
 * (`assessment`, `assessment_inputs`). A browser never supplies server-owned
 * fields: create strips them, and a preview save takes them from the saved
 * unit with the same id. The PDF downloads every photo address a report holds,
 * so an address can only come from the server's own upload.
 */

class SalvageAppraisalFieldError extends Error {}
export { SalvageAppraisalFieldError };

/** At most ten units in one report (unit 1 plus nine more). */
export const SALVAGE_MAX_ADDITIONAL_UNITS = 9;
/** Photos per unit, as for unit 1, and across all additional units. */
export const SALVAGE_MAX_UNIT_PHOTOS = SALVAGE_MAX_PHOTOS;
export const SALVAGE_MAX_ADDITIONAL_UNIT_PHOTOS = SALVAGE_MAX_PHOTOS;

/**
 * Report-level (claim) fields. inspection_date was added on 2026-12-05 with
 * the unit fields photo_captions, betterment_rate, repair_notes and
 * acv_worksheet, from the owner's four MCD Appraisals sample reports (files
 * 95141, 95229, 95550, 95596): photo pages dated by the inspection and
 * captioned photo by photo, an itemized repair estimate with betterment by
 * line and tax notes, and a declining-balance Actual Cash Value worksheet.
 */
export const SALVAGE_REPORT_APPRAISAL_FIELDS = ["report_number", "cause_of_loss_comments", "follow_up", "inspection_date"] as const;
/** Unit fields new to the report; unit 1 keeps them at the top level. */
export const SALVAGE_UNIT_APPRAISAL_FIELDS = [
  "unit_label", "licence_plate", "limit_of_insurance", "coverage", "deductible", "hours", "pre_existing_damage",
  "damage_comments", "loss_status", "repair_estimate_appendix", "value_basis", "appraiser_reserve", "salvage_value", "repair_summary",
  "repair_notes", "betterment_rate", "photo_captions", "acv_worksheet",
  // Percentages the report applies when no amount is typed (owner, 2026-12-05):
  // shop supplies as a share of labour, and the repair tax rate (drafted from the province).
  "shop_supplies_rate", "tax_rate",
  // "Not inspected (stolen)" for this unit (owner 2026-12-23, salvageInspectionStatus.ts).
  "inspection_status",
] as const;

/** One caption per photo, in photo order. */
export const SALVAGE_PHOTO_CAPTION_LENGTH = 300;
/** Components in one Actual Cash Value worksheet. */
export const SALVAGE_ACV_MAX_COMPONENTS = 20;

const TEXT_LIMITS: Record<string, number> = {
  // report level
  cause_of_loss_comments: 4000, follow_up: 300,
  // every unit
  unit_label: 120, licence_plate: 40, limit_of_insurance: 60, coverage: 120, deductible: 60, hours: 120,
  pre_existing_damage: 2000, damage_comments: 4000, loss_status: 60, repair_estimate_appendix: 64, salvage_value: 60,
  repair_notes: 4000,
  // additional units only (unit 1 already has these fields)
  item_type: 120, year: 10, make: 120, item_model: 120, vin: 64, item_condition: 2000, inspection_comments: 4000,
  damage_description: 8000, is_repairable: 40, repair_facility: 300, repair_facility_comments: 4000, replacement_cost_references: 2000,
};
export const SALVAGE_LOSS_STATUSES = ["Repairable", "Constructive Total Loss", "To Be Determined", "No Damage", "Not Listed on the Policy"] as const;
const REPAIR_SUMMARY_KEYS = ["parts", "labour", "betterment", "shop_supplies", "miscellaneous", "taxes"] as const;
/** Unit fields an appraiser edits; everything else on a unit is server-owned. */
const UNIT_EDITABLE = [
  ...Object.keys(TEXT_LIMITS).filter((key) => !["cause_of_loss_comments", "follow_up"].includes(key)),
  "appraiser_reserve", "actual_cash_value", "replacement_cost", "value_basis", "repair_summary", "research", "damage_marks",
  "betterment_rate", "photo_captions", "acv_worksheet", "shop_supplies_rate", "tax_rate", "inspection_status",
] as const;
const PERCENT_FIELDS = new Set(["betterment_rate", "shop_supplies_rate", "tax_rate"]);

const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const isObject = (value: unknown): value is Record<string, any> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function salvageAppraisalText(key: string, value: unknown, maxLength?: number): string {
  if (value === null || value === undefined) return "";
  if (!["string", "number", "boolean"].includes(typeof value)) throw new SalvageAppraisalFieldError(`Invalid ${key}.`);
  const text = String(value).trim();
  const limit = maxLength ?? TEXT_LIMITS[key] ?? 2000;
  if (text.length > limit) throw new SalvageAppraisalFieldError(`${key} is too long (at most ${limit} characters).`);
  if (key === "loss_status" && text && !(SALVAGE_LOSS_STATUSES as readonly string[]).includes(text)) {
    throw new SalvageAppraisalFieldError(`Invalid loss_status; use one of: ${SALVAGE_LOSS_STATUSES.join(", ")}.`);
  }
  return text;
}

/** A nonnegative amount, or null when left blank. */
export function salvageAppraisalMoney(key: string, value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const amount = typeof value === "number" ? value : Number(String(value).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) throw new SalvageAppraisalFieldError(`Invalid ${key}: use a nonnegative number.`);
  return Math.round(amount * 100) / 100;
}

export function salvageReportNumber(value: unknown): number {
  if (value === null || value === undefined || value === "") return 1;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > 20) throw new SalvageAppraisalFieldError("Invalid report_number: use 1 to 20.");
  return number;
}

export function salvageValueBasis(value: unknown): "" | "acv" | "replacement" {
  if (value === null || value === undefined || value === "") return "";
  if (value === "acv" || value === "replacement") return value;
  throw new SalvageAppraisalFieldError("Invalid value_basis: use acv or replacement.");
}

/** Blank for an inspected unit, or the one reason a unit was not inspected. */
export function salvageInspectionStatus(value: unknown): "" | SalvageInspectionStatus {
  if (value === null || value === undefined || value === "") return "";
  if (value === SALVAGE_NOT_INSPECTED_STOLEN) return value;
  throw new SalvageAppraisalFieldError(`Invalid inspection_status: leave it blank or use ${SALVAGE_NOT_INSPECTED_STOLEN}.`);
}

export function salvageRepairSummary(value: unknown): Record<string, number | null> {
  if (value === null || value === undefined) return {};
  if (!isObject(value)) throw new SalvageAppraisalFieldError("Invalid repair_summary.");
  return Object.fromEntries(REPAIR_SUMMARY_KEYS.filter((key) => own(value, key)).map((key) => [key, salvageAppraisalMoney(`repair_summary ${key}`, value[key])]));
}

/** A percentage from 0 to 100, or null when left blank. */
export function salvageAppraisalPercent(key: string, value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const rate = typeof value === "number" ? value : Number(String(value).replace(/[%\s]/g, ""));
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new SalvageAppraisalFieldError(`Invalid ${key}: use a percentage from 0 to 100.`);
  return Math.round(rate * 1000) / 1000;
}

/** The date of the inspection as YYYY-MM-DD, or "" when left blank. */
export function salvageInspectionDate(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const raw = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === "string" ? value.trim().slice(0, 10) : "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T12:00:00Z`) : null;
  if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new SalvageAppraisalFieldError("Invalid inspection_date: use a date such as 2026-11-24.");
  }
  return raw;
}

/** Photo captions in photo order; blanks keep their place, trailing blanks are dropped. */
export function salvagePhotoCaptions(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > SALVAGE_MAX_UNIT_PHOTOS) {
    throw new SalvageAppraisalFieldError(`Invalid photo_captions: at most ${SALVAGE_MAX_UNIT_PHOTOS} captions.`);
  }
  const captions = value.map((caption) => salvageAppraisalText("photo caption", caption, SALVAGE_PHOTO_CAPTION_LENGTH).replace(/\s+/g, " "));
  while (captions.length && !captions[captions.length - 1]) captions.pop();
  return captions;
}

export type SalvageAcvWorksheet = {
  age_years: number | null;
  components: { name: string; replacement_cost: number | null; annual_rate: number | null }[];
  basis_notes: string;
  rate_support: string;
};

/**
 * The declining-balance Actual Cash Value worksheet: the unit's age and each
 * component's replacement cost and annual depreciation rate, with the
 * appraiser's valuation basis and rate support. Null when left out.
 */
export function salvageAcvWorksheet(value: unknown): SalvageAcvWorksheet | null {
  if (value === null || value === undefined || value === "") return null;
  if (!isObject(value)) throw new SalvageAppraisalFieldError("Invalid acv_worksheet.");
  const components = value.components ?? [];
  if (!Array.isArray(components) || components.length > SALVAGE_ACV_MAX_COMPONENTS) {
    throw new SalvageAppraisalFieldError(`Invalid acv_worksheet: at most ${SALVAGE_ACV_MAX_COMPONENTS} components.`);
  }
  const age = value.age_years === null || value.age_years === undefined || value.age_years === "" ? null : Number(value.age_years);
  if (age !== null && (!Number.isFinite(age) || age < 0 || age > 100)) throw new SalvageAppraisalFieldError("Invalid acv_worksheet age: use 0 to 100 years.");
  return {
    age_years: age === null ? null : Math.round(age * 100) / 100,
    components: components.map((raw) => {
      if (!isObject(raw)) throw new SalvageAppraisalFieldError("Invalid acv_worksheet component.");
      return {
        name: salvageAppraisalText("acv_worksheet component name", raw.name, 120),
        replacement_cost: salvageAppraisalMoney("acv_worksheet replacement cost", raw.replacement_cost),
        annual_rate: salvageAppraisalPercent("acv_worksheet annual rate", raw.annual_rate),
      };
    }),
    basis_notes: salvageAppraisalText("acv_worksheet valuation basis", value.basis_notes, 4000),
    rate_support: salvageAppraisalText("acv_worksheet rate support", value.rate_support, 4000),
  };
}

/*
   A signature drawn in the preview (owner, 2026-12-05: "E-signature like Asset
   Appraisal"), kept with the report as the Asset preview keeps its own. It
   signs this report in place of the profile's uploaded signature; empty means
   the profile's is used. Kept apart from SALVAGE_REPORT_APPRAISAL_FIELDS so
   signing never moves an older report to the appraisal layout.
*/
export const SALVAGE_SIGNATURE_FIELD = "appraiser_signature_data_url";
/** The Asset preview's limit for a drawn signature (utils/assetPreviewSignature.ts). */
export const SALVAGE_SIGNATURE_MAX_BYTES = 300 * 1024;
const SIGNATURE_MAX_BASE64_LENGTH = Math.ceil(SALVAGE_SIGNATURE_MAX_BYTES / 3) * 4;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

/** A drawn signature as a PNG or JPEG data URL, or "" to clear it. */
export function salvageSignatureDataUrl(value: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  const match = typeof value === "string" ? value.trim().match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\s]+)$/i) : null;
  if (!match) throw new SalvageAppraisalFieldError("The drawn signature must be a PNG or JPEG image.");
  const base64 = match[2].replace(/\s+/g, "");
  if (base64.length > SIGNATURE_MAX_BASE64_LENGTH) throw new SalvageAppraisalFieldError("The drawn signature is too large. Clear it and sign again.");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length) throw new SalvageAppraisalFieldError("The drawn signature is empty. Sign again.");
  const type = match[1].toLowerCase();
  const signature = type === "png" ? PNG_SIGNATURE : JPEG_SIGNATURE;
  if (!bytes.subarray(0, signature.length).equals(signature)) throw new SalvageAppraisalFieldError("The drawn signature must be a PNG or JPEG image.");
  return `data:image/${type};base64,${bytes.toString("base64")}`;
}

/** Normalize one report/unit field from SALVAGE_REPORT_APPRAISAL_FIELDS or SALVAGE_UNIT_APPRAISAL_FIELDS. */
export function normalizeSalvageAppraisalField(key: string, value: unknown): unknown {
  if (key === "report_number") return salvageReportNumber(value);
  if (key === "value_basis") return salvageValueBasis(value);
  if (key === "inspection_status") return salvageInspectionStatus(value);
  if (key === "appraiser_reserve") return salvageAppraisalMoney(key, value);
  if (key === "repair_summary") return salvageRepairSummary(value);
  if (key === "inspection_date") return salvageInspectionDate(value);
  if (PERCENT_FIELDS.has(key)) return salvageAppraisalPercent(key, value);
  if (key === "photo_captions") return salvagePhotoCaptions(value);
  if (key === "acv_worksheet") return salvageAcvWorksheet(value);
  return salvageAppraisalText(key, value);
}

function editableUnitFields(raw: Record<string, any>, photoCount: number): Record<string, any> {
  const unit: Record<string, any> = {};
  for (const key of UNIT_EDITABLE) {
    if (!own(raw, key) || raw[key] === undefined) continue;
    const value = raw[key];
    if (key === "research") unit.research = value === true;
    else if (key === "damage_marks") unit.damage_marks = normalizeSalvageDamageMarks(value, photoCount);
    else if (key === "value_basis") unit.value_basis = salvageValueBasis(value);
    else if (key === "inspection_status") unit.inspection_status = salvageInspectionStatus(value);
    else if (key === "repair_summary") unit.repair_summary = salvageRepairSummary(value);
    else if (PERCENT_FIELDS.has(key)) unit[key] = salvageAppraisalPercent(key, value);
    else if (key === "photo_captions") unit.photo_captions = salvagePhotoCaptions(value);
    else if (key === "acv_worksheet") unit.acv_worksheet = salvageAcvWorksheet(value);
    else if (["appraiser_reserve", "actual_cash_value", "replacement_cost"].includes(key)) unit[key] = salvageAppraisalMoney(key, value);
    else unit[key] = salvageAppraisalText(key, value);
  }
  return unit;
}

const UNIT_ID = /^u[a-z0-9-]{1,40}$/;

/**
 * Check a stored (server-written) units list: shapes and sizes only. Used for
 * snapshots the server itself built, which may carry photos and research.
 */
export function normalizeStoredSalvageUnits(value: unknown): Record<string, any>[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > SALVAGE_MAX_ADDITIONAL_UNITS) {
    throw new SalvageAppraisalFieldError(`A report can have at most ${SALVAGE_MAX_ADDITIONAL_UNITS + 1} units.`);
  }
  const ids = new Set<string>();
  return value.map((raw) => {
    if (!isObject(raw) || typeof raw.id !== "string" || !UNIT_ID.test(raw.id) || ids.has(raw.id)) throw new SalvageAppraisalFieldError("Invalid unit.");
    ids.add(raw.id);
    const imageUrls = Array.isArray(raw.imageUrls) ? raw.imageUrls : [];
    if (imageUrls.length > SALVAGE_MAX_UNIT_PHOTOS || imageUrls.some((url: unknown) => typeof url !== "string" || !/^https?:\/\//i.test(url) || url.length > 2000)) {
      throw new SalvageAppraisalFieldError("Invalid unit photos.");
    }
    const declared = Number.isInteger(raw.photo_count) && raw.photo_count >= 0 && raw.photo_count <= SALVAGE_MAX_UNIT_PHOTOS ? raw.photo_count as number : undefined;
    // Until the report job saves a new unit's photos, its loops point at the photos it declared.
    const unit: Record<string, any> = { id: raw.id, ...editableUnitFields(raw, Math.max(imageUrls.length, declared ?? 0)), imageUrls: [...imageUrls] };
    if (declared !== undefined) unit.photo_count = declared;
    for (const key of ["assessment", "assessment_inputs", "aiExtractedDetails"]) if (isObject(raw[key])) unit[key] = raw[key];
    // What the software drafted for this unit (salvageSoftwareDrafts.ts); server-written.
    if (isObject(raw.software_drafts)) unit.software_drafts = softwareDrafts(raw.software_drafts);
    if (typeof raw.analysis_warning === "string") unit.analysis_warning = raw.analysis_warning.slice(0, 4000);
    return unit;
  });
}

/**
 * Units sent with a new report: ids u2, u3 ... (stable, so a retried upload
 * has the same fingerprint), each unit's photo count (its photos follow unit
 * 1's in the upload, in unit order), and loops checked against that count.
 * Photos, research and any other server-owned field are dropped.
 */
export function createSalvageUnitsFromClient(value: unknown): Record<string, any>[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value) || value.length > SALVAGE_MAX_ADDITIONAL_UNITS) {
    throw new SalvageAppraisalFieldError(`A report can have at most ${SALVAGE_MAX_ADDITIONAL_UNITS + 1} units.`);
  }
  let total = 0;
  return value.map((raw, index) => {
    if (!isObject(raw)) throw new SalvageAppraisalFieldError("Invalid unit.");
    const photoCount = raw.photo_count === undefined ? 0 : Number(raw.photo_count);
    if (!Number.isInteger(photoCount) || photoCount < 0 || photoCount > SALVAGE_MAX_UNIT_PHOTOS) {
      throw new SalvageAppraisalFieldError(`Each unit can have at most ${SALVAGE_MAX_UNIT_PHOTOS} photos.`);
    }
    total += photoCount;
    if (total > SALVAGE_MAX_ADDITIONAL_UNIT_PHOTOS) throw new SalvageAppraisalFieldError(`Units 2 onward can have at most ${SALVAGE_MAX_ADDITIONAL_UNIT_PHOTOS} photos together.`);
    const unit: Record<string, any> = { id: `u${index + 2}`, ...editableUnitFields(raw, photoCount), photo_count: photoCount, imageUrls: [] as string[] };
    // Research runs for a unit with photos unless the appraiser turned it off.
    unit.research = photoCount > 0 && raw.research !== false;
    if (unit.damage_marks && !unit.damage_marks.length) delete unit.damage_marks;
    return unit;
  });
}

/**
 * A preview save: the browser's units in its order, each merged over the
 * saved unit with the same id (keeping that unit's photos and research). A
 * unit with no matching id is a new unit without photos (for example "Bin 4 -
 * no damage"); its loops are dropped since it has no photos.
 */
export function mergeSalvageUnitsFromClient(current: unknown, incoming: unknown): Record<string, any>[] {
  if (!Array.isArray(incoming)) throw new SalvageAppraisalFieldError("Invalid additional_units.");
  if (incoming.length > SALVAGE_MAX_ADDITIONAL_UNITS) throw new SalvageAppraisalFieldError(`A report can have at most ${SALVAGE_MAX_ADDITIONAL_UNITS + 1} units.`);
  const saved = new Map(normalizeStoredSalvageUnits(current).map((unit) => [unit.id, unit]));
  const used = new Set<string>();
  return incoming.map((raw) => {
    if (!isObject(raw)) throw new SalvageAppraisalFieldError("Invalid unit.");
    const existing = typeof raw.id === "string" && !used.has(raw.id) ? saved.get(raw.id) : undefined;
    if (existing) {
      used.add(existing.id);
      return refreshReviewedSalvageUnitIdentity({ ...existing, ...editableUnitFields(raw, existing.imageUrls.length) }, raw);
    }
    const { damage_marks: _ignored, ...rest } = raw;
    return { id: `u-${randomUUID().slice(0, 12)}`, ...editableUnitFields(rest, 0), imageUrls: [], research: false };
  });
}
