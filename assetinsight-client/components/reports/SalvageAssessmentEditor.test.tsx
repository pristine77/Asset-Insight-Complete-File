import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import SalvageAssessmentEditor from "./SalvageAssessmentEditor";
import type { SalvageAssessmentInputs, SalvageAssessmentV2, SalvageComparableEvidence, SalvageLabourItem, SalvageRepairItem } from "@/lib/salvageAssessment";

const emptyInputs: SalvageAssessmentInputs = {
  year: 2018, make: "Ford", model: "F-150", trim: "XLT", powertrain: null, vin: null, odometer: 100000,
  odometerUnit: "km", province: "ON", market: "Toronto", effectiveDate: "2026-09-08", lossType: "Collision",
  condition: "Front damage", damageDescription: "Front bumper damaged", documentedBrand: null, brandProvince: null, brandEvidenceRef: null,
  currency: "CAD", repairItems: [], labourItems: [], labourRate: null, charges: [], sellerCosts: { fees: null, transport: null, storage: null, disposal: null },
  suppliedComparables: [], suppliedReferences: [], overrides: { preLoss: null, asIs: null },
};
const conclusion = { amount: 12000, low: 10000, high: 14000, currency: "CAD" as const, priceBasis: "sold" as const,
  status: "supported" as const, comparableIds: [], method: "Median", referenceIds: [] };
function assessment(): SalvageAssessmentV2 {
  return {
    schemaVersion: 2, generatedAt: "2026-09-08T00:00:00.000Z", inputs: structuredClone(emptyInputs), researchedInputs: structuredClone(emptyInputs), stale: false,
    photoFindings: [{ photoId: "photo-001", status: "analyzed", facts: [], observations: [], uncertainties: [] }], candidates: [], comparables: [],
    references: [{ id: "provider-ref", kind: "web", title: "Verified source", url: "https://auctions.example.ca/lot/1", publisher: "Auctions", accessedAt: "2026-09-08", excerpt: "Source evidence text", photoIds: [] }],
    valuations: { preLoss: { ...conclusion, amount: 25000 }, asIs: { ...conclusion } },
    repairs: { parts: [], labour: [], charges: [], partsTotal: null, labourTotal: null, chargesTotal: null, knownSubtotal: 0, total: null, status: "incomplete" },
    netRecovery: { gross: 12000, deductions: { ...emptyInputs.sellerCosts }, knownDeductions: 0, total: null, status: "incomplete", formula: "Gross minus seller costs" },
    limitations: [{ code: "REPAIR_ESTIMATE_INCOMPLETE", message: "Repair costs need supporting evidence.", severity: "warning", acknowledgementRequired: true }], research: {},
  };
}
function setup(saved = assessment(), disabled = false, photos = ["https://assetinsight.pro/photo.jpg"]) {
  const changed = vi.fn();
  function Harness() {
    const [inputs, setInputs] = useState<Partial<SalvageAssessmentInputs>>(saved.inputs);
    return <SalvageAssessmentEditor assessment={saved} inputs={inputs} disabled={disabled} photos={photos}
      onChange={(next) => { changed(next); setInputs(next); }} />;
  }
  render(<Harness />);
  return changed;
}

