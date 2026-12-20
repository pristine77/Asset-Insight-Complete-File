import { describe, expect, it } from "vitest";
import { buildSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageMarketView } from "../src/service/salvageMarketView.js";

/*
  Owner 2026-12-20, file 11111: "I see the comparables now but I dont see how
  it affect our report"; "each adjustment line is now summed and used for final
  valuation. It needs to link together". The value tables list every listing a
  value uses, its adjustment lines and its adjusted price, then the middle of
  those prices, numbered as the market evidence table numbers them.
*/
const subject = {
  year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", odometer: null, odometerUnit: null,
  province: "SK", market: "Regina", effectiveDate: "2026-12-20", condition: "Collision damage",
  damageDescription: "Front-end collision damage",
};
function listing(index: number, changes: Record<string, unknown> = {}) {
  const ref = `ref-${index}`;
  const data: Record<string, any> = { id: `comp-${index}`, basket: "pre_loss", title: `2018 Ford Fusion SE FWD ${index}`,
    url: `https://dealer.example.ca/fusion-${index}`, sourceName: "Dealer", listingId: String(index), vin: null,
    year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", powertrain: null, odometer: 90000 + index, odometerUnit: "km",
    condition: "Used, no damage reported", brand: null, location: "Saskatoon", province: "SK", country: "CA",
    eventDate: "2026-12-10", price: 10000 + index * 500, currency: "CAD", priceBasis: "asking", verification: "verified",
    referenceIds: [ref], adjustments: [], evidence: {}, ...changes };
  const quote = `${data.year} ${data.make} ${data.model} ${data.condition} in ${data.location}. ${data.priceBasis === "sold" ? "Sold" : "Asking"} CAD ${data.price} on 2026-12-10.`;
  for (const field of ["year", "make", "model", "condition", "location", "price", "currency", "priceBasis", "eventDate"]) data.evidence[field] = { referenceId: ref, quote };
  return { data, ref: { id: ref, kind: "web", url: data.url, title: data.title, publisher: "Dealer", accessedAt: "2026-12-20", excerpt: quote, photoIds: [] } };
}
const damaged = (index: number, price: number) => listing(index, { basket: "as_is", title: `2017 Ford Fusion SE ${index}`, year: 2017,
  condition: "Collision damage", priceBasis: "sold", price });
const awdToFwd = { description: "Drive: AWD to FWD", amount: -1500, referenceIds: [],
  appraiserReason: "Software adjustment: AWD adds about CA$1,500 on this model in this market.", estimate: "software" };
const items = [listing(1, { trim: "SE AWD", adjustments: [awdToFwd] }), listing(2), listing(3), damaged(4, 700), damaged(5, 1200), damaged(6, 900)];
const report = buildSalvageAssessment({ inputs: subject, candidates: items.map((item) => item.data), references: items.map((item) => item.ref), generatedAt: "2026-12-20T12:00:00Z" });

describe("the value tables link each comparable to the value (owner 2026-12-20)", () => {
  it("lists each listing's price, adjustment lines and adjusted price, then the middle of those prices", () => {
    expect(report.valuations.preLoss).toMatchObject({ amount: 11000, low: 9000, high: 11500 });
    const ledger = buildSalvageMarketView({ assessment: report }).ledger;
    expect(ledger.map((line) => [line.label, line.amount, line.kind ?? ""])).toEqual([
      ["Comparable 1 · 2018 Ford Fusion SE FWD 1", 10500, ""],
      ["Drive: AWD to FWD", -1500, ""],
      ["Comparable 1 after adjustments", 9000, "total"],
      ["Comparable 2 · 2018 Ford Fusion SE FWD 2", 11000, ""],
      ["Comparable 3 · 2018 Ford Fusion SE FWD 3", 11500, ""],
      ["Pre-loss market value", 11000, "net"],
    ]);
    expect(ledger[0]!.detail).toBe("Asking price");
    expect(ledger[1]!.detail).toBe("Software adjustment: AWD adds about CA$1,500 on this model in this market.");
    expect(ledger[5]!.detail).toBe("Middle (median) of 3 adjusted prices · Range 9,000–11,500");
  });

  it("numbers the as-is sales after the pre-loss listings and links them to the salvage value", () => {
    const market = buildSalvageMarketView({ assessment: report });
    expect(report.valuations.asIs).toMatchObject({ amount: 900 });
    const sales = market.recovery.filter((line) => line.label.startsWith("Comparable"));
    expect(sales.map((line) => line.label.replace(/ · .*/, ""))).toEqual(["Comparable 4", "Comparable 5", "Comparable 6"]);
    expect(sales.map((line) => line.amount).sort((a, b) => a! - b!)).toEqual([700, 900, 1200]);
    expect(new Set(sales.map((line) => line.detail))).toEqual(new Set(["Sold price"]));
    expect(market.recovery.find((line) => line.label === "As-is salvage value")).toMatchObject({ amount: 900, kind: "total",
      detail: "Middle (median) of 3 adjusted prices · Range 700–1,200" });
    // The market evidence table gives each listing the same number.
    const titleOf = (line: { label: string }) => line.label.replace(/^Comparable \d+ · /, "");
    for (const line of [...market.ledger, ...market.recovery].filter((entry) => / · /.test(entry.label))) {
      const number = Number(line.label.match(/^Comparable (\d+)/)![1]);
      expect(market.comparables.find((row) => row.number === number)?.title).toBe(titleOf(line));
    }
    expect(market.comparableHeading).toBe("Comparable 1");
  });

  it("marks a listing that is not fully checked and translates the lines", () => {
    const short = buildSalvageAssessment({ inputs: subject, candidates: [items[1]!.data, listing(7, { trim: "Titanium" }).data],
      references: [items[1]!.ref, listing(7).ref], generatedAt: "2026-12-20T12:00:00Z" });
    const ledger = buildSalvageMarketView({ assessment: short }).ledger;
    expect(ledger.find((line) => line.label.includes("Fusion SE FWD 7"))?.detail).toBe("Asking price · Not verified");
    const french = buildSalvageMarketView({ assessment: report }, "fr");
    expect(french.ledger.map((line) => line.label)).toContain("Comparable 1 après ajustements");
    expect(french.ledger.at(-1)!.detail).toBe("Médiane de 3 prix ajustés · Fourchette 9,000–11,500");
  });
});
