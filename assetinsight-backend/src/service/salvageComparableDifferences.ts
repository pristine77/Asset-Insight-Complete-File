/*
  The differences between a comparable and the subject that its price must be
  adjusted for (owner 2026-12-20, file 11111: "the adjustment of comparables
  should be in the marked area", the report's Adjustments column). The market
  search was asked to price differences while it searched and returned none, so
  the software now lists each difference itself and has it priced on its own
  (salvageResearchPipeline: priceComparableDifferences).
*/

export type SalvageDifferenceKey = "year" | "trim" | "drive" | "engine" | "usage";
export interface SalvageDifference { key: SalvageDifferenceKey; description: string }

/** What the subject is known to be: the research subject (publicSubject). */
export interface SalvageDifferenceSubject {
  year?: number | null;
  trim?: string | null;
  powertrain?: string | null;
  odometer?: number | null;
  odometerUnit?: string | null;
  vehicleSpecifications?: Record<string, unknown>;
}
export interface SalvageDifferenceComparable {
  title?: string | null;
  year?: number | null;
  trim?: string | null;
  powertrain?: string | null;
  odometer?: number | null;
  odometerUnit?: string | null;
  adjustments?: { description?: string | null }[];
}

const DRIVE_WORDS = /\b(?:awd|fwd|rwd|4wd|2wd|4x4|4x2|all[- ]wheel(?: drive)?|front[- ]wheel(?: drive)?|rear[- ]wheel(?: drive)?|four[- ]wheel(?: drive)?|two[- ]wheel(?: drive)?)\b/gi;
const words = (value: unknown) => String(value ?? "").toLowerCase();

/** The drive a text names: AWD, 4WD, FWD, RWD or 2WD (front or rear, unknown which). */
export function salvageDriveOf(...texts: unknown[]): "AWD" | "4WD" | "FWD" | "RWD" | "2WD" | null {
  for (const text of texts) {
    const value = words(text);
    if (/\bawd\b|all[- ]wheel/.test(value)) return "AWD";
    if (/\b4wd\b|\b4x4\b|four[- ]wheel/.test(value)) return "4WD";
    if (/\bfwd\b|front[- ]wheel/.test(value)) return "FWD";
    if (/\brwd\b|rear[- ]wheel/.test(value)) return "RWD";
    if (/\b2wd\b|\b4x2\b|two[- ]wheel/.test(value)) return "2WD";
  }
  return null;
}
const sameDrive = (a: string, b: string) => a === b || (a === "2WD" && (b === "FWD" || b === "RWD")) || (b === "2WD" && (a === "FWD" || a === "RWD"));

/** A trim without its drive words, so "SE FWD" and "SE" are the same trim. */
export function salvageTrimKey(trim: unknown): string {
  return words(trim).replace(DRIVE_WORDS, " ").replace(/[^a-z0-9]+/g, " ").trim();
}
const trimLabel = (trim: unknown) => String(trim ?? "").replace(DRIVE_WORDS, " ").replace(/\s+/g, " ").replace(/^[\s/,-]+|[\s/,-]+$/g, "");

/** The engine size a text names, as "1.5L". */
export function salvageEngineSize(...texts: unknown[]): string | null {
  for (const text of texts) {
    const match = words(text).match(/\b(\d{1,2}(?:\.\d)?)\s*-?\s*(?:l|litre|liter)\b/);
    if (match) { const litres = Number(match[1]); if (litres > 0.5 && litres < 20) return `${litres.toFixed(1)}L`; }
  }
  return null;
}

const KM_PER_MILE = 1.609344;
function usageOf(odometer: unknown, unit: unknown): { value: number; unit: "km" | "hr" } | null {
  if (typeof odometer !== "number" || !Number.isFinite(odometer) || odometer <= 0) return null;
  const u = words(unit);
  if (u === "hr" || u === "hours") return { value: odometer, unit: "hr" };
  if (u === "mi" || u === "miles") return { value: odometer * KM_PER_MILE, unit: "km" };
  return u === "km" || !u ? { value: odometer, unit: "km" } : null;
}

/** Each difference between the comparable and the subject that changes what it is worth. */
export function salvageComparableDifferences(subject: SalvageDifferenceSubject, comparable: SalvageDifferenceComparable): SalvageDifference[] {
  const specs = subject.vehicleSpecifications || {};
  const found: SalvageDifference[] = [];
  if (subject.year && comparable.year && subject.year !== comparable.year) {
    found.push({ key: "year", description: `Model year: ${comparable.year} to ${subject.year}` });
  }
  const subjectTrim = salvageTrimKey(subject.trim), comparableTrim = salvageTrimKey(comparable.trim);
  if (subjectTrim && comparableTrim && subjectTrim !== comparableTrim) {
    found.push({ key: "trim", description: `Trim: ${trimLabel(comparable.trim)} to ${trimLabel(subject.trim)}` });
  }
  const subjectDrive = salvageDriveOf(specs.driveType, subject.trim, subject.powertrain);
  const comparableDrive = salvageDriveOf(comparable.trim, comparable.powertrain, comparable.title);
  if (subjectDrive && comparableDrive && !sameDrive(subjectDrive, comparableDrive)) {
    found.push({ key: "drive", description: `Drive: ${comparableDrive} to ${subjectDrive}` });
  }
  const subjectEngine = salvageEngineSize(specs.engineDisplacement, subject.powertrain, specs.engineModel);
  const comparableEngine = salvageEngineSize(comparable.powertrain, comparable.trim, comparable.title);
  if (subjectEngine && comparableEngine && subjectEngine !== comparableEngine) {
    found.push({ key: "engine", description: `Engine: ${comparableEngine} to ${subjectEngine}` });
  }
  const subjectUsage = usageOf(subject.odometer, subject.odometerUnit), comparableUsage = usageOf(comparable.odometer, comparable.odometerUnit);
  if (subjectUsage && comparableUsage && subjectUsage.unit === comparableUsage.unit) {
    const gap = comparableUsage.value - subjectUsage.value;
    const threshold = subjectUsage.unit === "hr" ? Math.max(100, subjectUsage.value * 0.05) : Math.max(5000, subjectUsage.value * 0.05);
    if (Math.abs(gap) >= threshold) {
      const amount = Math.round(Math.abs(gap) / (subjectUsage.unit === "hr" ? 10 : 1000)) * (subjectUsage.unit === "hr" ? 10 : 1000);
      found.push({ key: "usage", description: `${subjectUsage.unit === "hr" ? "Hours" : "Mileage"}: ${amount.toLocaleString("en-CA")} ${subjectUsage.unit} ${gap > 0 ? "more" : "less"}` });
    }
  }
  return found;
}

const COVERS: Record<SalvageDifferenceKey, RegExp> = {
  year: /\byear\b|\bage\b/,
  trim: /\btrim\b|equipment|option|package/,
  drive: /\b(?:awd|fwd|rwd|4wd|2wd|4x4|4x2)\b|all[- ]wheel|front[- ]wheel|rear[- ]wheel|four[- ]wheel|\bdrive\b/,
  engine: /engine|displacement|\b\d\.\d\s*l\b/,
  usage: /mileage|odometer|kilomet|\bkm\b|\bmiles?\b|\bhours?\b/,
};
/** The differences no adjustment of the comparable already prices. */
export function salvageUnpricedDifferences(subject: SalvageDifferenceSubject, comparable: SalvageDifferenceComparable): SalvageDifference[] {
  const priced = (comparable.adjustments || []).map((adjustment) => words(adjustment?.description));
  return salvageComparableDifferences(subject, comparable).filter((difference) => !priced.some((text) => COVERS[difference.key].test(text)));
}
