// Transport-only copy of backend src/service/salvageAssessment.ts, schema v2.
// Keep the exported type block synchronized across independently deployed repositories.
// Do not reproduce valuation arithmetic or provider verification in clients.
/** Read-only uploaded-photo evidence. Only vehicleOverrides is owner-editable. */
export interface SalvageVehicleFieldSchema {
  key: string;
  label: string;
  type: "text" | "number" | "select" | "checkbox";
  options: string[];
  required: boolean;
  source: "standard" | "workbook";
}
export type SalvageVehicleOverrides = Record<string, string | null>;
export interface SalvageVehiclePhotoEvidence {
  photoId: string;
  rawValue: string | null;
  value: string | null;
  evidence: string;
  accepted: boolean;
  rejectionReason: string | null;
}
export interface SalvageVehicleField extends SalvageVehicleFieldSchema {
  value: string | null;
  status: "observed" | "unknown" | "conflict" | "manual" | "decoded";
  evidence: SalvageVehiclePhotoEvidence[];
  manualOverride: { value: string | null; source: "manual" | "supplied" } | null;
}
export interface SalvageVehicleDetails {
  schemaVersion: 1;
  category: string | null;
  fields: SalvageVehicleField[];
  warnings: string[];
}
/** Filled from the subject's VIN by the public NHTSA vPIC decoder (backend salvageVinDecode.ts). */
export interface SalvageVinDecode {
  vin: string;
  source: "NHTSA vPIC";
  decodedAt: string;
  url: string;
  values: Record<string, string>;
}

/** Server-owned, auditable assessment. Legacy snapshots without this object stay legacy. */
export const SALVAGE_ASSESSMENT_VERSION = 2 as const;

/*
  Usage is a distance (km, mi) for vehicles and an hour-meter reading (hr) for
  equipment such as tractors (owner 2026-12-11: every Salvage report so far was
  farm equipment and read "Unavailable", because only km or mi was accepted).
  Hours and distance measure different things and are never converted into
  each other.
*/
export type SalvageUsageUnit = "km" | "mi" | "hr";
export type SalvageBasket = "pre_loss" | "as_is";
export type SalvagePriceBasis = "sold" | "asking" | "reserve" | "current_bid" | "unknown";
export interface SalvageReference {
  id: string;
  kind: "web" | "appraiser" | "photo";
  url: string | null;
  title: string;
  publisher: string | null;
  accessedAt: string | null;
  /** Saved source text, not an AI assertion that the URL was consulted. */
  excerpt: string;
  photoIds: string[];
}
export interface SalvageFieldEvidence { referenceId: string; quote: string }
export interface SalvageAdjustment {
  description: string;
  amount: number | null;
  referenceIds: string[];
  appraiserReason: string | null;
  /** Priced by the research, not the appraiser (owner 2026-12-19: "do auto adjustment"). */
  estimate?: SalvageLineEstimate;
}
export interface SalvageComparableEvidence {
  id: string;
  basket: SalvageBasket;
  title: string;
  url: string | null;
  sourceName: string | null;
  listingId: string | null;
  vin: string | null;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  powertrain: string | null;
  odometer: number | null;
  odometerUnit: SalvageUsageUnit | null;
  condition: string | null;
  brand: string | null;
  location: string | null;
  province: string | null;
  country: string | null;
  eventDate: string | null;
  price: number | null;
  currency: string | null;
  priceBasis: SalvagePriceBasis;
  verification: "verified" | "unverified" | "appraiser_supplied";
  evidence: Record<string, SalvageFieldEvidence>;
  referenceIds: string[];
  adjustments: SalvageAdjustment[];
  fx: { cadPerUnit: number; date: string; referenceId: string } | null;
  appraiserReason: string | null;
  photoIds: string[];
  eligible: boolean;
  selected: boolean;
  exclusionReasons: string[];
  /**
   * May count toward the value although not fully checked (owner 2026-12-19,
   * EVERY REPORT HAS COMPARABLES in evaluateCandidate). Absent on older saves.
   */
  usable?: boolean;
  /** The page showed no currency, so the price was taken as the report's (CAD). */
  currencyAssumed?: boolean;
  /** What the final research review said about this listing. */
  reviewConcerns?: string[];
  /** The research's own adjustments, kept while the appraiser's edit replaces them. */
  softwareAdjustments?: SalvageAdjustment[];
  adjustedPrice: number | null;
  ageDays: number | null;
}
export interface SalvagePhotoFinding {
  photoId: string;
  status: "analyzed" | "not_analyzed";
  /** The software's draft caption for the report's photo page (owner, 2026-12-05). */
  caption?: string;
  observations: string[];
  facts: { field: string; value: string | null; evidence: string; source: "observed" | "supplied" }[];
  uncertainties: string[];
}
export interface SalvageCostInput {
  description: string;
  amount: number | null;
  referenceIds: string[];
  appraiserReason: string | null;
  /** Set only on a calculated seller cost that came from the software estimate. */
  estimate?: SalvageLineEstimate;
}
/**
 * "software": the line's quantity or hours are the software's estimate from the
 * photos (owner, 2026-12-05: "auto generated by software, then user can edit").
 * The preview tags it and the report marks it until the appraiser edits or checks it.
 */
