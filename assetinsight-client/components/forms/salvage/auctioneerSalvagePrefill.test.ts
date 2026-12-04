/*
   The Salvage form's starting values for a Salvage Appraisal pushed from
   Auctioneer 2.0 (owner 2026-12-03). Claim #, policy #, adjuster and insured
   are typed in Asset Insight, so they are never filled here.
*/
import { describe, expect, it } from "vitest";
import type { AuctioneerSalvageAppraisalItem, AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { auctioneerSalvagePrefill, salvageFormDate, salvageUnitFromScheduleAItem, SALVAGE_REPORT_MAX_UNITS } from "./auctioneerSalvagePrefill";

function setup(overrides: Partial<NonNullable<AuctioneerWorkItemSetup["salvageAppraisal"]>> = {}, kind: AuctioneerWorkItemSetup["kind"] = "salvageAppraisal"): AuctioneerWorkItemSetup {
  return {
    workItemId: "work-salvage",
    cycleKey: "cycle-salvage",
    kind,
    reportType: "salvage",
    clientSubmissionId: "auctioneer2-abc",
    status: "claimed",
    contract: { id: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual", eventTitle: "", location: "Regina" },
    lots: [],
    salvageAppraisal: {
      contractNumber: "C-77",
      currency: "CAD",
      sentAt: "2026-12-03",
      customer: { name: "Pat Adjuster", company: "Prairie Mutual", email: "claims@example.test", phone: "306-555-0100", address: "1 Main St, Regina" },
      items: [
        { id: "i1", itemNumber: 1, year: "2018", make: "Kenworth", model: "T880", serialNumber: "1NKZX", hoursShowing: "4,210", odometerShowing: "310,000 km", description: "Tandem dump truck" },
        { id: "i2", itemNumber: 2, year: "2019", make: "Midland", model: "Pup", serialNumber: "2MDL" },
      ],
      ...overrides,
    },
  } as AuctioneerWorkItemSetup;
}

describe("auctioneerSalvagePrefill", () => {
  it("fills the report from the contract and leaves the claim fields to the user", () => {
    const prefill = auctioneerSalvagePrefill(setup())!;

    expect(prefill.details).toEqual({
      file_number: "C-77",
      date_received: "2026-12-03",
      company_name: "Prairie Mutual",
      company_address: "1 Main St, Regina",
      unit_label: "Tandem dump truck",
      year: "2018",
      make: "Kenworth",
      item_model: "T880",
      vin: "1NKZX",
      hours: "Hours: 4,210 · Odometer: 310,000 km",
    });
    for (const key of ["claim_number", "policy_number", "adjuster_name", "insured_name"]) {
      expect(prefill.details).not.toHaveProperty(key);
    }
    expect(prefill.units).toEqual([
      { unit_label: "2019 Midland Pup", year: "2019", make: "Midland", item_model: "Pup", vin: "2MDL" },
    ]);
    expect(prefill).toMatchObject({
      itemsNotAdded: 0, itemCount: 2, contractNo: "C-77", customerLabel: "Prairie Mutual",
      customerContact: "Pat Adjuster · claims@example.test · 306-555-0100", currency: "CAD",
    });
  });

  it("is nothing for ordinary Incoming work", () => {
    expect(auctioneerSalvagePrefill(setup({}, "scheduleA"))).toBeNull();
    expect(auctioneerSalvagePrefill(undefined)).toBeNull();
    expect(auctioneerSalvagePrefill({ ...setup(), salvageAppraisal: undefined })).toBeNull();
  });

  it("adds at most the report's ten units and counts the rest", () => {
    const items: AuctioneerSalvageAppraisalItem[] = Array.from({ length: 13 }, (_, index) => ({ id: `i${index + 1}`, itemNumber: index + 1, description: `Grain bin ${index + 1}` }));
    const prefill = auctioneerSalvagePrefill(setup({ items }))!;

    expect(SALVAGE_REPORT_MAX_UNITS).toBe(10);
    expect(prefill.details.unit_label).toBe("Grain bin 1");
    expect(prefill.units).toHaveLength(9);
    expect(prefill.units.at(-1)).toEqual({ unit_label: "Grain bin 10" });
    expect(prefill.itemsNotAdded).toBe(3);
  });

  it("falls back to the customer's name and the contract's number, and keeps the form's own defaults otherwise", () => {
    const prefill = auctioneerSalvagePrefill(setup({ contractNumber: undefined, sentAt: undefined, customer: { name: "Pat Owner" }, items: [], currency: "USD" }))!;

    expect(prefill.details).toEqual({ file_number: "C-77", company_name: "Pat Owner" });
    expect(prefill).toMatchObject({ customerLabel: "Pat Owner", customerContact: "", units: [], itemCount: 0, currency: "USD" });
  });

  it("cuts each value to the length the server accepts", () => {
    const unit = salvageUnitFromScheduleAItem({
      id: "i1", itemNumber: 4, year: "2018 (approx.)", make: "M".repeat(200), model: "X".repeat(200),
      serialNumber: "V".repeat(100), description: "D".repeat(300), hoursShowing: "H".repeat(50), odometerShowing: "O".repeat(50),
    });

    expect(unit.unit_label).toHaveLength(120);
    expect(unit.year).toBe("2018 (appr");
    expect(unit.make).toHaveLength(120);
    expect(unit.item_model).toHaveLength(120);
    expect(unit.vin).toHaveLength(64);
    expect(unit.hours!.length).toBeLessThanOrEqual(120);
    expect(salvageUnitFromScheduleAItem({ id: "i9", itemNumber: 9 })).toEqual({ unit_label: "Schedule A item 9" });
  });

  it("reads the received day without moving a plain date across midnight", () => {
    expect(salvageFormDate("2026-12-03")).toBe("2026-12-03");
    expect(salvageFormDate("2026-12-03T12:00:00")).toBe("2026-12-03");
    expect(salvageFormDate("not a date")).toBeNull();
    expect(salvageFormDate(undefined)).toBeNull();
  });
});