describe("canonical Canadian salvage review editor", () => {
  it("replaces duplicate identity fields with photo-derived values and isolated owner overrides", () => {
    const saved = assessment();
    saved.vehicleDetails = { schemaVersion: 1, category: null, warnings: [], fields: [
      { key: "vin", label: "VIN", value: null, status: "unknown", evidence: [] },
      { key: "engineModel", label: "Engine model", value: "EcoBoost", status: "observed", evidence: [] },
    ] };
    const changed = setup(saved);
    expect(screen.queryByLabelText("Assessment VIN")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Assessment powertrain")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Engine model")).toHaveValue("EcoBoost");
    fireEvent.change(screen.getByLabelText("VIN"), { target: { value: "1FTFW1ET1EFB12345" } });
    expect(changed.mock.lastCall?.[0]).toMatchObject({ vin: null, vehicleOverrides: { vin: "1FTFW1ET1EFB12345" } });
    expect(saved.vehicleDetails.fields[0].value).toBeNull();
    expect(screen.getByLabelText("Market city / region")).toHaveValue("Toronto");
  });

  it("renders saved conclusions separately and never recalculates money while editing", () => {
    const saved = assessment(), changed = setup(saved);
    expect(screen.getByTestId("saved-pre-loss-value")).toHaveTextContent("25,000.00");
    expect(screen.getByTestId("saved-repair-value")).toHaveTextContent("Unavailable");
    fireEvent.change(screen.getByLabelText("Assessment year"), { target: { value: "2020" } });
    expect(changed).toHaveBeenLastCalledWith(expect.objectContaining({ year: 2020 }));
    expect(screen.getByTestId("saved-pre-loss-value")).toHaveTextContent("25,000.00");
    expect(saved.inputs.year).toBe(2018);
    expect(screen.getByText(/Editing an input does not recalculate/)).toBeVisible();
  });

  it("converts blank numbers to null and permits explicit zero rather than manufacturing zero", () => {
    const changed = setup();
    fireEvent.change(screen.getByLabelText("Assessment odometer"), { target: { value: "" } });
    expect(changed.mock.lastCall?.[0].odometer).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add repair part" }));
    expect(changed.mock.lastCall?.[0].repairItems[0]).toMatchObject({ quantity: null, unitPrice: null, appraiserReason: null });
    fireEvent.change(screen.getByLabelText("Part 1 quantity"), { target: { value: "0" } });
    expect(changed.mock.lastCall?.[0].repairItems[0].quantity).toBe(0);
    fireEvent.change(screen.getByLabelText("Part 1 rationale"), { target: { value: "No replacement parts are required after the professional inspection." } });
    expect(changed.mock.lastCall?.[0].repairItems[0].appraiserReason).toContain("professional inspection");
    expect(screen.getByTestId("saved-repair-value")).toHaveTextContent("Unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Remove repair part 1" }));
    expect(changed.mock.lastCall?.[0].repairItems).toEqual([]);
  });

  it("edits parts, labour and charges with explicit rationale and source IDs", () => {
    const changed = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add labour task" }));
    fireEvent.change(screen.getByLabelText("Labour 1 task"), { target: { value: "Fit bumper" } });
    fireEvent.change(screen.getByLabelText("Labour 1 hours"), { target: { value: "2.5" } });
    fireEvent.change(screen.getByLabelText("Labour 1 hourly rate (CAD)"), { target: { value: "120" } });
    fireEvent.click(screen.getByLabelText("Labour 1 evidence: provider-ref"));
    expect(changed.mock.lastCall?.[0].labourItems[0]).toMatchObject({ description: "Fit bumper", hours: 2.5, rate: 120, referenceIds: ["provider-ref"] });
    fireEvent.click(screen.getByRole("button", { name: "Add repair charge" }));
    fireEvent.change(screen.getByLabelText("Charge 1 description"), { target: { value: "Delivery" } });
    fireEvent.change(screen.getByLabelText("Charge 1 amount (CAD)"), { target: { value: "25" } });
    expect(changed.mock.lastCall?.[0].charges[0]).toMatchObject({ description: "Delivery", amount: 25 });
  });

  // Owner, 2026-12-05: the software estimates repair lines from the photos; the appraiser checks or edits them.
  const softwareReason = "Software estimate from photo 3; check before relying on it.";
  const softwarePart = (): SalvageRepairItem => ({ description: "Front bumper cover", quantity: 1, unitPrice: null, referenceIds: [], appraiserReason: softwareReason, estimate: "software" });
  const softwareLabour = (): SalvageLabourItem => ({ description: "Replace front bumper", hours: 2.5, rate: null, referenceIds: [], appraiserReason: softwareReason, estimate: "software" });

  it("tags lines the software estimated until the appraiser marks them checked", () => {
    const saved = assessment();
    saved.inputs.repairItems = [softwarePart(), { ...softwarePart(), description: "Grille", appraiserReason: "Seen on photo 4." }];
    saved.inputs.labourItems = [softwareLabour(), { description: "Fit grille", hours: 1, rate: 110, referenceIds: [], appraiserReason: "Shop quote." }];
    const changed = setup(saved);
    expect(screen.getAllByText("Software estimate – check")).toHaveLength(3);
    expect(screen.queryByRole("button", { name: "Mark checked labour 2" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mark checked part 1" }));
    const part = changed.mock.lastCall?.[0].repairItems[0];
    expect(part).not.toHaveProperty("estimate");
    expect(part).toMatchObject({ description: "Front bumper cover", quantity: 1, appraiserReason: "Software estimate from photo 3; checked by the appraiser." });
    expect(screen.queryByRole("button", { name: "Mark checked part 1" })).not.toBeInTheDocument();
    // A reason without the software's wording is left as written.
    fireEvent.click(screen.getByRole("button", { name: "Mark checked part 2" }));
    expect(changed.mock.lastCall?.[0].repairItems[1]).toEqual({ description: "Grille", quantity: 1, unitPrice: null, referenceIds: [], appraiserReason: "Seen on photo 4." });
    expect(changed.mock.lastCall?.[0].labourItems[0].estimate).toBe("software");
    expect(screen.getAllByText("Software estimate – check")).toHaveLength(1);
  });

  it("takes a software-estimated line over when the appraiser edits its hours or price", () => {
    const saved = assessment();
    saved.inputs.repairItems = [softwarePart()];
    saved.inputs.labourItems = [softwareLabour()];
    const changed = setup(saved);
    fireEvent.change(screen.getByLabelText("Labour 1 hours"), { target: { value: "3" } });
    const labour = changed.mock.lastCall?.[0].labourItems[0];
    expect(labour).not.toHaveProperty("estimate");
    expect(labour).toMatchObject({ hours: 3, rate: null, appraiserReason: "Software estimate from photo 3; checked by the appraiser." });
    expect(changed.mock.lastCall?.[0].repairItems[0].estimate).toBe("software");
    fireEvent.change(screen.getByLabelText("Part 1 unit price (CAD)"), { target: { value: "480" } });
    expect(changed.mock.lastCall?.[0].repairItems[0]).not.toHaveProperty("estimate");
    expect(screen.queryByText("Software estimate – check")).not.toBeInTheDocument();
  });

  it("shows the confidence, its reasons and the software's estimates for blank fields (2026-12-12)", () => {
    const saved = assessment();
    saved.valuations.asIs = { ...conclusion, amount: 900, priceBasis: null, status: "software_estimate", method: "Software estimate (low confidence): Similar sedans." };
    saved.confidence = { level: "Low", reasons: ["The as-is salvage value is a software estimate; no comparable sale or listing qualified."] };
    saved.softwareEstimates = { generatedAt: "2026-12-12T00:00:00.000Z", preLoss: null, asIs: { amount: 900, low: 600, high: 1200, rationale: "Similar sedans." },
      labourRate: { amount: 125, rationale: "Typical rate." }, sellerCosts: { fees: { amount: 150, rationale: "Seller fee." }, transport: null, storage: null, disposal: null } };
    saved.inputs.labourItems = [{ description: "Fit hood", hours: 4, rate: null, referenceIds: [], appraiserReason: null }];
    const changed = setup(saved);
    expect(screen.getByTestId("saved-confidence")).toHaveTextContent("Low");
    expect(screen.getByLabelText("Why the confidence is not high")).toHaveTextContent("software estimate");
    expect(screen.getByText(/software estimate$/)).toBeInTheDocument();
    expect(screen.getByLabelText("Labour rate (CAD/hour)")).toHaveAttribute("placeholder", "125");
    expect(screen.getByLabelText("Labour 1 hourly rate (CAD)")).toHaveAttribute("placeholder", "125");
    expect(screen.getByText(/Fees · Software estimate: \$150\.00/)).toBeInTheDocument();
    expect(screen.getByText(/Transport · Not established/)).toBeInTheDocument();
    const fees = screen.getByLabelText("Seller fees amount (CAD)");
    expect(fees).toHaveAccessibleDescription(/Leave blank to use the software estimate/);
    expect(screen.getByLabelText("Seller transport amount (CAD)")).toHaveAccessibleDescription(/Blank is unknown/);
    fireEvent.change(fees, { target: { value: "0" } });
    expect(changed.mock.lastCall?.[0].sellerCosts.fees.amount).toBe(0);
    expect(screen.queryByText(/Fees · Software estimate/)).not.toBeInTheDocument();
    fireEvent.change(fees, { target: { value: "" } });
    expect(changed.mock.lastCall?.[0].sellerCosts.fees.amount).toBeNull();
    expect(screen.getByText(/Fees · Software estimate: \$150\.00/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Labour rate (CAD/hour)"), { target: { value: "135" } });
    expect(screen.getByLabelText("Labour 1 hourly rate (CAD)")).toHaveAttribute("placeholder", "135");
    expect(changed.mock.lastCall?.[0]).not.toHaveProperty("softwareEstimates");
  });

  it("sets the report's labour rate for labour lines without their own rate", () => {
    const saved = assessment();
    saved.inputs.labourItems = [softwareLabour(), { description: "Fit grille", hours: 1, rate: 110, referenceIds: [], appraiserReason: "Shop quote." }];
    const changed = setup(saved);
    expect(screen.getByLabelText("Labour rate (CAD/hour)")).toHaveValue(null);
    expect(screen.getByLabelText("Labour 1 hourly rate (CAD)")).not.toHaveAttribute("placeholder");
    fireEvent.change(screen.getByLabelText("Labour rate (CAD/hour)"), { target: { value: "125" } });
    expect(changed.mock.lastCall?.[0].labourRate).toBe(125);
    expect(screen.getByLabelText("Labour 1 hourly rate (CAD)")).toHaveAttribute("placeholder", "125");
    expect(screen.getByLabelText("Labour 2 hourly rate (CAD)")).not.toHaveAttribute("placeholder");
    // The report's rate is not a check of the software's hours.
    expect(changed.mock.lastCall?.[0].labourItems[0].estimate).toBe("software");
    fireEvent.change(screen.getByLabelText("Labour rate (CAD/hour)"), { target: { value: "" } });
    expect(changed.mock.lastCall?.[0].labourRate).toBeNull();
  });

  it("retains seller categories unknown and exposes independent documented overrides", () => {
    const changed = setup();
    fireEvent.change(screen.getByLabelText("Seller fees amount (CAD)"), { target: { value: "0" } });
    fireEvent.change(screen.getByLabelText("Seller fees rationale"), { target: { value: "Seller agreement confirms no fee for this sale." } });
    expect(changed.mock.lastCall?.[0].sellerCosts).toMatchObject({ fees: { amount: 0, appraiserReason: "Seller agreement confirms no fee for this sale." }, transport: null });
    fireEvent.change(screen.getByLabelText("As-is override amount (CAD)"), { target: { value: "15000" } });
    fireEvent.change(screen.getByLabelText("As-is override rationale"), { target: { value: "The documented inspection and supplier evidence support this override." } });
    expect(changed.mock.lastCall?.[0].overrides.asIs).toMatchObject({ amount: 15000 });
    expect(screen.getByTestId("saved-as-is-value")).toHaveTextContent("12,000.00");
    fireEvent.click(screen.getByRole("button", { name: "Remove as-is override", hidden: true }));
    expect(changed.mock.lastCall?.[0].overrides.asIs).toBeNull();
  });

  it("opens an evidence picker for 500 photos without mounting 500 checkboxes per closed source", async () => {
    const changed = setup(assessment(), false, Array.from({ length: 500 }, (_, i) => `photo-${i}.jpg`));
    fireEvent.click(screen.getByRole("button", { name: "Add evidence reference", hidden: true }));
    expect(screen.queryByLabelText("Reference 1 uploaded photos: photo-500")).toBeNull();
    fireEvent.click(screen.getByText("Reference 1 uploaded photos (0)"));
    fireEvent.click(await screen.findByLabelText("Reference 1 uploaded photos: photo-500"));
    expect(changed.mock.lastCall?.[0].suppliedReferences[0].photoIds).toEqual(["photo-500"]);
  });

  it("adds attributed source records with only uploaded photo IDs and safe link feedback", async () => {
    const changed = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add evidence reference", hidden: true }));
    fireEvent.change(screen.getByLabelText("Reference 1 title"), { target: { value: "Ontario vehicle registration" } });
    fireEvent.change(screen.getByLabelText("Reference 1 kind"), { target: { value: "photo" } });
    fireEvent.click(screen.getByText("Reference 1 uploaded photos (0)"));
    fireEvent.click(await screen.findByLabelText("Reference 1 uploaded photos: photo-001"));
    expect(screen.queryByLabelText("Reference 1 uploaded photos: photo-050")).not.toBeInTheDocument();
    expect(changed.mock.lastCall?.[0].suppliedReferences[0]).toMatchObject({ kind: "photo", photoIds: ["photo-001"], title: "Ontario vehicle registration" });
    const generatedId = changed.mock.lastCall?.[0].suppliedReferences[0].id;
    fireEvent.change(screen.getByLabelText("Reference 1 source URL"), { target: { value: "http://127.0.0.1/private" } });
    expect(screen.getByLabelText("Reference 1 source URL")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByText(/Enter a public HTTP/)).toBeInTheDocument();
    expect(changed.mock.lastCall?.[0].suppliedReferences[0].id).toBe(generatedId);
    expect(screen.queryByRole("link", { name: /127.0.0.1/ })).not.toBeInTheDocument();
  });

  it("records comparable price basis, source evidence and adjustments without exposing provider flags", () => {
    const changed = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add supplied comparable", hidden: true }));
    fireEvent.change(screen.getByLabelText("Comparable 1 title"), { target: { value: "2018 Ford F-150" } });
    fireEvent.change(screen.getByLabelText("Comparable 1 price basis"), { target: { value: "current_bid" } });
    fireEvent.change(screen.getByLabelText("Comparable 1 original price"), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Add adjustment for comparable 1", hidden: true }));
    fireEvent.change(screen.getByLabelText("Comparable 1 adjustment 1 amount (CAD)"), { target: { value: "-1000" } });
    expect(changed.mock.lastCall?.[0].suppliedComparables[0]).toMatchObject({ title: "2018 Ford F-150", priceBasis: "current_bid", price: 5000, verification: "appraiser_supplied", eligible: false, adjustments: [expect.objectContaining({ amount: -1000 })] });
    expect(screen.queryByLabelText(/verification/i)).not.toBeInTheDocument();
    expect(screen.getByTestId("saved-as-is-value")).toHaveTextContent("12,000.00");
  });

  it("records a supplied comparable's usage in hours", () => {
    const changed = setup();
    fireEvent.click(screen.getByRole("button", { name: "Add supplied comparable", hidden: true }));
    fireEvent.change(screen.getByLabelText("Comparable 1 odometer"), { target: { value: "5200" } });
    fireEvent.change(screen.getByLabelText("Comparable 1 odometer unit"), { target: { value: "hr" } });
    expect(changed.mock.lastCall?.[0].suppliedComparables[0]).toMatchObject({ odometer: 5200, odometerUnit: "hr" });
  });

  it("disables every editable field and mutation while report processing or saving is active", () => {
    const changed = setup(assessment(), true);
    expect(screen.getByLabelText("Assessment make")).toBeDisabled();
    expect(screen.getByLabelText("Seller fees amount (CAD)")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add repair part" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Add supplied comparable", hidden: true })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add repair part" }));
    expect(changed).not.toHaveBeenCalled();
  });

  // Owner 2026-12-19: "Can the adjusted be editable?"
  it("edits a found comparable's software adjustments and resets them", () => {
    const saved = assessment();
    const software = { description: "Drive: AWD to FWD", amount: -1500, referenceIds: [], appraiserReason: "Software adjustment: AWD adds about CA$1,500.", estimate: "software" as const };
    saved.candidates = [{ id: "comp-awd", basket: "pre_loss", title: "2018 Ford F-150 XLT AWD", url: "https://dealer.example.ca/1", price: 30000, currency: null, currencyAssumed: true,
      priceBasis: "asking", eligible: false, usable: true, selected: true, adjustedPrice: 28500, verification: "unverified", referenceIds: [], adjustments: [software],
      exclusionReasons: ["Unverified source content"], evidence: {} } as unknown as SalvageComparableEvidence];
    const changed = setup(saved);
    expect(screen.getByText(/Found comparable 1 — 2018 Ford F-150 XLT AWD · Used · Not verified/)).toBeInTheDocument();
    expect(screen.getByText(/taken as CAD/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reset found comparable 1/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Found comparable 1 adjustment 1 amount (CAD)"), { target: { value: "-2500" } });
    // The edited line is the appraiser's, no longer marked as the software's.
    expect(changed.mock.lastCall?.[0].comparableAdjustments).toEqual({ "comp-awd": [{ description: "Drive: AWD to FWD", amount: -2500, referenceIds: [], appraiserReason: "Software adjustment: AWD adds about CA$1,500." }] });
    fireEvent.click(screen.getByRole("button", { name: "Reset found comparable 1 to software adjustments" }));
    expect(changed.mock.lastCall?.[0].comparableAdjustments).toEqual({});
    expect(screen.getByLabelText("Found comparable 1 adjustment 1 amount (CAD)")).toHaveValue(-1500);
  });

  it("renders saved exclusions, required limitations and source content as text, never executable markup", () => {
    const saved = assessment();
    saved.stale = true;
    saved.references.push({ id: "unsafe", kind: "web", url: "javascript:alert(1)", title: "Unsafe source", publisher: null, accessedAt: null, excerpt: "<script>alert('x')</script>", photoIds: [] });
    saved.candidates = [{ id: "candidate-1", basket: "as_is", title: "Excluded bid", url: "javascript:alert(1)", price: 5000, currency: "CAD", priceBasis: "current_bid", sourceName: "Unsafe comparable", eligible: false, selected: false, adjustedPrice: null, eventDate: null, location: null, odometer: null,
      referenceIds: [], exclusionReasons: ["Current bid is not a completed sale"], evidence: {} } as unknown as SalvageComparableEvidence];
    setup(saved);
    expect(screen.getByText(/Research is stale/)).toBeVisible();
    expect(screen.getByText(/Repair costs need supporting evidence/)).toBeVisible();
    expect(screen.getByText("Current bid is not a completed sale")).toBeInTheDocument();
    expect(screen.getByText("<script>alert('x')</script>")).toBeInTheDocument();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(document.querySelector("script")).toBeNull();
  });
});

// Owner 2026-12-23: a stolen unit nobody inspected, and a Research tab for units 2 on.
describe("a stolen unit's research", () => {
  const stolen = () => {
    const saved = assessment();
    saved.inputs.inspectionStatus = "not_inspected_stolen";
    saved.valuations.asIs = { ...saved.valuations.asIs, amount: null, status: "insufficient_evidence" };
    return saved;
  };
  it("says the salvage value, repairs and net recovery do not apply", () => {
    setup(stolen());
    expect(screen.getByTestId("saved-pre-loss-value")).toHaveTextContent("25,000.00");
    for (const id of ["saved-repair-value", "saved-as-is-value", "saved-net-value"]) expect(screen.getByTestId(id)).toHaveTextContent("Not applicable");
  });
  it("shows a value the appraiser entered instead of hiding it", () => {
    const saved = stolen();
    saved.valuations.asIs = { ...saved.valuations.asIs, amount: 500, status: "appraiser_override" };
    setup(saved);
    expect(screen.getByTestId("saved-as-is-value")).toHaveTextContent("500.00");
  });
  it("keeps the claim's market, date and loss type on unit 1", () => {
    render(<SalvageAssessmentEditor assessment={assessment()} inputs={emptyInputs} disabled={false} onChange={vi.fn()} unitNumber={2} />);
    for (const label of ["Market province", "Market city / region", "Effective valuation date", "Assessment loss type"]) expect(screen.queryByLabelText(label)).toBeNull();
    expect(screen.getByLabelText("Assessment make")).toHaveValue("Ford");
    expect(screen.getByText(/claim's market \(Toronto, ON\)/)).toBeVisible();
  });
});
