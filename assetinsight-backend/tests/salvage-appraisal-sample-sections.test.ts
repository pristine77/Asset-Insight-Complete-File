import { describe, expect, it } from "vitest";
import { buildSalvageAppraisalView, buildSalvageAcvWorksheet } from "../src/service/salvageAppraisalView.js";
import { normalizeSalvageAppraisalField, normalizeStoredSalvageUnits } from "../src/service/salvageAppraisalFields.js";

/*
  Sections from the owner's four MCD Appraisals sample reports (2026-12-05):
  the report header, a unit schedule for several units, the itemized repair
  estimate with betterment by line, the declining-balance ACV worksheet, the
  other value beside our opinion, and captioned photo pages. Nothing the
  report already printed is taken away.
*/
const report = (extra: Record<string, unknown> = {}) => ({
  file_number: "95141", insured_name: "J & S Agriculture", report_number: 1, inspection_date: "2026-11-24",
  appraiser_name: "Curt", appraiser_phone: "306-570-1447", appraiser_email: "curt@example.test",
  item_type: "Dry fertilizer floater", year: "2025", make: "TerraGator", item_model: "TG8400C", vin: "AGCA8400VSNN11106",
  repair_items: [
    { name: "LH pivot", sku: "AG123775", quantity: 1, unit_price: 2086.99, line_total: 2086.99 },
    { name: "Pin", sku: "763201", quantity: 2, unit_price: 32.61, line_total: 65.22 },
  ],
  labour_breakdown: [{ task: "Repair labour", hours: 21.9, rate_per_hour: 187.5, line_total: 4106.25 }],
  repair_estimate: { parts_subtotal: 2152.21, labour_total: 4106.25 },
  betterment_rate: 6, repair_notes: "GST is the responsibility of the insured.",
  photo_captions: ["Identification plate.", "", "Left boom."],
  imageUrls: ["https://cdn.example/1.jpg", "https://cdn.example/2.jpg", "https://cdn.example/3.jpg"],
  ...extra,
});

describe("Salvage report sections from the sample reports", () => {
  it("opens with the report number, appraiser, telephone, email and inspection date", () => {
    const view = buildSalvageAppraisalView(report());
    expect(view.reportRows).toEqual([
      { label: "Report", value: "One" }, { label: "Appraiser", value: "Curt" }, { label: "Telephone", value: "306-570-1447" },
      { label: "Email", value: "curt@example.test" }, { label: "Date of Inspection", value: "November 24, 2026" },
      // The follow-up joins this block so the summary and signature fit on one page (sample 95596).
      { label: "Next report due", value: "Upon Request" },
    ]);
    expect(view.inspectionDate).toBe("November 24, 2026");
    // The assignment block is unchanged.
    expect(view.assignmentRows.map((row) => row.label)).toContain("Our File Number");
  });

  it("itemizes parts with part numbers and betterment, then labour, and takes the betterment off the total", () => {
    const unit = buildSalvageAppraisalView(report()).units[0];
    expect(unit.itemized?.lines.map((l) => [l.number, l.description, l.partNumber, l.total, l.betterment, l.hours, l.labour])).toEqual([
      [1, "LH pivot", "AG123775", 2086.99, 125.22, "", null],
      [2, "Pin", "763201", 65.22, 3.91, "", null],
      [3, "Repair labour", "", null, null, "21.9", 4106.25],
    ]);
    expect(unit.itemized).toMatchObject({ showPartNumber: true, showBetterment: true, showLabour: true, showMisc: false, bettermentRateText: "6%", labourRate: 187.5 });
    const lines = Object.fromEntries(unit.repairLines.map((l) => [l.label, l.amount]));
    expect(lines).toMatchObject({ Parts: 2152.21, "Less Betterment": 129.13, Labour: 4106.25, TOTAL: 6129.33 });
    expect(unit.repairNotes).toBe("GST is the responsibility of the insured.");
  });

  it("leaves an unpriced line's total blank rather than $0.00 (sample 95596)", () => {
    const unit = buildSalvageAppraisalView(report({ repair_items: [
      { name: "Bearings - unpriced", sku: "", quantity: null, unit_price: null, line_total: 0 },
      { name: "Free bracket", sku: "B1", quantity: 1, unit_price: 0, line_total: 0 },
    ] })).units[0];
    expect(unit.itemized?.lines.slice(0, 2).map((l) => [l.description, l.price, l.total])).toEqual([["Bearings - unpriced", null, null], ["Free bracket", 0, 0]]);
  });

  it("keeps the appraiser's comment paragraphs apart (sample 95596)", () => {
    expect(buildSalvageAppraisalView(report({ appraiser_comments: "One.\n\n  Two.\nStill two.\n\n\nThree." })).commentParagraphs)
      .toEqual(["One.", "Two.\nStill two.", "Three."]);
    expect(buildSalvageAppraisalView(report()).commentParagraphs).toEqual([]);
  });

  it("keeps a betterment amount the appraiser typed over the rate", () => {
    const unit = buildSalvageAppraisalView(report({ repair_summary: { betterment: 100 } })).units[0];
    expect(unit.repairLines.find((l) => l.label === "Less Betterment")?.amount).toBe(100);
  });

  it("prints no itemized sheet for a unit without lines", () => {
    expect(buildSalvageAppraisalView(report({ repair_items: [], labour_breakdown: [] })).units[0].itemized).toBeNull();
  });

  it("works out the declining-balance ACV, rounds it to the nearest 100, and uses it only when no ACV was entered", () => {
    const acv_worksheet = { age_years: 3, components: [
      { name: "Tridem trailer and mixer drum", replacement_cost: 142475, annual_rate: 8.9 },
      { name: "John Deere diesel", replacement_cost: 56485, annual_rate: 11.4 },
      { name: "Hydraulic kit", replacement_cost: 26375, annual_rate: 11.4 },
    ], basis_notes: "Three years of depreciation.", rate_support: "Older mixer evidence." };
    const sheet = buildSalvageAcvWorksheet(acv_worksheet)!;
    // Cost × (1 - rate)^age; the sample's own figures used rates before rounding to 8.90% and 11.40%.
    expect(sheet.rows.map((r) => [r.rateText, r.retained])).toEqual([["8.9%", 107719.37], ["11.4%", 39285.68], ["11.4%", 18343.98]]);
    expect(sheet).toMatchObject({ totalReplacementCost: 225335, totalRetained: 165349.03, depreciation: 59985.97, roundedValue: 165300 });

    const unit = buildSalvageAppraisalView(report({ acv_worksheet })).units[0];
    expect(unit.valueAmount).toBe(165300);
    expect(unit.otherValue).toEqual({ label: "Replacement Cost", amount: 225335 });
    expect(buildSalvageAppraisalView(report({ acv_worksheet, actual_cash_value: 150000 })).units[0].valueAmount).toBe(150000);
  });

  it("captions photos in order and gives the photo pages their header", () => {
    const unit = buildSalvageAppraisalView(report()).units[0];
    expect(unit.photoCaptions).toEqual(["Identification plate.", "", "Left boom."]);
    expect(unit.photoHeader).toBe("95141 · J & S Agriculture · 2025 TerraGator TG8400C Dry fertilizer floater");
  });

  it("lists several units in a schedule with totals, and unit 2 never inherits unit 1's lines, captions or worksheet", () => {
    const view = buildSalvageAppraisalView(report({
      actual_cash_value: 25932.73, replacement_cost: 28497.5, limit_of_insurance: "$28,497.50",
      acv_worksheet: { age_years: 1, components: [{ name: "Bin", replacement_cost: 1000, annual_rate: 10 }] },
      additional_units: [{ id: "u2", unit_label: "Bin 2", year: "2017", make: "Westeel", item_model: "1620", vin: "651701191",
        actual_cash_value: 27072.63, replacement_cost: 28497.5 }],
    }));
    expect(view.schedule?.totals).toEqual({ repairCost: expect.any(Number), replacementCost: 56995, acv: 53005.36 });
    expect(view.units[1].schedule).toMatchObject({ year: "2017", make: "Westeel", model: "1620", serial: "651701191", acv: 27072.63 });
    expect(view.units[1].itemized).toBeNull();
    expect(view.units[1].photoCaptions).toEqual([]);
    expect(view.units[1].acvWorksheet).toBeNull();
    expect(buildSalvageAppraisalView(report()).schedule).toBeNull();
  });
});

