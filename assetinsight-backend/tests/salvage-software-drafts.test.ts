import { describe, expect, it } from "vitest";
import { applySalvageSoftwareDrafts, salvageFieldIsDraft, softwareDrafts, SALVAGE_REPAIR_TAX_RATES, SALVAGE_REPORT_DRAFT_FIELDS, SALVAGE_UNIT_DRAFT_FIELDS } from "../src/service/salvageSoftwareDrafts.js";
import { buildSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageAppraisalView } from "../src/service/salvageAppraisalView.js";
import { normalizeSalvageAppraisalField, normalizeStoredSalvageUnits } from "../src/service/salvageAppraisalFields.js";
import { mergeSalvageUnitResearch } from "../src/service/salvageUnitResearch.js";

/*
  Sections the software drafts for the appraiser to edit (owner, 2026-12-05:
  "Build all. Then user can edit and regenerate"): photo captions, comments,
  repair notes, the repair tax rate and repair lines marked as estimates.
*/
const ALL = [...SALVAGE_REPORT_DRAFT_FIELDS, ...SALVAGE_UNIT_DRAFT_FIELDS];
const REASON = "Software estimate from photo 1; check before relying on it.";

describe("software drafts", () => {
  it("fills blank fields and remembers each draft", () => {
    const drafted = { appraiser_comments: "Drafted opinion.", photo_captions: ["Front", "Rear"], repair_notes: "Notes", tax_rate: 13 };
    const result = applySalvageSoftwareDrafts({ appraiser_comments: "", photo_captions: [] }, drafted, ALL);
    expect(result).toMatchObject(drafted);
    expect(result.software_drafts).toEqual(drafted);
  });

  it("never replaces what the appraiser typed, and refreshes a draft left untouched", () => {
    const first = applySalvageSoftwareDrafts({}, { appraiser_comments: "Old draft.", repair_notes: "Old notes", tax_rate: 13 }, ALL);
    // A zero tax rate is the appraiser's choice, not a blank.
    const edited = { ...first, appraiser_comments: "My own opinion.", tax_rate: 0 };
    const second = applySalvageSoftwareDrafts(edited, { appraiser_comments: "New draft.", repair_notes: "New notes", tax_rate: 5 }, ALL);
    expect(second).toMatchObject({ appraiser_comments: "My own opinion.", repair_notes: "New notes", tax_rate: 0 });
    expect(second.software_drafts).toEqual({ repair_notes: "New notes" });
  });

  it("keeps the other fields' drafts and drops the record once every draft is edited", () => {
    const report = { appraiser_comments: "Drafted.", tax_rate: 13, software_drafts: { appraiser_comments: "Drafted.", tax_rate: 13 } };
    const unitPass = applySalvageSoftwareDrafts(report, { tax_rate: 12 }, SALVAGE_UNIT_DRAFT_FIELDS);
    expect(unitPass).toMatchObject({ tax_rate: 12, software_drafts: { appraiser_comments: "Drafted.", tax_rate: 12 } });
    const edited = applySalvageSoftwareDrafts({ appraiser_comments: "Mine.", tax_rate: 7, software_drafts: unitPass.software_drafts }, {}, ALL);
    expect(edited).not.toHaveProperty("software_drafts");
  });

  it("stores only known, bounded drafts", () => {
    expect(softwareDrafts({ appraiser_comments: "x".repeat(5000), photo_captions: ["  Front   bumper ", "", 7, ""], tax_rate: 120, other: "no" }))
      .toEqual({ appraiser_comments: "x".repeat(4000), photo_captions: ["Front bumper"] });
    expect(softwareDrafts("nonsense")).toEqual({});
    // A rate typed into a form arrives as text and still matches its draft.
    expect(salvageFieldIsDraft("tax_rate", "14.975", 14.975)).toBe(true);
    expect(salvageFieldIsDraft("repair_notes", "", "")).toBe(false);
  });

  it("drafts the repair tax from the province (GST/HST plus provincial sales tax)", () => {
    expect(SALVAGE_REPAIR_TAX_RATES).toMatchObject({ ON: 13, SK: 11, QC: 14.975, NS: 14, AB: 5, BC: 12, MB: 12 });
    expect(Object.keys(SALVAGE_REPAIR_TAX_RATES)).toHaveLength(13);
  });

  it("keeps a unit's drafts when units are stored, and fills a researched unit's blank fields", () => {
    const [unit] = normalizeStoredSalvageUnits([{ id: "u2", imageUrls: [], tax_rate: 11, software_drafts: { tax_rate: 11, unknown: "x" } }]);
    expect(unit).toMatchObject({ tax_rate: 11, software_drafts: { tax_rate: 11 } });
    const merged = mergeSalvageUnitResearch({ id: "u2", repair_notes: "Typed by the appraiser." },
      { software_drafts: { repair_notes: "Drafted notes.", photo_captions: ["Hood"], tax_rate: 5, appraiser_comments: "Report only." } });
    expect(merged).toMatchObject({ repair_notes: "Typed by the appraiser.", photo_captions: ["Hood"], tax_rate: 5, software_drafts: { photo_captions: ["Hood"], tax_rate: 5 } });
    expect(merged).not.toHaveProperty("appraiser_comments");
  });

  it("accepts shop supplies and tax rates as percentages", () => {
    expect(normalizeSalvageAppraisalField("tax_rate", "14.975")).toBe(14.975);
    expect(normalizeSalvageAppraisalField("shop_supplies_rate", "")).toBeNull();
    expect(() => normalizeSalvageAppraisalField("tax_rate", 140)).toThrow();
  });
});

