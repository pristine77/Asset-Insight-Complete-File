import { describe, expect, it } from "vitest";
import {
  buildDefaultAssetAdminScheduleSheet,
  calculateAssetAdminScheduleSheet,
} from "../src/service/assetAdminScheduleSheetService.js";

// Owner 2026-11-30: year, make and model reached Schedule A but not the
// Proposal Valuation sheet, which read only the description text.
const identity = (lot: Record<string, unknown>) => {
  const [row] = buildDefaultAssetAdminScheduleSheet({ lots: [{ lot_id: "lot-1", lot_number: "1", ...lot }] } as any).rows;
  return { year: row.year, make: row.make, model: row.model };
};

describe("Proposal Valuation year, make and model", () => {
  it("reads make and model from a tagged title without a year (contract 825910's lot)", () => {
    expect(identity({
      title: "Chevrolet Silverado Lifted Pickup",
      description: "Four-door pickup truck fitted with an aftermarket suspension lift, oversized off-road tires and alloy wheels",
      details: "Aftermarket lifted suspension, off-road tires, and alloy wheels visible.",
      categories: "Light Duty Pickup Trucks",
      tags: ["chevrolet", "silverado", "pickup", "lifted", "off-road", "mode:single_lot"],
      condition_report_specs: { "Cab Type": "Crew Cab" },
      condition_report_specs_reviewed: true,
    })).toEqual({ year: "", make: "Chevrolet", model: "Silverado" });
  });

  it("reads a title that leads with the year, ahead of the narrative description", () => {
    expect(identity({
      title: "2019 Ford F-150 XLT SuperCrew",
      description: "Four-door pickup with a box liner",
    })).toEqual({ year: "2019", make: "Ford", model: "F-150 XLT SuperCrew" });
  });

  it("prefers the lot's own fields, then its spec table, over the title", () => {
    expect(identity({ title: "2019 Ford F-150", year: 2016, make: "Kenworth", item_model: "T370" }))
      .toEqual({ year: "2016", make: "Kenworth", model: "T370" });
    expect(identity({ title: "Pickup", condition_report_specs: { Year: "2018", Make: "Ram", Model: "1500" } }))
      .toEqual({ year: "2018", make: "Ram", model: "1500" });
  });

  it("uses a decoded VIN and labelled details", () => {
    expect(identity({ title: "Pickup", vin_decoded: { year: "2021", make: "GMC", model: "Sierra" } }))
      .toEqual({ year: "2021", make: "GMC", model: "Sierra" });
    expect(identity({ title: "Pickup", details: "Make: Toyota, Model: Tacoma, Year: 2015" }))
      .toEqual({ year: "2015", make: "Toyota", model: "Tacoma" });
    expect(identity({ title: "Pickup", details: "Engine Make: Cummins" }).make).toBe("");
  });

  it("never turns a plain description title into a make", () => {
    expect(identity({ title: "Four-Door Pickup Truck", categories: "Light Duty Pickup Trucks", tags: ["pickup", "truck"] }))
      .toEqual({ year: "", make: "", model: "" });
    expect(identity({ title: "Lifted Chevrolet Silverado", tags: ["chevrolet", "silverado"] }))
      .toEqual({ year: "", make: "", model: "" });
    expect(identity({ title: "Pickup Truck Box", categories: "Trucks", tags: ["pickup", "truck"] }))
      .toEqual({ year: "", make: "", model: "" });
  });

  it("keeps the older description parsing", () => {
    expect(identity({ description: "2015 Toyota Tacoma, Color: Red" }))
      .toEqual({ year: "2015", make: "Toyota", model: "Tacoma" });
  });

  it("fills a saved sheet's untouched cells, and keeps an owner's edit", () => {
    const report = { lots: [{ lot_id: "lot-1", lot_number: "453", title: "2016 Kenworth T370 Wrecker" }] };
    const saved = { evaluator_columns: [], rows: [{ lot_id: "lot-1", asset_id: "453", serial_number: "123456789", make: "Kenworth Trucks" }] };
    const [row] = calculateAssetAdminScheduleSheet(saved as any, report as any).rows;
    expect([row.year, row.make, row.model, row.serial_number]).toEqual(["2016", "Kenworth Trucks", "T370 Wrecker", "123456789"]);
  });
});
