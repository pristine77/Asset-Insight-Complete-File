import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn() }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: { models: { retrieve: mocks.retrieve }, responses: { create: mocks.create } } }));
import { priceComparableDifferences } from "../src/service/salvageResearchPipeline.js";
import { clearSalvageModelAccessCache, newSalvageResearchCheckpoint, SalvageResearchExecution } from "../src/service/salvageResearchExecution.js";
import { salvageComparableDifferences, salvageUnpricedDifferences } from "../src/service/salvageComparableDifferences.js";
import { buildSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageMarketView } from "../src/service/salvageMarketView.js";

/*
  Owner 2026-12-20, file 11111 (2018 Ford Fusion SE FWD, 1.5L from the VIN):
  "the adjustment of comparables should be in the marked area". The research
  found seven listings and priced no difference on any of them, so the
  report's Adjustments column was empty. The software now lists each
  difference itself and has exactly those priced.
*/
const subject = { year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", powertrain: null, odometer: null, odometerUnit: null,
  vehicleSpecifications: { engineDisplacement: "1.5L", driveType: "FWD/Front-Wheel Drive", fuelType: "Gasoline" } };
const ecoBoost = { id: "comp-ecoboost", basket: "pre_loss", title: "Ford Fusion SE 2018", year: 2018, trim: "SE",
  powertrain: "2.0L EcoBoost four-cylinder; automatic; front-wheel drive", odometer: 112000, odometerUnit: "km", price: 17999, currency: "CAD", priceBasis: "asking", adjustments: [] };
const titanium = { id: "comp-titanium", basket: "as_is", title: "2018 Ford Fusion Titanium/Platinum — Alberta", year: 2018, trim: "Titanium / Platinum",
  powertrain: "2.0 L four-cylinder gasoline, automatic, AWD", odometer: null, odometerUnit: null, price: 1050, currency: "CAD", priceBasis: "sold", adjustments: [] };
const sameSe = { id: "comp-same", basket: "as_is", title: "2018 Ford Fusion SE — Regina", year: 2018, trim: "SE",
  powertrain: "1.5 L four-cylinder gasoline, automatic, FWD", odometer: 111832, odometerUnit: "km", price: 5400, currency: "CAD", priceBasis: "sold", adjustments: [] };
const newer = { ...sameSe, id: "comp-newer", title: "2019 Ford Fusion SE — Regina", year: 2019 };
const response = (data: unknown) => ({ id: "resp-fixture", status: "completed", output_text: JSON.stringify(data), output: [] });

beforeEach(() => {
  vi.clearAllMocks(); clearSalvageModelAccessCache();
  mocks.retrieve.mockImplementation(async (model: string) => ({ id: model }));
});

describe("the differences a comparable must be adjusted for (owner 2026-12-20)", () => {
  it("finds the engine, trim, drive and year differences of the file 11111 listings", () => {
    expect(salvageComparableDifferences(subject, ecoBoost)).toEqual([{ key: "engine", description: "Engine: 2.0L to 1.5L" }]);
    expect(salvageComparableDifferences(subject, titanium).map((item) => item.description))
      .toEqual(["Trim: Titanium / Platinum to SE", "Drive: AWD to FWD", "Engine: 2.0L to 1.5L"]);
    // "SE" is the subject's "SE FWD": the drive is compared on its own.
    expect(salvageComparableDifferences(subject, sameSe)).toEqual([]);
    expect(salvageComparableDifferences(subject, newer)).toEqual([{ key: "year", description: "Model year: 2019 to 2018" }]);
  });

  it("compares kilometres once the subject's reading is known, and skips small gaps", () => {
    const known = { ...subject, odometer: 100000, odometerUnit: "km" };
    expect(salvageComparableDifferences(known, { ...sameSe, odometer: 112400 })).toContainEqual({ key: "usage", description: "Mileage: 12,000 km more" });
    expect(salvageComparableDifferences(known, { ...sameSe, odometer: 60000 })).toContainEqual({ key: "usage", description: "Mileage: 40,000 km less" });
    expect(salvageComparableDifferences(known, { ...sameSe, odometer: 103000 })).toEqual([]);
    expect(salvageComparableDifferences({ ...subject, odometer: 4000, odometerUnit: "hr" }, { ...sameSe, odometer: 4800, odometerUnit: "hr" }))
      .toContainEqual({ key: "usage", description: "Hours: 800 hr more" });
  });

  it("leaves out a difference the search already priced", () => {
    const priced = { ...titanium, adjustments: [{ description: "Drive: AWD to FWD", amount: -400 }] };
    expect(salvageUnpricedDifferences(subject, priced).map((item) => item.key)).toEqual(["trim", "engine"]);
  });
});

