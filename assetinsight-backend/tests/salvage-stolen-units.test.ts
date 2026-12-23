import { describe, expect, it } from "vitest";
import { buildSalvageAppraisalView } from "../src/service/salvageAppraisalView.js";
import { projectSalvageAssessmentLegacyFields, refreshSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageReportEnrichment } from "../src/service/salvageReportEnrichment.js";
import { assess, kubotaReport, listing, sideBySide, sideBySideListings, software, STOLEN, tractor, tractorListings } from "./fixtures/stolenKubotas.js";

/*
  Owner 2026-12-23 (contract 826311, two stolen Kubotas): the report certified an
  inspection nobody made and called the insured's photos inspection photographs,
  and it compared the unit with one listing instead of all of them.
*/
const words = (value: unknown) => JSON.stringify(value);
const labels = (chart: { groups: { rows: { label: string }[] }[] }) => chart.groups.flatMap((group) => group.rows.map((row) => row.label));

describe("Not inspected (stolen)", () => {
  it("certifies that nobody inspected the units, in all three languages", () => {
    const view = buildSalvageAppraisalView(kubotaReport());
    const certification = view.certification.join(" ");
    expect(certification).toMatch(/not inspected|not been inspected|no inspection|did not inspect/i);
    expect(certification).not.toMatch(/(I|we) (have )?(personally )?inspected/i);
    expect(view.limitations.join(" ")).toMatch(/stolen/i);
    for (const unit of view.units) {
      expect(unit).toMatchObject({ notInspected: true, inspectionHeading: "Unit Not Inspected", repairableText: "Not applicable", salvage: null, salvageText: "Not applicable" });
      expect(unit.photoPageHeading).not.toMatch(/inspection photo/i);
      expect(unit.valueAmount).toBeGreaterThan(0);
    }
    expect(view.inspectionDate).toBe("Not inspected (reported stolen)");
    for (const lang of ["fr", "es"] as const) {
      const other = buildSalvageAppraisalView({ ...kubotaReport(), language: lang }, lang);
      expect(other.certification).toHaveLength(view.certification.length);
      expect(other.certification.join(" ")).not.toBe(buildSalvageAppraisalView({ ...kubotaReport("", ""), language: lang }, lang).certification.join(" "));
      expect(words(other.units.map((unit) => [unit.inspectionHeading, unit.photoPageHeading, unit.repairableText]))).not.toMatch(/Not Inspected|Not applicable/);
    }
  });

  it("names only the stolen unit when the other was inspected", () => {
    const view = buildSalvageAppraisalView(kubotaReport("", STOLEN));
    expect(view.units.map((unit) => unit.notInspected)).toEqual([false, true]);
    expect(view.units.map((unit) => unit.inspectionHeading)).toEqual(["Our Inspection", "Unit Not Inspected"]);
    expect(view.certification.join(" ")).toContain("Unit 2");
    expect(view.inspectionDate).not.toMatch(/not inspected/i);
  });

  it("says nothing about it in a report whose units were inspected", () => {
    const view = buildSalvageAppraisalView(kubotaReport("", ""));
    expect(words([view.certification, view.limitations, view.units.map((unit) => [unit.inspectionHeading, unit.photoPageHeading, unit.repairableText, unit.inspectionRows])]))
      .not.toMatch(/stolen|not inspected|supplied to us/i);
    expect(view.units.map((unit) => unit.photoPageHeading)).toEqual(Array(2).fill("Inspection Photographs / December 22, 2026"));
    const plain = assess(tractor, tractorListings());
    expect(plain.inputs).not.toHaveProperty("inspectionStatus");
    expect(refreshSalvageAssessment(plain, plain.inputs)).toMatchObject({ stale: false, valuations: plain.valuations });
  });

  it("works out no salvage value or repairs, even from research done before the choice", () => {
    const asIs = [1, 2, 3].map((n) => listing(`A${n}`, tractor, { basket: "as_is", price: 9000 + n, condition: "Damaged, sold as is" }));
    const before = assess({ ...tractor, repairItems: [{ description: "Loader arm", quantity: 1, unitPrice: 2000, referenceIds: [], appraiserReason: "x", estimate: "software" }] }, [...tractorListings(), ...asIs]);
    const after = refreshSalvageAssessment(before, { ...before.inputs, inspectionStatus: STOLEN as any });
    expect(after.valuations.asIs).toMatchObject({ amount: null });
    expect(after.valuations.preLoss.amount).toBe(before.valuations.preLoss.amount);
    expect(after.repairs.total).toBeNull();
    expect(after.stale).toBe(false);
    const report = { ...kubotaReport(), assessment: after, assessment_inputs: after.inputs };
    const [unit] = buildSalvageAppraisalView(report).units;
    expect(words(unit.market.comparables)).not.toContain("A1");
    // The comparable evidence leaves them out; the register still lists every source that was read.
    const evidence = buildSalvageReportEnrichment(report).sections.filter((section) => ["comparable-verification", "adjustment-support"].includes(section.id));
    expect(evidence).toHaveLength(2);
    expect(words(evidence)).toContain("T1");
    expect(words(evidence)).not.toMatch(/\bA[123]\b/);
  });

  it("keeps a machine's serial number, which is not a 17-character VIN", () => {
    const { assessment } = kubotaReport();
    expect(projectSalvageAssessmentLegacyFields(assessment, "61234")).toMatchObject({ vin: "61234" });
    // A 17-character one that research cleared does not come back.
    expect(projectSalvageAssessmentLegacyFields(assessment, "1FTFW1ET1EFB12345").vin).not.toBe("1FTFW1ET1EFB12345");
  });
});

