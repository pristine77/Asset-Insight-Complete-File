import { describe, expect, it } from "vitest";
import {
  buildLotValuationLines,
  formatLotValuationValue,
  METHOD_NAMES,
  methodDisplayCode,
  methodDisplayName,
  methodPickerLabel,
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
  // Owner, 2026-12-01: FMV, FLV, OLV, TKV.
  it("projects every selected method from a lot's base estimate in the report order", () => {
    const lines = buildLotValuationLines(
      "US$42,000",
      ["TKV", "OLV", "FLV", "FML"],
      [
        { method: "OLV", fullName: "Orderly Liquidation Value", percentage: 77 },
        { method: "FML", fullName: "Fair Market Value", percentage: 100 },
        { method: "FLV", fullName: "Forced Liquidation Value", percentage: 52 },
        { method: "TKV", fullName: "Trade Value", percentage: 70 },
      ]
    );

    expect(lines.map((line) => line.method)).toEqual(["FML", "FLV", "OLV", "TKV"]);
    expect(lines.map((line) => line.value)).toEqual([42000, 21840, 32340, 29400]);
    // A record saved with the old default name shows today's name.
    expect(lines[3]).toMatchObject({ fullName: "Turn Key Value", percentage: 70 });
  });

  it("lists methods ticked as OLV, FLV, FML as FML, FLV, OLV without adding or dropping any", () => {
    const details = [
      { method: "OLV", percentage: 77 },
      { method: "FLV", percentage: 52 },
      { method: "FML", percentage: 100 },
    ];
    const lines = buildLotValuationLines(1000, ["OLV", "FLV", "FML"], details);
    expect(lines).toEqual([
      { method: "FML", fullName: "Fair Market Value", percentage: 100, value: 1000 },
      { method: "FLV", fullName: "Forced Liquidation Value", percentage: 52, value: 520 },
      { method: "OLV", fullName: "Orderly Liquidation Value", percentage: 77, value: 770 },
    ]);
    // Legacy previews with no saved selection list their calculated records in the same order.
    expect(buildLotValuationLines(1000, undefined, details).map((line) => line.method)).toEqual(["FML", "FLV", "OLV"]);
  });

  it("keeps the preview picker, chips and comparison rows in the form's order", () => {
    expect(VALUATION_METHOD_ORDER).toEqual(["FML", "FLV", "OLV", "TKV"]);
    expect(Object.keys(METHOD_NAMES)).toEqual(["FML", "FLV", "OLV", "TKV"]);
    const ticked = ["TKV", "OLV", "FML"];
    expect(sortValuationMethods(ticked)).toEqual(["FML", "OLV", "TKV"]);
    expect(ticked).toEqual(["TKV", "OLV", "FML"]);
    // FMV is the server's name for FML; an unknown entry stays, after the known ones.
    expect(sortValuationMethods(["custom", "tkv", "FMV"])).toEqual(["FMV", "tkv", "custom"]);
    const records = [{ method: "OLV", value: 1 }, { method: "FLV", value: 2 }, { method: "FML", value: 3 }];
    expect(orderValuationRecords(records)).toEqual([
      { record: records[2], index: 2 },
      { record: records[1], index: 1 },
      { record: records[0], index: 0 },
    ]);
  });

  it("uses the owner's names: FMV – Fair Market Value ... TKV – Turn Key Value", () => {
    expect(VALUATION_METHOD_ORDER.map(methodPickerLabel)).toEqual([
      "FMV – Fair Market Value",
      "FLV – Forced Liquidation Value",
      "OLV – Orderly Liquidation Value",
      "TKV – Turn Key Value",
    ]);
    expect(methodDisplayCode("FML")).toBe("FMV");
    expect(methodDisplayCode("flv")).toBe("FLV");
    expect(methodDisplayName("TKV", "Trade Value (TKV / Kelly Value)")).toBe("Turn Key Value");
    expect(methodDisplayName("FML", "Fair Market Value (FML / FMV In Use)")).toBe("Fair Market Value");
    expect(methodDisplayName("FMV", "")).toBe("Fair Market Value");
    // A name someone typed is kept.
    expect(methodDisplayName("OLV", "Auction reserve range")).toBe("Auction reserve range");
  });

  it("deduplicates selected methods and does not invent a missing percentage", () => {
    const lines = buildLotValuationLines(
      10000,
      ["olv", "OLV", "TKV"],
      [{ method: "OLV", percentage: "80%" }]
    );

    expect(lines).toEqual([
      {
        method: "OLV",
        fullName: "Orderly Liquidation Value",
        percentage: 80,
        value: 8000,
      },
      {
        method: "TKV",
        fullName: "Turn Key Value",
        percentage: null,
        value: null,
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
