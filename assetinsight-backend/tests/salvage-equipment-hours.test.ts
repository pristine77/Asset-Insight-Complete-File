/**
 * Salvage valuation for equipment measured in hours (owner 2026-12-11).
 * Every Salvage report so far was farm equipment (for example a 2013 McCormick
 * TTX190 tractor) and read "Unavailable": usage could only be km or mi, and an
 * unknown subject reading rejected every comparable. Comparables may be up to
 * four model years older or newer ("if asset is 2022, comparable should look
 * for 2022 to 2018 ... add newer model too").
 */
import { describe, expect, it } from "vitest";
import {
  buildSalvageAssessment, normalizeSalvageAssessmentInputs, salvageUsageUnit, validateSalvageAssessmentInputs,
} from "../src/service/salvageAssessment.js";
import { localizedSalvageSystemMessage } from "../src/service/salvageReportLanguage.js";
import { getSalvageVehicleFieldSchema, normalizeSalvageVehicleOverrides } from "../src/service/salvageVehicleDetails.js";

const tractor = {
  year: 2013, make: "McCormick", model: "TTX190", trim: null, odometer: 6000, odometerUnit: "hr",
  province: "SK", market: "Moosomin", effectiveDate: "2026-09-26", vin: null,
  condition: "Poor", damageDescription: "Frame broken on both sides, collision damage",
};

function listing(index: number, changes: Record<string, unknown> = {}) {
  const id = `ref-${index}`;
  const data: Record<string, any> = {
    id: `tractor-${index}`, basket: "as_is", title: `McCormick TTX190 ${index}`, url: `https://auctions.example.ca/lots/${index}`,
    sourceName: "Fixture auctions", listingId: String(index), vin: null, year: 2013, make: "McCormick", model: "TTX190",
    trim: null, powertrain: null, odometer: 5800 + index, odometerUnit: "hr", condition: "Collision damage", brand: null,
    location: "Regina", province: "SK", country: "CA", eventDate: "2026-08-31", price: 30000 + index * 1000,
    currency: "CAD", priceBasis: "sold", verification: "verified", referenceIds: [id], adjustments: [], evidence: {},
    ...changes,
  };
  const usage = data.odometer === null ? "" : ` ${data.odometer} ${changes.quotedUnit ?? (data.odometerUnit === "hr" ? "hours" : data.odometerUnit)}.`;
  const quote = `${data.year} ${data.make} ${data.model} ${data.condition} in ${data.location}.${usage} Sold CAD ${data.price} on ${data.eventDate}.`;
  for (const field of ["year", "make", "model", "condition", "location", "price", "currency", "priceBasis", "eventDate", ...(data.odometer === null ? [] : ["odometer"])]) {
    data.evidence[field] = { referenceId: id, quote };
  }
  const ref = { id, kind: "web", url: data.url, title: data.title, publisher: "Fixture auctions", accessedAt: "2026-09-26", excerpt: quote, photoIds: [] };
  return { data, ref };
}

const assess = (inputs: Record<string, unknown>, items: ReturnType<typeof listing>[]) => buildSalvageAssessment({
  inputs, candidates: items.map((item) => item.data), references: items.map((item) => item.ref), generatedAt: "2026-09-26T12:00:00Z",
});
const exclusionsOf = (report: ReturnType<typeof assess>) => report.candidates.map((item) => item.exclusionReasons);

