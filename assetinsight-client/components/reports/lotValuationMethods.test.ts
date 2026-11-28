import { describe, expect, it } from "vitest";
import {
  buildLotValuationLines,
  formatLotValuationValue,
  METHOD_NAMES,
  orderValuationRecords,
  parseLotEstimatedValue,
  sortValuationMethods,
  VALUATION_METHOD_ORDER,
} from "./lotValuationMethods";

describe("lot valuation method display", () => {
  it("keeps an explicit empty choice and never restores stale calculated methods", () => {
    expect(buildLotValuationLines(1200, [], [{ method: "FLV", percentage: 52 }], true)).toEqual([]);
    expect(buildLotValuationLines(1200, [], [{ method: "FLV", percentage: 52 }], false)).toEqual([
      { method: "FML", fullName: "Fair Market Value", percentage: 100, value: 1200 },
    ]);
    expect(buildLotValuationLines(1200, ["FLV"], [{ method: "FLV", percentage: 0 }], false)[0].value).toBe(0);
  });
  // Owner, 2026-11-28: Forced Liquidation first ("make it first in reports too").
  it("projects every selected method from a lot's base estimate in the report order", () => {
    const lines = buildLotValuationLines(
      "US$42,000",
      ["FML", "TKV", "OLV", "FLV"],
      [
        { method: "OLV", fullName: "Orderly Liquidation Value", percentage: 77 },
        { method: "FML", fullName: "Fair Market Value", percentage: 100 },
        { method: "FLV", fullName: "Forced Liquidation Value", percentage: 52 },
        { method: "TKV", fullName: "Trade Value", percentage: 70 },
      ]
    );

    expect(lines.map((line) => line.method)).toEqual(["FLV", "TKV", "OLV", "FML"]);
    expect(lines.map((line) => line.value)).toEqual([21840, 29400, 32340, 42000]);
    expect(lines[1]).toMatchObject({
      fullName: "Trade Value",
      percentage: 70,
    });
  });

  it("lists methods ticked as FML, FLV, OLV as FLV, OLV, FML without adding or dropping any", () => {
    const details = [
      { method: "FML", percentage: 100 },
      { method: "FLV", percentage: 52 },
      { method: "OLV", percentage: 77 },
    ];
    const lines = buildLotValuationLines(1000, ["FML", "FLV", "OLV"], details);
    expect(lines).toEqual([
      { method: "FLV", fullName: "Forced Liquidation Value", percentage: 52, value: 520 },
      { method: "OLV", fullName: "Orderly Liquidation Value", percentage: 77, value: 770 },
      { method: "FML", fullName: "Fair Market Value", percentage: 100, value: 1000 },
    ]);
    // Legacy previews with no saved selection list their calculated records in the same order.
    expect(buildLotValuationLines(1000, undefined, details).map((line) => line.method)).toEqual(["FLV", "OLV", "FML"]);
  });

  it("keeps the preview picker, chips and comparison rows in the form's order", () => {
    expect(VALUATION_METHOD_ORDER).toEqual(["FLV", "TKV", "OLV", "FML"]);
    expect(Object.keys(METHOD_NAMES)).toEqual(["FLV", "TKV", "OLV", "FML"]);
    const ticked = ["FML", "FLV", "OLV"];
    expect(sortValuationMethods(ticked)).toEqual(["FLV", "OLV", "FML"]);
    expect(ticked).toEqual(["FML", "FLV", "OLV"]);
    // FMV is the server's name for FML; an unknown entry stays, after the known ones.
    expect(sortValuationMethods(["custom", "FMV", "tkv"])).toEqual(["tkv", "FMV", "custom"]);
    const records = [{ method: "FML", value: 1 }, { method: "FLV", value: 2 }, { method: "OLV", value: 3 }];
    expect(orderValuationRecords(records)).toEqual([
      { record: records[1], index: 1 },
      { record: records[2], index: 2 },
      { record: records[0], index: 0 },
    ]);
  });

  it("deduplicates selected methods and does not invent a missing percentage", () => {
    const lines = buildLotValuationLines(
      10000,
      ["olv", "OLV", "TKV"],
      [{ method: "OLV", percentage: "80%" }]
    );

    expect(lines).toEqual([
      {
        method: "TKV",
        fullName: "Trade Value",
        percentage: null,
        value: null,
      },
      {
        method: "OLV",
        fullName: "Orderly Liquidation Value",
        percentage: 80,
        value: 8000,
      },
    ]);
  });

  it("parses legacy formatted amounts and formats ISO or legacy currency labels", () => {
    expect(parseLotEstimatedValue("CAD 25,500.50")).toBe(25500.5);
    expect(parseLotEstimatedValue("Not valued")).toBeNull();
    expect(formatLotValuationValue(42000, "USD")).toContain("42,000");
    expect(formatLotValuationValue(42000, "US$")).toContain("42,000");
    expect(formatLotValuationValue(null, "CAD")).toBe("—");
  });
});