describe("the research prices every difference (owner 2026-12-20)", () => {
  const run = async (candidates: any[], checkpoint = newSalvageResearchCheckpoint("test")) => {
    const execution = new SalvageResearchExecution(checkpoint, vi.fn());
    const warnings: string[] = [];
    await priceComparableDifferences(execution, subject, candidates, warnings, (value: unknown) => String(value ?? ""), vi.fn(async () => undefined));
    return { candidates, warnings, checkpoint };
  };

  it("adds a software adjustment line for each priced difference, and a Not priced line for any it leaves out", async () => {
    mocks.create.mockResolvedValue(response({ prices: [
      { listingId: "comp-ecoboost", key: "engine", amount: -1250.4, reason: "The 2.0L EcoBoost sells for about CA$1,250 more than the 1.5L." },
      { listingId: "comp-titanium", key: "trim", amount: -350, reason: "Titanium trim adds about a third more at salvage." },
      { listingId: "comp-titanium", key: "drive", amount: 0, reason: "Drive makes no difference at salvage." },
      { listingId: "comp-newer", key: "year", amount: -1200, reason: "One newer model year." },
    ] }));
    const { candidates, warnings } = await run([ecoBoost, titanium, sameSe, newer].map((item) => structuredClone(item)));
    expect(warnings).toEqual([]);
    expect(candidates[0].adjustments).toEqual([{ description: "Engine: 2.0L to 1.5L", amount: -1250, referenceIds: [],
      appraiserReason: "Software adjustment: The 2.0L EcoBoost sells for about CA$1,250 more than the 1.5L.", estimate: "software" }]);
    // Drive priced at 0 changes nothing; the engine was not priced, so it says so.
    expect(candidates[1].adjustments.map((item: any) => [item.description, item.amount])).toEqual([["Trim: Titanium / Platinum to SE", -350], ["Engine: 2.0L to 1.5L", null]]);
    expect(candidates[1].adjustments[1].appraiserReason).toBe("Not priced by the software; enter the amount in Research.");
    expect(candidates[2].adjustments).toEqual([]);
    expect(candidates[3].adjustments.map((item: any) => item.amount)).toEqual([-1200]);
    // One call, without a web search, listing only the differences.
    expect(mocks.create).toHaveBeenCalledTimes(1);
    const [params] = mocks.create.mock.calls[0]!;
    expect(params.tools).toBeUndefined();
    expect(params.text.format.name).toBe("salvage_difference_prices");
    expect(JSON.parse(params.input).listings.map((item: any) => [item.listingId, item.differences.map((d: any) => d.key)]))
      .toEqual([["comp-ecoboost", ["engine"]], ["comp-titanium", ["trim", "drive", "engine"]], ["comp-newer", ["year"]]]);
  });

  it("reuses the saved prices when the research resumes, without asking again or changing the saved listings", async () => {
    mocks.create.mockResolvedValue(response({ prices: [{ listingId: "comp-ecoboost", key: "engine", amount: -1250, reason: "Bigger engine." }] }));
    const saved = structuredClone(ecoBoost);
    const first = await run([saved]);
    expect(saved.adjustments).toEqual([]);
    const again = await run([structuredClone(ecoBoost)], first.checkpoint);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(again.candidates[0].adjustments.map((item: any) => item.amount)).toEqual([-1250]);
  });

  it("asks nothing when no listing differs, and warns without adding lines when the step cannot run", async () => {
    await run([structuredClone(sameSe)]);
    expect(mocks.create).not.toHaveBeenCalled();
    mocks.retrieve.mockRejectedValue({ status: 401 });
    const { candidates, warnings } = await run([structuredClone(ecoBoost)]);
    expect(candidates[0].adjustments).toEqual([]);
    expect(warnings).toEqual(["The software could not price the differences between the comparables and this vehicle in this run; enter them in Research or run Research again."]);
  });
});

