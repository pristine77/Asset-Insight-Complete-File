import { isSalvageAssessmentV2, normalizeSalvageAssessmentInputs, projectSalvageAssessmentLegacyFields, refreshSalvageAssessment } from "./salvageAssessment.js";
import { SALVAGE_NOT_INSPECTED_STOLEN, salvageNotInspected } from "./salvageInspectionStatus.js";
import { applySalvageSoftwareDrafts, SALVAGE_UNIT_DRAFT_FIELDS } from "./salvageSoftwareDrafts.js";

/**
 * Units 2 onward in the Salvage report job (owner, 2026-11-01: one report
 * covers several units, each with its own research). Each researched unit
 * runs the same Canadian market research as unit 1, on its own photos and
 * loops, in the claim's market (province, city, date and loss type come from
 * the report).
 */

type Json = Record<string, any>;
const isObject = (value: unknown): value is Json => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const own = (value: Json, key: string) => Object.prototype.hasOwnProperty.call(value, key);

/**
 * Additional units use their reviewed scalar fields as the editable identity.
 * Recalculate the current assessment inputs, preserving its researched baseline,
 * evidence and provenance. Client-supplied assessment objects never enter here.
 */
export function refreshReviewedSalvageUnitIdentity(unit: Json, supplied: Json = unit): Json {
  if (!isSalvageAssessmentV2(unit.assessment)) return unit;
  const assessment = unit.assessment;
  let inputs: Json = { ...(isObject(unit.assessment_inputs) ? unit.assessment_inputs : assessment.inputs) };
  const overrides: Json = { ...(inputs.vehicleOverrides || {}) };
  let changed = false;
  const aliases: Record<string, string> = { year: "year", make: "make", item_model: "model", vin: "vin", item_condition: "condition", damage_description: "damageDescription" };
  for (const [alias, key] of Object.entries(aliases)) {
    if (!own(supplied, alias)) continue;
    const next = normalizeSalvageAssessmentInputs({ ...inputs, [key]: unit[alias] });
    const previous = normalizeSalvageAssessmentInputs(inputs);
    if (JSON.stringify(next[key as keyof typeof next]) === JSON.stringify(previous[key as keyof typeof previous])) continue;
    inputs[key] = unit[alias];
    if (["year", "make", "model", "vin"].includes(key)) overrides[key] = text(unit[alias]) || null;
    changed = true;
  }
  if (own(supplied, "item_type") && assessment.vehicleDetails?.schemaVersion === 1) {
    const previous = assessment.vehicleDetails?.fields.find((field) => field.key === "bodyType")?.value;
    if (text(unit.item_type) !== text(previous)) {
      overrides.bodyType = text(unit.item_type) || null;
      changed = true;
    }
  }
  // "Not inspected (stolen)" is the unit's own field; its assessment follows it.
  const notInspected = salvageNotInspected(unit.inspection_status);
  const inspectionChanged = notInspected !== salvageNotInspected(inputs.inspectionStatus);
  if (!changed && !inspectionChanged) return unit;
  if (notInspected) inputs.inspectionStatus = SALVAGE_NOT_INSPECTED_STOLEN; else delete inputs.inspectionStatus;
  if (changed) inputs = { ...inputs, vehicleOverrides: overrides };
  const refreshed = refreshSalvageAssessment(assessment, inputs);
  return { ...unit, assessment: refreshed, assessment_inputs: refreshed.inputs };
}

const VEHICLE_KEYS = ["year", "make", "model", "trim", "powertrain", "vin", "odometer", "odometerUnit"] as const;
/** The unit's own boxes that repeat an assessment input. */
const UNIT_ALIASES: Record<string, string> = { year: "year", make: "make", model: "item_model", vin: "vin", condition: "item_condition", damageDescription: "damage_description" };

/**
 * The Research tab of units 2 on (owner 2026-12-23: "a Research tab for Unit 2").
 * `saved` is the unit as stored, `unit` the same unit after the edits to its own
 * boxes, `sent` the assessment inputs the browser returned (validated by the
 * caller). Only the inputs that differ from the saved ones are applied, so an
 * untouched Research tab never undoes a box edited beside it. As on unit 1, the
 * figures are worked out again here and the evidence stays the server's.
 */
