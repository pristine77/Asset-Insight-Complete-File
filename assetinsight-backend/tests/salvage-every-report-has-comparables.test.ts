import { describe, expect, it } from "vitest";
import { buildSalvageAssessment, refreshSalvageAssessment, validateSalvageAssessmentInputs } from "../src/service/salvageAssessment.js";
import { buildSalvageMarketView } from "../src/service/salvageMarketView.js";
import { localizedSalvageMethod, localizedSalvageSystemMessage } from "../src/service/salvageReportLanguage.js";

/*
  Owner 2026-12-19, after a 2018 Ford Fusion SE FWD report came out with no
  comparables: "I dont ever want a report with no comparables"; "allow such
  comparables and do auto adjustment. Like AWD adjusted to FWD"; a price shown
  with only "$" takes the report's currency; "Can the adjusted be editable?".
*/
const subject = {
  year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", odometer: null, odometerUnit: null,
  province: "SK", market: "North Battleford", effectiveDate: "2026-12-19", condition: "Collision damage",
  damageDescription: "Front-end collision damage",
};
type Listing = ReturnType<typeof listing>;
function listing(index: number, changes: Record<string, unknown> = {}) {
  const ref = `ref-${index}`, price = 10000 + index * 500;
  const data: Record<string, any> = { id: `comp-${index}`, basket: "pre_loss", title: `2018 Ford Fusion SE FWD ${index}`,
    url: `https://dealer.example.ca/fusion-${index}`, sourceName: "Dealer", listingId: String(index), vin: null,
    year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", powertrain: null, odometer: 90000 + index, odometerUnit: "km",
    condition: "Used, no damage reported", brand: null, location: "Saskatoon", province: "SK", country: "CA",
    eventDate: "2026-12-10", price, currency: "CAD", priceBasis: "asking", verification: "verified",
    referenceIds: [ref], adjustments: [], evidence: {}, ...changes };
  const quote = `${data.year} ${data.make} ${data.model} ${data.condition} in ${data.location}. Asking CAD ${data.price} on 2026-12-10.`;
  for (const field of ["year", "make", "model", "condition", "location", "price", "currency", "priceBasis", "eventDate"]) data.evidence[field] = { referenceId: ref, quote };
  return { data, ref: { id: ref, kind: "web", url: data.url, title: data.title, publisher: "Dealer", accessedAt: "2026-12-19", excerpt: quote, photoIds: [] } };
}
const build = (items: Listing[], inputs: Record<string, unknown> = subject) =>
  buildSalvageAssessment({ inputs, candidates: items.map((item) => item.data), references: items.map((item) => item.ref), generatedAt: "2026-12-19T12:00:00Z" });
const awdToFwd = { description: "Drive: AWD to FWD", amount: -1500, referenceIds: [],
  appraiserReason: "Software adjustment: AWD adds about CA$1,500 on this model in this market.", estimate: "software" };