describe("the report's Adjustments column (owner 2026-12-20)", () => {
  const inputs = { year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", odometer: null, odometerUnit: null, province: "SK", market: "Regina",
    effectiveDate: "2026-12-20", condition: "Collision damage", damageDescription: "Front-end collision damage" };
  function listing(id: string, changes: Record<string, unknown>) {
    const ref = `ref-${id}`;
    const data: Record<string, any> = { id, basket: "pre_loss", title: `2018 Ford Fusion ${id}`, url: `https://dealer.example.ca/${id}`, sourceName: "Dealer",
      listingId: id, vin: null, year: 2018, make: "Ford", model: "Fusion", trim: "SE", powertrain: null, odometer: 112000, odometerUnit: "km",
      condition: "Used, no damage reported", brand: null, location: "Saskatoon", province: "SK", country: "CA", eventDate: "2026-12-10", price: 17999,
      currency: "CAD", priceBasis: "asking", verification: "verified", referenceIds: [ref], adjustments: [], evidence: {}, ...changes };
    const quote = `${data.year} ${data.make} ${data.model} ${data.condition} in ${data.location}. Asking CAD ${data.price} on 2026-12-10.`;
    for (const field of ["year", "make", "model", "condition", "location", "price", "currency", "priceBasis", "eventDate"]) data.evidence[field] = { referenceId: ref, quote };
    return { data, ref: { id: ref, kind: "web", url: data.url, title: data.title, publisher: "Dealer", accessedAt: "2026-12-20", excerpt: quote, photoIds: [] } };
  }
  const software = (description: string, amount: number | null) => ({ description, amount, referenceIds: [], estimate: "software",
    appraiserReason: amount === null ? "Not priced by the software; enter the amount in Research." : `Software adjustment: ${description}.` });
  const build = (items: ReturnType<typeof listing>[]) => buildSalvageAssessment({ inputs: inputs as any, candidates: items.map((item) => item.data),
    references: items.map((item) => item.ref), generatedAt: "2026-12-20T12:00:00Z" });
  const unitOf = (report: ReturnType<typeof build>, listingId: string) => report.candidates.find((item) => item.listingId === listingId)!;
  // The report as if this listing were Comparable 1.
  const marketFor = (report: ReturnType<typeof build>, listingId: string) => {
    const unit = unitOf(report, listingId);
    return buildSalvageMarketView({ assessment: { ...report, comparables: [unit], valuations: { ...report.valuations,
      preLoss: { ...report.valuations.preLoss, comparableIds: [unit.id] } } } });
  };

  it("counts an SE listing for an SE FWD subject: the trim is the same", () => {
    const report = build([listing("a", {}), listing("b", { price: 18500 }), listing("c", { price: 19000 })]);
    expect(report.candidates.flatMap((item) => item.exclusionReasons)).not.toContain("Trim difference requires supported adjustment or appraiser rationale");
    expect(report.candidates.every((item) => item.eligible)).toBe(true);
  });

  it("prints each adjustment on its row, an unpriced one as Not priced, then the price, total and adjusted price", () => {
    const priced = listing("a", { trim: "SE AWD", powertrain: "2.0L EcoBoost", adjustments: [software("Drive: AWD to FWD", -1500), software("Engine: 2.0L to 1.5L", null),
      software("Sunroof package removed", -300)] });
    const report = build([priced, listing("b", { price: 18500 }), listing("c", { price: 19000 })]);
    const unit = unitOf(report, "a");
    // The unpriced engine leaves the listing Not verified, and out of its adjusted price.
    expect(unit).toMatchObject({ eligible: false, adjustedPrice: 17999 - 1800 });
    expect(unit.exclusionReasons).toContain("Adjustment without an amount");
    const market = marketFor(report, "a");
    const rows = market.groups.flatMap((group) => group.rows);
    expect(rows.find((row) => row.label === "Drive Type")).toMatchObject({ adjustment: -1500 });
    expect(rows.find((row) => row.label === "Engine Model")).toMatchObject({ comparable: "2.0L EcoBoost", adjustment: null, adjustmentText: "Not priced" });
    expect(rows.find((row) => row.label === "Trim")).toMatchObject({ adjustment: -300 });
    expect(rows.slice(-3)).toEqual([
      { label: "Price", client: "", comparable: "", comparableAmount: 17999, adjustment: null },
      { label: "Total adjustments", client: "", comparable: "", adjustment: -1800 },
      { label: "Adjusted price", client: "", comparable: "", comparableAmount: 16199, adjustment: null, total: true },
    ]);
    // The value tables list the unpriced line too.
    expect(market.ledger.find((line) => line.label === "Engine: 2.0L to 1.5L")).toMatchObject({ amount: null, text: "Not priced" });
  });

  it("prints an adjustment that fits no row on a row of its own, and None when nothing was adjusted", () => {
    const other = listing("a", { adjustments: [software("Aftermarket wheels", 400)] });
    const rows = (items: ReturnType<typeof listing>[]) => marketFor(build(items), "a").groups.flatMap((group) => group.rows);
    const withOther = rows([other, listing("b", { price: 18500 }), listing("c", { price: 19000 })]);
    expect(withOther.find((row) => row.label === "Aftermarket wheels")).toMatchObject({ adjustment: 400 });
    expect(withOther.find((row) => row.label === "Total adjustments")).toMatchObject({ adjustment: 400 });
    const plain = rows([listing("a", {}), listing("b", { price: 18500 }), listing("c", { price: 19000 })]);
    expect(plain.find((row) => row.label === "Total adjustments")).toMatchObject({ adjustment: null, adjustmentText: "None" });
    expect(plain.find((row) => row.label === "Adjusted price")).toMatchObject({ comparableAmount: 17999, total: true });
  });
});