describe("Salvage sample-report fields", () => {
  it("checks the inspection date", () => {
    expect(normalizeSalvageAppraisalField("inspection_date", "2026-11-24")).toBe("2026-11-24");
    expect(normalizeSalvageAppraisalField("inspection_date", "")).toBe("");
    expect(() => normalizeSalvageAppraisalField("inspection_date", "2026-02-30")).toThrow(/inspection_date/);
    expect(() => normalizeSalvageAppraisalField("inspection_date", "next week")).toThrow(/inspection_date/);
  });

  it("keeps captions in photo order and drops trailing blanks", () => {
    expect(normalizeSalvageAppraisalField("photo_captions", ["  Plate ", "", "Boom", "", ""])).toEqual(["Plate", "", "Boom"]);
    expect(normalizeSalvageAppraisalField("photo_captions", Array.from({ length: 200 }, () => "x"))).toHaveLength(200);
    expect(() => normalizeSalvageAppraisalField("photo_captions", Array.from({ length: 201 }, () => "x"))).toThrow(/at most 200/);
    expect(() => normalizeSalvageAppraisalField("photo_captions", ["x".repeat(301)])).toThrow(/too long/);
  });

  it("takes a betterment rate from 0 to 100", () => {
    expect(normalizeSalvageAppraisalField("betterment_rate", "6%")).toBe(6);
    expect(normalizeSalvageAppraisalField("betterment_rate", "")).toBeNull();
    expect(() => normalizeSalvageAppraisalField("betterment_rate", 101)).toThrow(/0 to 100/);
  });

  it("checks the ACV worksheet's age, components and rates", () => {
    expect(normalizeSalvageAppraisalField("acv_worksheet", { age_years: "3", components: [{ name: " Drum ", replacement_cost: "$142,475", annual_rate: "8.9" }] }))
      .toEqual({ age_years: 3, components: [{ name: "Drum", replacement_cost: 142475, annual_rate: 8.9 }], basis_notes: "", rate_support: "" });
    expect(normalizeSalvageAppraisalField("acv_worksheet", null)).toBeNull();
    expect(() => normalizeSalvageAppraisalField("acv_worksheet", { components: Array.from({ length: 21 }, () => ({})) })).toThrow(/at most 20/);
    expect(() => normalizeSalvageAppraisalField("acv_worksheet", { age_years: -1 })).toThrow(/age/);
    expect(() => normalizeSalvageAppraisalField("acv_worksheet", { components: [{ annual_rate: 150 }] })).toThrow(/0 to 100/);
  });

  it("lets units 2 onward carry the same fields", () => {
    const [unit] = normalizeStoredSalvageUnits([{ id: "u2", imageUrls: ["https://cdn.example/1.jpg"], photo_captions: ["Plate"], betterment_rate: 6,
      repair_notes: "PST not applicable.", acv_worksheet: { age_years: 2, components: [] } }]);
    expect(unit).toMatchObject({ photo_captions: ["Plate"], betterment_rate: 6, repair_notes: "PST not applicable.", acv_worksheet: { age_years: 2, components: [] } });
  });
});