describe("every Salvage report has comparables (owner 2026-12-19)", () => {
  it("prices an AWD listing to the FWD subject instead of dropping it", () => {
    const awd = listing(1, { trim: "SE AWD", adjustments: [awdToFwd] });
    const report = build([awd, listing(2), listing(3)]);
    const priced = report.candidates.find((item) => item.listingId === "1")!;
    expect(priced).toMatchObject({ eligible: true, selected: true, adjustedPrice: 10500 - 1500 });
    expect(priced.exclusionReasons).toEqual([]);
    expect(report.valuations.preLoss.status).toBe("provisional");
    expect(report.limitations.map((item) => item.code)).toContain("SOFTWARE_ADJUSTMENTS");
    // The comparison grid puts it on the drive row, not the engine row.
    const market = buildSalvageMarketView({ assessment: report });
    const rows = market.groups.flatMap((group) => group.rows);
    expect(rows.find((row) => row.label === "Drive Type")?.adjustment).toBe(-1500);
  });

  it("lets an unpriced difference stand in, Not verified, only to make three", () => {
    const trimOnly = listing(4, { trim: "Titanium" });
    const short = build([listing(1), listing(2), trimOnly]);
    const standIn = short.candidates.find((item) => item.listingId === "4")!;
    expect(standIn).toMatchObject({ eligible: false, usable: true, selected: true });
    expect(standIn.exclusionReasons).toContain("Trim difference requires supported adjustment or appraiser rationale");
    expect(short.valuations.preLoss).toMatchObject({ status: "limited_evidence" });
    expect(short.valuations.preLoss.method).toContain("1 of them not fully checked");
    expect(short.limitations.map((item) => item.code)).toContain("UNCHECKED_COMPARABLES");
    const market = buildSalvageMarketView({ assessment: short });
    expect(market.comparables.find((item) => item.title.includes("Fusion SE FWD 4"))?.verification).toBe("Not verified");
    // Three fully checked listings leave it out.
    const full = build([listing(1), listing(2), listing(3), trimOnly]);
    expect(full.candidates.find((item) => item.listingId === "4")!.selected).toBe(false);
    expect(full.valuations.preLoss.status).toBe("provisional");
  });

  it("uses listings the research could not open, labelled, rather than no comparables", () => {
    // The page could not be opened: no saved source and no quoted evidence.
    const unopened = [1, 2].map((index) => listing(index, { verification: "unverified", referenceIds: [] }));
    for (const item of unopened) item.data.evidence = {};
    const report = buildSalvageAssessment({ inputs: subject, candidates: unopened.map((item) => item.data), references: [], generatedAt: "2026-12-19T12:00:00Z" });
    expect(report.comparables).toHaveLength(2);
    expect(report.comparables.every((item) => !item.eligible && item.exclusionReasons.includes("Unverified source content"))).toBe(true);
    expect(report.valuations.preLoss.status).toBe("limited_evidence");
  });

  it("never lets a bid, another model or an unconvertible foreign price stand in", () => {
    const bid = listing(1, { priceBasis: "current_bid" });
    const otherModel = listing(2, { model: "Focus" });
    const usd = listing(3, { country: "US", currency: null });
    delete usd.data.evidence.currency;
    const report = build([bid, otherModel, usd]);
    expect(report.candidates.every((item) => !item.usable && !item.selected)).toBe(true);
    expect(report.candidates.find((item) => item.listingId === "3")!.exclusionReasons).toContain("Missing dated Bank of Canada conversion evidence");
    expect(report.comparables).toHaveLength(0);
  });

  it("takes a price shown with only a dollar sign as CAD", () => {
    const items = [1, 2, 3].map((index) => listing(index, { currency: null }));
    for (const item of items) delete item.data.evidence.currency;
    const report = build(items);
    expect(report.candidates.every((item) => item.eligible && item.currency === "CAD" && item.currencyAssumed)).toBe(true);
    expect(report.candidates.flatMap((item) => item.exclusionReasons)).not.toContain("Missing verified currency evidence");
    expect(report.limitations.map((item) => item.code)).toContain("ASSUMED_LISTING_CURRENCY");
  });

  it("keeps a final-review concern as a note instead of dropping the listing", () => {
    const flagged = listing(3, { reviewConcerns: ["The trim on this page is not stated."] });
    const report = build([listing(1), listing(2), flagged]);
    const item = report.candidates.find((candidate) => candidate.listingId === "3")!;
    expect(item).toMatchObject({ eligible: false, usable: true, selected: true });
    expect(item.exclusionReasons).toContain("The final research review raised a concern: The trim on this page is not stated.");
    expect(localizedSalvageSystemMessage(item.exclusionReasons[0], "fr")).toBe("La revue finale de la recherche a soulevé une préoccupation: The trim on this page is not stated.");
  });

  it("lets the appraiser edit a found comparable's adjustments and reset them", () => {
    const research = build([listing(1, { trim: "SE AWD", adjustments: [awdToFwd] }), listing(2), listing(3)]);
    const appraiser = { description: "Drive: AWD to FWD", amount: -2500, referenceIds: [], appraiserReason: "Dealer quotes in Saskatoon show CA$2,500 for AWD." };
    const id = research.candidates.find((candidate) => candidate.listingId === "1")!.id;
    expect(validateSalvageAssessmentInputs({ comparableAdjustments: { [id]: [appraiser] } })).toEqual({ valid: true, errors: [] });
    expect(validateSalvageAssessmentInputs({ comparableAdjustments: { [id]: [{ ...appraiser, amount: "a lot" }] } }).valid).toBe(false);
    const edited = refreshSalvageAssessment(research, { ...research.inputs, comparableAdjustments: { [id]: [appraiser] } });
    const item = edited.candidates.find((candidate) => candidate.listingId === "1")!;
    expect(item.adjustedPrice).toBe(10500 - 2500);
    expect(item.adjustments).toEqual([appraiser]);
    expect(item.softwareAdjustments).toEqual([awdToFwd]);
    expect(edited.stale).toBe(false);
    // Saved again later: the edit holds, and the software's adjustment is still kept.
    const again = refreshSalvageAssessment(edited, edited.inputs);
    expect(again.candidates.find((candidate) => candidate.listingId === "1")!.adjustedPrice).toBe(8000);
    const reset = refreshSalvageAssessment(again, { ...again.inputs, comparableAdjustments: {} });
    const restored = reset.candidates.find((candidate) => candidate.listingId === "1")!;
    expect(restored.adjustments).toEqual([awdToFwd]);
    expect(restored.adjustedPrice).toBe(9000);
    expect(restored.softwareAdjustments).toBeUndefined();
  });

  it("translates the Low-confidence method that names unchecked comparables", () => {
    const report = build([listing(1), listing(2), listing(4, { trim: "Titanium" })]);
    const method = report.valuations.preLoss;
    expect(localizedSalvageMethod(method, "fr")).toContain("dont 1 non entièrement vérifié");
    expect(localizedSalvageMethod(method, "es")).toContain("1 de ellos sin verificar por completo");
  });
});