export type SalvageLineEstimate = "software";
export interface SalvageRepairItem {
  description: string;
  quantity: number | null;
  unitPrice: number | null;
  referenceIds: string[];
  appraiserReason: string | null;
  estimate?: SalvageLineEstimate;
}
export interface SalvageLabourItem {
  description: string;
  hours: number | null;
  /** Null uses the report's labour rate (inputs.labourRate). */
  rate: number | null;
  referenceIds: string[];
  appraiserReason: string | null;
  estimate?: SalvageLineEstimate;
}
export interface SalvageAssessmentInputs {
  /** Explicit appraiser corrections, kept separate from immutable photo evidence. */
  vehicleOverrides?: SalvageVehicleOverrides;
  year: number | null;
  make: string | null;
  model: string | null;
  trim: string | null;
  powertrain: string | null;
  vin: string | null;
  odometer: number | null;
  odometerUnit: SalvageUsageUnit | null;
  province: string | null;
  market: string | null;
  effectiveDate: string | null;
  lossType: string | null;
  condition: string | null;
  damageDescription: string | null;
  documentedBrand: string | null;
  brandProvince: string | null;
  brandEvidenceRef: string | null;
  currency: "CAD";
  repairItems: SalvageRepairItem[];
  labourItems: SalvageLabourItem[];
  /** The appraiser's hourly labour rate (CAD), for labour lines without their own rate. */
  labourRate: number | null;
  charges: SalvageCostInput[];
  /** Null means not established. Explicit, documented zero is valid. */
  sellerCosts: { fees: SalvageCostInput | null; transport: SalvageCostInput | null;
    storage: SalvageCostInput | null; disposal: SalvageCostInput | null };
  suppliedComparables: SalvageComparableEvidence[];
  suppliedReferences: SalvageReference[];
  overrides: { preLoss: SalvageCostInput | null; asIs: SalvageCostInput | null };
  /**
   * The appraiser's own adjustments for a comparable the research found, by its
   * id (owner 2026-12-19: "Can the adjusted be editable?"). They replace that
   * listing's software adjustments; deleting the entry restores them.
   */
  comparableAdjustments?: Record<string, SalvageAdjustment[]>;
  /** "Not inspected (stolen)" (owner 2026-12-23): present only for a unit nobody could inspect. */
  inspectionStatus?: "not_inspected_stolen";
}
/*
  A Salvage report always comes out full (owner, 2026-12-12: "when stuff like
  this is missing it should still be able to do a full report with a low
  confidence level"). Missing evidence lowers the confidence and is labelled; it
  no longer leaves a value or cost "Unavailable":
  - limited_evidence: one or two eligible comparables (three give supported or
    provisional), Low confidence;
  - software_estimate: no comparable qualified, so the software's estimated
    range is used, Low confidence;
  - insufficient_evidence: not even an estimate was produced (the research
    stopped early, or a report researched before this change).
  Blank labour rates and seller costs use the software's estimates the same way;
  anything the appraiser enters wins.
*/
export type SalvageConfidenceLevel = "High" | "Medium" | "Low";
export interface SalvageConfidence { level: SalvageConfidenceLevel; reasons: string[] }
export interface SalvageEstimatedAmount { amount: number; rationale: string }
export interface SalvageEstimatedValue { amount: number; low: number; high: number; rationale: string }
export interface SalvageSoftwareEstimates {
  generatedAt: string;
  preLoss: SalvageEstimatedValue | null;
  asIs: SalvageEstimatedValue | null;
  labourRate: SalvageEstimatedAmount | null;
  sellerCosts: { fees: SalvageEstimatedAmount | null; transport: SalvageEstimatedAmount | null;
    storage: SalvageEstimatedAmount | null; disposal: SalvageEstimatedAmount | null };
}
export interface SalvageValueConclusion {
  amount: number | null;
  low: number | null;
  high: number | null;
  currency: "CAD";
  priceBasis: "sold" | "asking" | null;
  status: "supported" | "provisional" | "limited_evidence" | "software_estimate" | "insufficient_evidence" | "appraiser_override";
  comparableIds: string[];
  method: string;
  referenceIds: string[];
}
export interface SalvageLimitation {
  code: string;
  message: string;
  severity: "warning" | "critical";
  acknowledgementRequired: boolean;
}
export interface SalvageAssessmentV2 {
  schemaVersion: 2;
  generatedAt: string;
  inputs: SalvageAssessmentInputs;
  /** Inputs at the paid research run: never rewritten by preview edits. */
  researchedInputs: SalvageAssessmentInputs;
  stale: boolean;
  photoFindings: SalvagePhotoFinding[];
  /** Absent for legacy reports until explicitly researched again. */
  vehicleDetails?: SalvageVehicleDetails;
  candidates: SalvageComparableEvidence[];
  comparables: SalvageComparableEvidence[];
  references: SalvageReference[];
  valuations: { preLoss: SalvageValueConclusion; asIs: SalvageValueConclusion };
  repairs: {
    parts: (SalvageRepairItem & { total: number | null })[];
    /** rateEstimated: the line used the software's labour rate (no rate was entered). */
    labour: (SalvageLabourItem & { total: number | null; rateEstimated?: boolean })[];
    charges: SalvageCostInput[];
    partsTotal: number | null; labourTotal: number | null; chargesTotal: number | null;
    knownSubtotal: number; total: number | null; status: "complete" | "incomplete";
  };
  netRecovery: { gross: number | null; deductions: SalvageAssessmentInputs["sellerCosts"];
    knownDeductions: number; total: number | null; status: "complete" | "incomplete"; formula: string };
  limitations: SalvageLimitation[];
  research: Record<string, unknown>;
  /** Absent on reports researched before 2026-12-12. */
  confidence?: SalvageConfidence;
  softwareEstimates?: SalvageSoftwareEstimates;
  vinDecode?: SalvageVinDecode;
}

/** A structural display guard; the backend alone verifies/calculates this object. */
export function isSalvageAssessmentV2(value: unknown): value is SalvageAssessmentV2 {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  const isObject = (v: unknown) => v !== null && typeof v === "object" && !Array.isArray(v);
  return row.schemaVersion === 2 && typeof row.generatedAt === "string" && typeof row.stale === "boolean"
    && isObject(row.inputs) && isObject(row.valuations) && isObject(row.repairs) && isObject(row.netRecovery)
    && [row.photoFindings, row.candidates, row.comparables, row.references, row.limitations].every(Array.isArray);
}
export function formatAssessmentMoney(value: unknown, language = "en", currency = "CAD"): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return language === "fr" ? "Indisponible" : language === "es" ? "No disponible" : "Unavailable";
  const locale = language === "fr" ? "fr-CA" : language === "es" ? "es-CA" : "en-CA";
  const code = /^[A-Z]{3}$/.test(currency) ? currency : "CAD";
  return new Intl.NumberFormat(locale, { style: "currency", currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
}
export function salvageRequiredAcknowledgements(assessment: SalvageAssessmentV2): SalvageLimitation[] {
  return assessment.limitations.filter((item) => item && item.acknowledgementRequired === true);
}