export function applySalvageUnitResearchEdits(saved: Json, unit: Json, sent: Json): Json {
  if (!isSalvageAssessmentV2(saved.assessment) || !isSalvageAssessmentV2(unit.assessment)) return unit;
  const inputsOf = (value: Json): Json => isObject(value.assessment_inputs) ? value.assessment_inputs : value.assessment.inputs;
  const before = inputsOf(saved);
  const merged: Json = { ...before, ...sent };
  for (const nested of ["sellerCosts", "overrides", "vehicleOverrides"]) {
    if (isObject(sent[nested])) merged[nested] = { ...before[nested], ...sent[nested] };
  }
  const previous = normalizeSalvageAssessmentInputs(before) as Json, next = normalizeSalvageAssessmentInputs(merged) as Json;
  const differs = (key: string) => JSON.stringify(next[key]) !== JSON.stringify(previous[key]);
  // The inspection choice is the unit's own field (refreshReviewedSalvageUnitIdentity).
  const changed = [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter((key) => key !== "inspectionStatus" && own(sent, key) && differs(key));
  if (!changed.length) return unit;
  const inputs: Json = { ...inputsOf(unit) };
  for (const key of changed) {
    if (key === "vehicleOverrides") continue;
    if (next[key] === undefined) delete inputs[key]; else inputs[key] = next[key];
  }
  // What changed among the vehicle's details becomes the appraiser's own entry.
  const overrides: Json = { ...inputs.vehicleOverrides };
  const sentOverrides: Json = next.vehicleOverrides || {}, savedOverrides: Json = previous.vehicleOverrides || {};
  const overridden = new Set([...Object.keys(sentOverrides), ...Object.keys(savedOverrides)]
    .filter((key) => JSON.stringify(sentOverrides[key]) !== JSON.stringify(savedOverrides[key])));
  for (const key of overridden) if (own(sentOverrides, key)) overrides[key] = sentOverrides[key]; else delete overrides[key];
  if (saved.assessment.vehicleDetails?.schemaVersion === 1) {
    for (const key of VEHICLE_KEYS) if (changed.includes(key) && !overridden.has(key)) overrides[key] = next[key] === null ? null : String(next[key]);
  }
  if (Object.keys(overrides).length || inputs.vehicleOverrides) inputs.vehicleOverrides = overrides;
  const refreshed = refreshSalvageAssessment(unit.assessment, inputs);
  const result: Json = { ...unit, assessment: refreshed, assessment_inputs: refreshed.inputs };
  for (const [key, alias] of Object.entries(UNIT_ALIASES)) {
    if (changed.includes(key) || overridden.has(key)) result[alias] = text((refreshed.inputs as Json)[key]);
  }
  // The type follows the body type; otherwise the next save would put the old one back.
  if (overridden.has("bodyType") && text(sentOverrides.bodyType)) result.item_type = text(sentOverrides.bodyType);
  return result;
}

/** The claim's market context, shared by every unit. */
const SHARED_CONTEXT = ["province", "market", "effectiveDate", "lossType", "brandProvince"] as const;

/** What the research pipeline reads for one unit. */
export function salvageUnitResearchSnapshot(facts: Json, unit: Json): Json {
  unit = refreshReviewedSalvageUnitIdentity(unit);
  const reportInputs = isObject(facts.assessment_inputs) ? facts.assessment_inputs : {};
  const context = Object.fromEntries(SHARED_CONTEXT.filter((key) => reportInputs[key] !== undefined).map((key) => [key, reportInputs[key]]));
  // A unit already researched keeps its own saved inputs (and appraiser edits).
  const canonical = isSalvageAssessmentV2(unit.assessment);
  return {
    year: unit.year, make: unit.make, item_model: unit.item_model, vin: unit.vin, item_type: unit.item_type,
    item_condition: unit.item_condition, damage_description: unit.damage_description,
    reported_loss_type: facts.reported_loss_type, language: facts.language, currency: "CAD",
    ...(salvageNotInspected(unit.inspection_status) ? { inspection_status: SALVAGE_NOT_INSPECTED_STOLEN } : {}),
    ...(canonical ? { assessment: unit.assessment } : {}),
    assessment_inputs: canonical
      ? { ...(isObject(unit.assessment_inputs) ? unit.assessment_inputs : unit.assessment.inputs), ...context }
      : { ...context, condition: text(unit.item_condition) || null, damageDescription: text(unit.damage_description) || null },
  };
}

/**
 * A unit after its research: the assessment and its inputs are saved on the
 * unit; identity the appraiser left blank is filled from what the research
 * read in the photos. The appraiser's own entries are never replaced.
 */
export function mergeSalvageUnitResearch(unit: Json, result: Json): Json {
  const merged: Json = { ...unit };
  if (isSalvageAssessmentV2(result.assessment)) {
    merged.assessment = result.assessment;
    merged.assessment_inputs = isObject(result.assessment_inputs) ? result.assessment_inputs : result.assessment.inputs;
    const projected = projectSalvageAssessmentLegacyFields(result.assessment) as Json;
    for (const key of ["year", "make", "item_model", "vin", "item_condition", "damage_description"]) {
      if (!text(merged[key]) && text(projected[key])) merged[key] = text(projected[key]);
    }
  }
  if (typeof result.analysis_warning === "string" && result.analysis_warning) merged.analysis_warning = result.analysis_warning.slice(0, 4000);
  // Captions, estimate notes and tax rate the appraiser left blank (salvageSoftwareDrafts.ts).
  return applySalvageSoftwareDrafts(merged, result.software_drafts, SALVAGE_UNIT_DRAFT_FIELDS);
}

const same = (a: unknown, b: unknown) => Boolean(text(a)) && text(a).toLowerCase() === text(b).toLowerCase();

/**
 * The appraiser profile printed in a report (owner, 2026-11-01: signature
 * block and CV from a profile set once). The report owner's signature and CV
 * are attached only when the report names that person as its appraiser (by
 * email or name), so a report written for someone else is never signed with
 * the owner's signature. Name and contact details always come from the report.
 */
export function salvageAppraiserProfileFor(report: Json, owner: Json | null): Json {
  const profile = isObject(owner?.appraiserProfile) ? owner!.appraiserProfile : {};
  const isOwner = Boolean(owner) && (
    [owner!.email, owner!.contactEmail].some((email) => same(email, report.appraiser_email))
    || [owner!.name, owner!.username].some((name) => same(name, report.appraiser_name)));
  return {
    name: text(report.appraiser_name) || (isOwner ? text(owner!.name) || text(owner!.username) : ""),
    phone: text(report.appraiser_phone) || (isOwner ? text(owner!.contactPhone) : ""),
    email: text(report.appraiser_email) || (isOwner ? text(owner!.contactEmail) || text(owner!.email) : ""),
    ...(isOwner ? {
      designation: text(profile.designation), title: text(profile.title),
      ...(text(profile.signatureUrl) ? { signatureUrl: text(profile.signatureUrl) } : {}),
      ...(text(profile.cvPdfUrl) ? { cvUrl: text(profile.cvPdfUrl) } : {}),
    } : {}),
  };
}
