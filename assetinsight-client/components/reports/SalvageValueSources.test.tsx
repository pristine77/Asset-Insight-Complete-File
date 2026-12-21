/**
 * Owner, 2026-12-20 (file 11111): "I see the comparables now but I dont see how
 * it affect our report"; "each adjustment line is now summed and used for final
 * valuation. It needs to link together". The Valuation tab shows each
 * comparable's price, adjustment lines and adjusted price, then the middle of
 * those prices: the value the report prints.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SalvageAssessmentInputs, SalvageAssessmentV2, SalvageComparableEvidence } from "@/lib/salvageAssessment";
import { salvageValueSources } from "@/lib/salvageValueSources";
import SalvageValueSources from "./SalvageValueSources";
import { formatMoney as m } from "./SalvagePreviewParts";

const inputs: SalvageAssessmentInputs = {
  year: 2018, make: "Ford", model: "Fusion", trim: "SE FWD", powertrain: null, vin: null, odometer: null, odometerUnit: null,
  province: "SK", market: "Regina", effectiveDate: "2026-12-20", lossType: null, condition: null, damageDescription: null,
  documentedBrand: null, brandProvince: null, brandEvidenceRef: null, currency: "CAD", repairItems: [], labourItems: [],
  labourRate: null, charges: [], sellerCosts: { fees: null, transport: null, storage: null, disposal: null },
  suppliedComparables: [], suppliedReferences: [], overrides: { preLoss: null, asIs: null },
};
const comparable = (id: string, changes: Partial<SalvageComparableEvidence>): SalvageComparableEvidence => ({
  id, basket: "pre_loss", title: id, url: null, sourceName: null, listingId: null, vin: null, year: 2018, make: "Ford", model: "Fusion",
  trim: null, powertrain: null, odometer: null, odometerUnit: "km", condition: null, brand: null, location: null, province: "SK", country: "CA",
  eventDate: null, price: null, currency: "CAD", priceBasis: "asking", verification: "verified", evidence: {}, referenceIds: [], adjustments: [],
  fx: null, appraiserReason: null, photoIds: [], eligible: true, selected: true, exclusionReasons: [], adjustedPrice: null, ageDays: null, ...changes,
});
const awd = comparable("2018 Ford Fusion SE AWD", { location: "Saskatoon", odometer: 112000, price: 19499, adjustedPrice: 17999, eligible: false, usable: true,
  adjustments: [{ description: "Drive: AWD to FWD", amount: -1500, referenceIds: [], appraiserReason: "Software adjustment.", estimate: "software" }] });
const newer = comparable("2020 Ford Fusion 1.5 SE", { location: "Regina", odometer: 50559, price: 18570, adjustedPrice: 18570 });
const sale = (title: string, price: number) => comparable(title, { basket: "as_is", priceBasis: "sold", price, adjustedPrice: price, eligible: false, usable: true });
const sales = [sale("2017 Ford Fusion SE", 775), sale("2012 Ford Fusion SEL", 475), sale("2014 Ford Fusion SE", 1000)];
const unused = comparable("2019 Ford Fusion Titanium", { selected: false, eligible: false, price: 21000 });
const value = (amount: number, low: number, high: number, ids: string[], priceBasis: "sold" | "asking") => ({ amount, low, high, currency: "CAD" as const,
  priceBasis, status: "limited_evidence" as const, comparableIds: ids, method: "Low confidence", referenceIds: [] });
const cost = (amount: number) => ({ description: "Software estimate", amount, referenceIds: [], appraiserReason: null, estimate: "software" as const });
const assessment: SalvageAssessmentV2 = {
  schemaVersion: 2, generatedAt: "2026-12-20T15:19:35Z", inputs, researchedInputs: structuredClone(inputs), stale: false, photoFindings: [],
  candidates: [newer, awd, ...sales, unused], comparables: [newer, awd, ...sales], references: [],
  // The checked listing comes first even though the value lists it second, as the report numbers them.
  valuations: { preLoss: value(18284.5, 17999, 18570, [awd.id, newer.id], "asking"), asIs: value(775, 475, 1000, sales.map((item) => item.id), "sold") },
  repairs: { parts: [], labour: [], charges: [], partsTotal: null, labourTotal: null, chargesTotal: null, knownSubtotal: 0, total: null, status: "incomplete" },
  netRecovery: { gross: 775, deductions: { fees: cost(200), transport: cost(150), storage: cost(100), disposal: null }, knownDeductions: 450, total: 325,
    status: "complete", formula: "Gross minus seller costs" },
  limitations: [], research: {},
};

describe("Where the values come from (owner 2026-12-20)", () => {
  it("numbers the comparables as the report does: pre-loss first, fully checked first, then the sales", () => {
    const sources = salvageValueSources(assessment);
    expect(sources.preLoss.lines.map((line) => [line.number, line.title, line.price, line.adjustedPrice])).toEqual([
      [1, "2020 Ford Fusion 1.5 SE", 18570, 18570], [2, "2018 Ford Fusion SE AWD", 19499, 17999]]);
    expect(sources.asIs.lines.map((line) => line.number)).toEqual([3, 4, 5]);
    expect(sources).toMatchObject({ found: 6, unused: 1, netRecovery: 325 });
  });

  it("links each price, adjustment line and adjusted price to the value the report prints", () => {
    const openResearch = vi.fn();
    render(<SalvageValueSources assessment={assessment} onOpenResearch={openResearch} />);
    const preLoss = within(screen.getByRole("table", { name: "Pre-loss value" }));
    const rows = preLoss.getAllByRole("row").map((row) => row.textContent);
    expect(rows).toEqual([
      `12020 Ford Fusion 1.5 SERegina · 50,559 km${m(18570)}`,
      `22018 Ford Fusion SE AWDSaskatoon · 112,000 kmNot verified${m(19499)}`,
      `Drive: AWD to FWDSoftware${m(-1500)}`,
      `Comparable 2 adjusted price${m(17999)}`,
      `Actual Cash Value in the report${m(18284.5)}`,
    ]);
    expect(screen.getByText("Middle (median) of 2 adjusted asking prices")).toBeInTheDocument();
    const asIs = within(screen.getByRole("table", { name: "Salvage value (as is)" }));
    expect(asIs.getAllByRole("row").map((row) => row.textContent).slice(3)).toEqual([
      `Salvage value${m(775)}`, `Less selling feesSoftware${m(-200)}`, `Less transportSoftware${m(-150)}`, `Less storageSoftware${m(-100)}`, `Net recovery${m(325)}`]);
    expect(screen.getByText("Middle (median) of 3 adjusted sold prices")).toBeInTheDocument();
    expect(screen.getByText(/4 of the 5 comparables are not fully checked/)).toHaveTextContent("1 other listing was found and not used.");
    fireEvent.click(screen.getByRole("button", { name: "See all 6 in Research" }));
    expect(openResearch).toHaveBeenCalledOnce();
  });

  it("shows a difference the software could not price as Not priced, outside the adjusted price", () => {
    const unpriced = { ...awd, adjustments: [...awd.adjustments, { description: "Engine: 2.0L to 1.5L", amount: null, referenceIds: [],
      appraiserReason: "Not priced by the software; enter the amount in Research.", estimate: "software" as const }] };
    const withGap = { ...assessment, candidates: [newer, unpriced, ...sales, unused], comparables: [newer, unpriced, ...sales] };
    expect(salvageValueSources(withGap).preLoss.lines[1]).toMatchObject({ price: 19499, adjustedPrice: 17999,
      adjustments: [{ description: "Drive: AWD to FWD", amount: -1500 }, { description: "Engine: 2.0L to 1.5L", amount: null }] });
    render(<SalvageValueSources assessment={withGap} />);
    const rows = within(screen.getByRole("table", { name: "Pre-loss value" })).getAllByRole("row").map((row) => row.textContent);
    expect(rows).toContain("Engine: 2.0L to 1.5LSoftwareNot priced");
  });

  it("says when a typed salvage value replaces the researched one, and when a value is a software estimate", () => {
    const estimate = { ...assessment, valuations: { ...assessment.valuations,
      preLoss: { ...assessment.valuations.preLoss, status: "software_estimate" as const, amount: 17000, comparableIds: [] } } };
    render(<SalvageValueSources assessment={estimate} typedSalvage={900} />);
    expect(screen.getByText("Software estimate: no comparable qualified")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Pre-loss value" })).getAllByRole("row")).toHaveLength(1);
    expect(screen.getByText(`The report prints the salvage value typed on this tab (${m(900)}) instead of ${m(775)}.`)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /in Research/ })).toBeNull();
  });
});