describe("Salvage equipment measured in hours", () => {
  it("values a tractor from three comparables measured in hours", () => {
    const report = assess(tractor, [listing(1), listing(2), listing(3)]);
    expect(exclusionsOf(report)).toEqual([[], [], []]);
    expect(report.valuations.asIs).toMatchObject({ amount: 32000, status: "supported" });
    expect(report.inputs.odometerUnit).toBe("hr");
  });

  it("never counts a distance as hours: such a listing only stands in, Not verified", () => {
    const report = assess(tractor, [1, 2, 3].map((index) => listing(index, { odometer: 9000 + index, odometerUnit: "km" })));
    for (const reasons of exclusionsOf(report)) {
      expect(reasons).toContain("Comparable usage is measured in different units (hours versus distance); appraiser rationale is required");
    }
    // Owner 2026-12-19: never a report without comparables; they are marked and the value is Low confidence.
    expect(report.valuations.asIs.status).toBe("limited_evidence");
    expect(report.valuations.asIs.method).toContain("3 of them not fully checked");
  });

  it("flags a large hours difference the way it flags mileage", () => {
    const report = assess(tractor, [listing(1), listing(2), listing(3, { odometer: 9000 })]);
    expect(exclusionsOf(report)[2]).toContain("Hours difference exceeds conservative automatic-selection policy (greater of 2,000 hours or 30% of subject hours); a supported hours adjustment or appraiser rationale is required");
    expect(report.limitations.map((item) => item.code)).toContain("HOURS_SELECTION_POLICY");
    // The two within the policy give the value at Low confidence (owner, 2026-12-12),
    // with the third standing in, Not verified, to make three (owner, 2026-12-19).
    expect(report.valuations.asIs.status).toBe("limited_evidence");
    expect(report.valuations.asIs.comparableIds).toHaveLength(3);
    expect(report.comparables.filter((item) => !item.eligible)).toHaveLength(1);
    // 1,999 hours apart is within the policy.
    expect(exclusionsOf(assess(tractor, [listing(4, { odometer: 7999 })]))[0]).toEqual([]);
  });

  it("does not accept a number as hours unless the page says hours", () => {
    const report = assess(tractor, [listing(1, { quotedUnit: "km" })]);
    expect(exclusionsOf(report)[0]).toContain("Missing verified odometer evidence");
  });

  it.each([
    ["Engine hours: unknown; odometer shows 5,801 km", false],
    ["Engine hours: 5,801 km", false],
    ["Hour meter reads 5,801", true],
    ["5,801hrs", true],
  ])("requires the numeric reading to be tied to hours in %s", (quote, supported) => {
    const item = listing(1);
    item.ref.excerpt += ` ${quote}`;
    item.data.evidence.odometer.quote = quote;
    expect(exclusionsOf(assess(tractor, [item]))[0].includes("Missing verified odometer evidence")).toBe(!supported);
  });

  it("no longer rejects every comparable when the subject's usage is unknown", () => {
    const unknownUsage = { ...tractor, odometer: null, odometerUnit: null };
    const report = assess(unknownUsage, [listing(1), listing(2, { odometer: null, odometerUnit: null }), listing(3, { odometer: 120000, odometerUnit: "km" })]);
    expect(exclusionsOf(report)).toEqual([[], [], []]);
    expect(report.valuations.asIs.amount).toBe(32000);
    expect(report.limitations).toContainEqual(expect.objectContaining({
      code: "SUBJECT_ODOMETER_UNVERIFIED",
      message: "Subject mileage or hours have not been established; comparables were selected without a usage comparison.",
    }));
  });

  it("still needs a comparable's usage when the subject's is known", () => {
    const report = assess(tractor, [listing(1, { odometer: null, odometerUnit: null })]);
    expect(exclusionsOf(report)[0]).toContain("Missing critical specification, hours or condition");
  });

  it("accepts model years up to four older or newer: a 2022 subject takes 2018 to 2026", () => {
    const subject = { ...tractor, year: 2022 };
    const report = assess(subject, [2018, 2026, 2017, 2027].map((year, index) => listing(index + 1, { year })));
    const [older, newer, tooOld, tooNew] = exclusionsOf(report);
    expect(older).toEqual([]);
    expect(newer).toEqual([]);
    expect(tooOld).toContain("Material year difference requires supported adjustment or appraiser rationale");
    expect(tooNew).toContain("Material year difference requires supported adjustment or appraiser rationale");
  });

  it("reads hours from the spellings listings and photos use", () => {
    expect(["hr", "Hrs", "hours", "H.", "heures"].map(salvageUsageUnit)).toEqual(["hr", "hr", "hr", "hr", "hr"]);
    expect(salvageUsageUnit("furlongs")).toBeNull();
    expect(normalizeSalvageAssessmentInputs({ odometer: 4200, odometerUnit: "hours" })).toMatchObject({ odometer: 4200, odometerUnit: "hr" });
    expect(validateSalvageAssessmentInputs({ odometerUnit: "hr" })).toEqual({ valid: true, errors: [] });
    expect(validateSalvageAssessmentInputs({ odometerUnit: "furlongs" }).errors).toContain("odometerUnit must be km, mi, hr or null");
    expect(normalizeSalvageVehicleOverrides({ odometerUnit: "Hours" })).toMatchObject({ odometerUnit: "hr" });
    expect(getSalvageVehicleFieldSchema(null).find((field) => field.key === "odometerUnit")?.options).toEqual(["km", "mi", "hr"]);
  });

  it("translates every new message for French and Spanish reports", () => {
    for (const message of [
      "Missing critical specification, hours or condition",
      "Subject identity, Canadian market or valuation date incomplete",
      "Comparable usage is measured in different units (hours versus distance); appraiser rationale is required",
      "Hours difference exceeds conservative automatic-selection policy (greater of 2,000 hours or 30% of subject hours); a supported hours adjustment or appraiser rationale is required",
      "Subject mileage or hours have not been established; comparables were selected without a usage comparison.",
      "Automatic selection flags an hours difference greater than the larger of 2,000 hours or 30% of subject hours. This conservative product policy is not a Canadian appraisal standard; inclusion requires a supported hours adjustment or recorded appraiser rationale.",
    ]) {
      expect(localizedSalvageSystemMessage(message, "fr")).not.toBe(message);
      expect(localizedSalvageSystemMessage(message, "es")).not.toBe(message);
    }
  });
});
