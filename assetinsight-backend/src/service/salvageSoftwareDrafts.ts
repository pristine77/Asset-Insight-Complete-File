import { SALVAGE_MAX_PHOTOS } from "../utils/salvagePhotoLimits.js";
/**
 * Report sections the software drafts for the appraiser to edit (owner,
 * 2026-12-05: "Any section that the software can build and user can edit?" -
 * "Build all. Then user can edit and regenerate"): photo captions, estimate
 * notes, the appraiser's comments and the repair tax rate, beside the repair
 * lines' own estimate marks (salvageAssessment.ts).
 *
 * A draft only fills a field that is blank, or that still holds the software's
 * earlier draft (so "Research again" refreshes it). Anything the appraiser
 * typed stays. `software_drafts` remembers each drafted value; the preview tags
 * a field while it still equals its draft.
 */

type Json = Record<string, any>;
export type SalvageSoftwareDrafts = Partial<Record<SalvageDraftField, string | number | string[]>>;

/** The report's own drafted fields (unit 1 keeps its unit fields at the top level too). */
export const SALVAGE_REPORT_DRAFT_FIELDS = ["appraiser_comments"] as const;
/** Each unit's drafted fields. */
export const SALVAGE_UNIT_DRAFT_FIELDS = ["photo_captions", "repair_notes", "tax_rate"] as const;
type SalvageDraftField = typeof SALVAGE_REPORT_DRAFT_FIELDS[number] | typeof SALVAGE_UNIT_DRAFT_FIELDS[number];
const LIMITS: Record<SalvageDraftField, number> = { appraiser_comments: 4000, repair_notes: 4000, photo_captions: 300, tax_rate: 0 };

/**
 * Sales tax on repairs by province or territory, in percent: GST or HST plus any
 * provincial sales tax (QST in Quebec, RST in Manitoba). Rates in force in 2026;
 * Nova Scotia's HST has been 14% since 1 April 2025.
 */
export const SALVAGE_REPAIR_TAX_RATES: Readonly<Record<string, number>> = {
  AB: 5, BC: 12, MB: 12, NB: 15, NL: 15, NS: 14, NT: 5, NU: 5, ON: 13, PE: 15, QC: 14.975, SK: 11, YT: 5,
};
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const fields = [...SALVAGE_REPORT_DRAFT_FIELDS, ...SALVAGE_UNIT_DRAFT_FIELDS] as const;

function draftValue(field: SalvageDraftField, value: unknown): string | number | string[] | undefined {
  if (field === "tax_rate") return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
  if (field === "photo_captions") {
    if (!Array.isArray(value)) return undefined;
    const captions = value.slice(0, SALVAGE_MAX_PHOTOS).map((caption) => typeof caption === "string" ? caption.replace(/\s+/g, " ").trim().slice(0, LIMITS.photo_captions) : "");
    while (captions.length && !captions[captions.length - 1]) captions.pop();
    return captions.length ? captions : undefined;
  }
  return typeof value === "string" && value.trim() ? value.trim().slice(0, LIMITS[field]) : undefined;
}

/** Allowlisted, size-bounded drafts (stored values are re-read through this). */
export function softwareDrafts(value: unknown): SalvageSoftwareDrafts {
  const source = isObject(value) ? value : {};
  const result: SalvageSoftwareDrafts = {};
  for (const field of fields) {
    const draft = draftValue(field, source[field]);
    if (draft !== undefined) result[field] = draft;
  }
  return result;
}

function comparable(field: SalvageDraftField, value: unknown): string {
  if (field === "photo_captions") return JSON.stringify(draftValue(field, value) ?? []);
  if (field === "tax_rate") return value === null || value === undefined || value === "" ? "" : String(Number(value));
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}
const blank = (field: SalvageDraftField, value: unknown) => comparable(field, value) === comparable(field, undefined);
/** Whether a field's current value is still the given draft. */
export function salvageFieldIsDraft(field: SalvageDraftField, current: unknown, draft: unknown): boolean {
  return draft !== undefined && !blank(field, draft) && comparable(field, current) === comparable(field, draft);
}

/**
 * Fill `record`'s blank or still-drafted fields from `drafted`, and record which
 * fields now hold a software draft. `record.software_drafts` holds the earlier drafts.
 */
export function applySalvageSoftwareDrafts(record: Json, drafted: unknown, draftFields: readonly SalvageDraftField[]): Json {
  const result: Json = { ...record };
  const previous = softwareDrafts(record.software_drafts);
  const next = softwareDrafts(drafted);
  const kept: SalvageSoftwareDrafts = {};
  for (const field of draftFields) {
    const value = next[field];
    if (value !== undefined && (blank(field, result[field]) || salvageFieldIsDraft(field, result[field], previous[field]))) result[field] = structuredClone(value);
    if (salvageFieldIsDraft(field, result[field], value)) kept[field] = structuredClone(value);
    else if (salvageFieldIsDraft(field, result[field], previous[field])) kept[field] = previous[field];
  }
  // Drafts of fields outside this pass (another unit's or the report's) stay as they were.
  for (const field of fields) if (!draftFields.includes(field) && previous[field] !== undefined) kept[field] = previous[field];
  if (Object.keys(kept).length) result.software_drafts = kept; else delete result.software_drafts;
  return result;
}