describe("drafted repair lines in the report", () => {
  const assessment = (labourRate: number | null) => buildSalvageAssessment({ inputs: {
    labourRate,
    repairItems: [{ description: "Front bumper", quantity: 2, unitPrice: 120, referenceIds: [], appraiserReason: REASON, estimate: "software" }],
    labourItems: [{ description: "Replace front bumper", hours: 2, rate: null, referenceIds: [], appraiserReason: REASON, estimate: "software" },
      { description: "Paint", hours: 1, rate: 90, referenceIds: [], appraiserReason: "Shop rate quoted by the body shop." }],
    // A documented zero completes the estimate (salvageAssessment.ts).
    charges: [{ description: "Other charges", amount: 0, referenceIds: [], appraiserReason: "No other charges on this repair." }],
  } });

  it("prices drafted hours at the appraiser's labour rate, and a line's own rate still wins", () => {
    expect(assessment(null).repairs.labour.map((line) => line.total)).toEqual([null, 90]);
    const repairs = assessment(120).repairs;
    expect(repairs.labour.map((line) => [line.rate, line.total, line.estimate])).toEqual([[120, 240, "software"], [90, 90, undefined]]);
    expect(repairs).toMatchObject({ partsTotal: 240, labourTotal: 330, total: 570, status: "complete" });
  });

  it("marks estimated lines, adds shop supplies and taxes from the rates, and a typed amount wins", () => {
    const report = { assessment: assessment(120), shop_supplies_rate: 10, tax_rate: 13 };
    const unit = buildSalvageAppraisalView(report).units[0];
    expect(unit.itemized?.lines.map((line) => [line.description, line.estimate])).toEqual([
      ["Front bumper *", true], ["Replace front bumper *", true], ["Paint", false], ["Other charges", false],
    ]);
    expect(unit.itemized?.estimateNote).toMatch(/^\* Quantity, hours, price or labour rate estimated by the software/);
    // Parts 240 + labour 330 + shop supplies 33 = 603; tax 13% = 78.39.
    expect(Object.fromEntries(unit.repairLines.map((line) => [line.label, line.amount]))).toMatchObject({
      Parts: 240, Labour: 330, "Shop Supplies (10% of labour)": 33, "Taxes (13%)": 78.39, TOTAL: 681.39,
    });
    const typed = buildSalvageAppraisalView({ ...report, repair_summary: { taxes: 50 } }).units[0];
    expect(typed.repairLines.find((line) => line.label === "Taxes")?.amount).toBe(50);
  });

  it("applies rates to an older report's blank (zero) amounts, and each unit keeps its own rates", () => {
    const legacy = {
      repair_items: [{ name: "Boom section", quantity: 1, unit_price: 1000, line_total: 1000, estimate: "software" }],
      labour_breakdown: [{ task: "Fit boom", hours: 10, rate_per_hour: 100, line_total: 1000 }],
      // Blank amounts are stored as 0 (salvageReportData.ts).
      repair_estimate: { parts_subtotal: 1000, labour_total: 1000, shop_supplies: 0, taxes: 0 },
      shop_supplies_rate: 10, tax_rate: 11,
      additional_units: [{ repair_summary: { parts: 500, labour: 200 } }],
    };
    const [first, second] = buildSalvageAppraisalView(legacy).units;
    expect(first.itemized?.lines[0]).toMatchObject({ description: "Boom section *", estimate: true });
    // 1000 + 1000 + 100 shop supplies = 2100; tax 11% = 231.
    expect(Object.fromEntries(first.repairLines.map((line) => [line.label, line.amount]))).toMatchObject({
      "Shop Supplies (10% of labour)": 100, "Taxes (11%)": 231, TOTAL: 2331,
    });
    const typed = buildSalvageAppraisalView({ ...legacy, repair_estimate: { ...legacy.repair_estimate, taxes: 99 } }).units[0];
    expect(typed.repairLines.find((line) => line.label === "Taxes")?.amount).toBe(99);
    // Unit 2 has no rates of its own, so it adds no shop supplies or taxes.
    expect(second.repairLines.map((line) => line.label)).toEqual(expect.arrayContaining(["Shop Supplies", "Taxes"]));
    expect(second.repairLines.find((line) => line.label === "TOTAL")?.amount).toBe(700);
  });

  it("leaves a report without rates as it was", () => {
    const unit = buildSalvageAppraisalView({ assessment: assessment(120) }).units[0];
    const labels = unit.repairLines.map((line) => line.label);
    expect(labels).toEqual(expect.arrayContaining(["Shop Supplies", "Taxes"]));
    expect(unit.repairLines.find((line) => line.label === "Taxes")?.amount).toBeNull();
    const checked = buildSalvageAppraisalView({ assessment: buildSalvageAssessment({ inputs: {
      repairItems: [{ description: "Front bumper", quantity: 1, unitPrice: 120, referenceIds: [], appraiserReason: "Checked by the appraiser." }] } }) }).units[0];
    expect(checked.itemized?.estimateNote).toBe("");
  });
});