describe("the side-by-side charts", () => {
  it("shows every comparable of each unit, three to a chart, with its adjustments and adjusted price", () => {
    const { units } = buildSalvageAppraisalView(kubotaReport());
    const [first, second] = units.map((unit) => unit.market.charts);
    expect(first.map((chart) => chart.comparables.length)).toEqual([3, 3]);
    expect(second.map((chart) => chart.comparables.length)).toEqual([3]);
    expect(first.flatMap((chart) => chart.comparables.map((item) => item.number))).toEqual([1, 2, 3, 4, 5, 6]);
    for (const chart of [...first, ...second]) for (const row of chart.groups.flatMap((group) => group.rows)) expect(row.cells).toHaveLength(chart.comparables.length);
    // T6 was found but has a difference nobody priced, so it is shown and marked as not used.
    const used = first.flatMap((chart) => chart.groups.flatMap((group) => group.rows)).filter((row) => row.label === "Used for the Value");
    expect(used.flatMap((row) => row.cells.map((cell) => cell.text))).toEqual(["Yes", "Yes", "Yes", "Yes", "Yes", "No"]);
    expect(labels(second[0])).not.toContain("Used for the Value");
    // Each column adds up: listed price plus its adjustments is the adjusted price in the table.
    for (const unit of units) for (const chart of unit.market.charts) chart.comparables.forEach(({ number }, column) => {
      const listed = unit.market.comparables.find((item) => item.number === number)!;
      if (listed.price === null || listed.adjustedPrice === null) return;
      const sum = chart.groups.flatMap((group) => group.rows).filter((row) => !row.total && row.label !== "Total adjustments").reduce((total, row) => total + (row.cells[column].adjustment || 0), 0);
      expect(listed.price + sum).toBe(listed.adjustedPrice);
    });
  });

  it("keeps two adjustments with the same name apart, so the column still adds up", () => {
    const two = assess(sideBySide, [listing("D1", sideBySide, { price: 24000, adjustments: [software("Front blade included", -500), software("Front blade included", -300)] }), ...sideBySideListings()]);
    const [unit] = buildSalvageAppraisalView({ ...kubotaReport("", ""), assessment: two, assessment_inputs: two.inputs, additional_units: [] }).units;
    const rows = unit.market.charts.flatMap((chart) => chart.groups.flatMap((group) => group.rows)).filter((row) => row.label === "Front blade included");
    expect(rows.flatMap((row) => row.cells.map((cell) => cell.adjustment)).filter((amount) => amount !== null).sort()).toEqual([-300, -500]);
  });

  it("draws no chart for a unit with one comparable, which keeps the single comparison", () => {
    const one = assess(sideBySide, sideBySideListings().slice(0, 1));
    const [unit] = buildSalvageAppraisalView({ ...kubotaReport("", ""), assessment: one, assessment_inputs: one.inputs, additional_units: [] }).units;
    expect(unit.market.charts).toEqual([]);
    expect(unit.market.groups.length).toBeGreaterThan(0);
  });
});
