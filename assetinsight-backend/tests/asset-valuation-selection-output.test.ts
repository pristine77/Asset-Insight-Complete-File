import { describe, expect, it, vi } from "vitest";
import { Document, Packer } from "docx";
import PizZip from "pizzip";
import fs from "node:fs/promises";
import handlebars from "handlebars";
const ai = vi.hoisted(() => ({ create: vi.fn(async () => ({ choices: [{ message: { content: "Fixture recommendation." } }] })) }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: { chat: { completions: ai } } }));
import { buildValuationTable } from "../src/service/docx/builders/valuationTable.js";
import { buildTransmittalLetter } from "../src/service/docx/builders/transmittal.js";
import { buildCertificateOfAppraisal, resolveSelectedAssetValuationMethods } from "../src/service/docx/builders/certificate.js";
import { buildAssetScheduleSection } from "../src/service/docx/builders/assetScheduleSection.js";
import { buildScheduleRows } from "../src/service/assetSchedulePdfService.js";
import {
  ASSET_VALUATION_REPORT_ORDER,
  assetValuationMethodName,
  normalizeAssetReportValuationMethods,
  resolveAssetValuationCode,
  resolveAssetValuationCodes,
  sortByAssetValuationReportOrder,
  valuationRecordCode,
} from "../src/utils/assetValuationSelection.js";

const textOf = async (children: any[]) => {
  const bytes = await Packer.toBuffer(new Document({ sections: [{ children }] }));
  return new PizZip(bytes).file("word/document.xml")!.asText();
};
const methods = ["FML", "TKV", "OLV", "FLV"].map((method) => ({
  method, fullName: `Saved ${method} name`, value: 100, percentage: 77,
  description: `Saved ${method} description`, saleConditions: "Fixture sale conditions",
  timeline: "Fixture timeline", useCase: "Fixture use case",
}));

describe("Asset selected methods in appraisal sections", () => {
  it("filters stale comparison records before rendering or generating the recommendation", async () => {
    ai.create.mockClear();
    const report = { valuation_methods: ["TKV"], currency: "CAD", valuation_data: { baseFMV: 160, methods } };
    const before = structuredClone(report);
    const xml = await textOf(await buildValuationTable(report));
    expect(xml).toContain("Saved TKV name");
    expect(xml).not.toContain("Base Fair Market Value");
    for (const code of ["FML", "OLV", "FLV"]) expect(xml).not.toContain(`Saved ${code}`);
    expect(ai.create).toHaveBeenCalledTimes(1);
    const prompt = JSON.stringify(ai.create.mock.calls);
    expect(prompt).toContain("TKV:");
    expect(prompt).not.toContain("OLV:");
    expect(prompt).not.toContain("FLV:");
    expect(report).toEqual(before);
  });

  it("retains the FMV base when Fair Market Value is selected", async () => {
    const xml = await textOf(await buildValuationTable({ valuation_methods: ["FML"],
      valuation_data: { baseFMV: 160, methods } }));
    expect(xml).toContain("Base Fair Market Value");
    expect(xml).toContain("Saved FML name");
    expect(xml).not.toContain("Saved TKV name");
  });

  it("does not generate comparison content for an explicit empty selection", async () => {
    ai.create.mockClear();
    expect(await buildValuationTable({ include_valuation_table: true, valuation_methods: [], valuation_data: { baseFMV: 160, methods } })).toEqual([]);
    expect(ai.create).not.toHaveBeenCalled();
  });

  it("renders an honest empty selection instead of default liquidation claims", async () => {
    const report = { client_name: "Fixture Client", include_valuation_table: true, valuation_methods: [], include_valuation_summary_in_transmittal: true,
      valuation_data: { baseFMV: 160, methods } };
    const xml = await textOf([
      ...buildTransmittalLetter(report, "October 17, 2026"),
      ...await buildCertificateOfAppraisal(report, 9360, "October 17, 2026"),
    ]);
    expect(xml).toContain("No valuation methods");
    expect(xml).not.toContain("Forced Liquidation Value");
    expect(xml).not.toContain("Orderly Liquidation Value");
    expect(xml).not.toContain("undefined");
    expect(xml).not.toContain("premise of ,");
  });

  it("keeps the certificate clean when the user selected no valuation methods", async () => {
    const xml = await textOf(await buildCertificateOfAppraisal({
      client_name: "Fixture Client",
      include_valuation_table: true,
      valuation_methods: [],
      valuation_data: { baseFMV: 160, methods },
    }, 9360, "October 17, 2026"));

    expect(xml).toContain("Were personally inspected.");
    expect(xml).not.toContain("No valuation methods selected.");
    expect(xml).not.toContain("Fair Market Value");
    expect(xml).not.toContain("Forced Liquidation Value");
    expect(xml).not.toContain("Orderly Liquidation Value");
  });
  // Contract 94770 (2026-10-27): saved with the valuation table off, so with no methods;
  // its Appraisal report printed no dollar values for the client.
  it("prints Fair Market Value when the methods were saved empty with the table off", async () => {
    const report = { client_name: "Fixture Client", include_valuation_table: false, valuation_methods: [], currency: "CAD",
      lots: [{ estimated_value: "CA$18,000" }, { estimated_value: "CA$15,000" }], total_appraised_value: 33000 };
    const xml = await textOf([
      ...buildTransmittalLetter(report, "October 27, 2026"),
      ...await buildCertificateOfAppraisal(report, 9360, "October 27, 2026"),
    ]);
    expect(xml).toContain("premise of Fair Market Value");
    expect(xml).toContain("Total Fair Market Value: $33,000.00");
    expect(xml).not.toContain("No valuation methods");
  });
});

/*
 * Owner, 2026-12-01: "FMV - Fair Market Value, FLV - Forced Liquidation Value,
 * OLV - Orderly Liquidation Value, TKV - Turn Key Value", in that order. A report
 * lists the methods it selected in that order whatever order they were ticked in,
 * and never adds or drops one.
 */
describe("Asset reports list selected methods in the fixed report order", () => {
  /** Every needle is present and each appears after the one before it. */
  const expectInOrder = (text: string, needles: string[]) => {
    const positions = needles.map((needle) => text.indexOf(needle));
    for (const [index, position] of positions.entries()) {
      expect(position, `${needles[index]} is missing`).toBeGreaterThanOrEqual(0);
      if (index > 0) expect(position, `${needles[index]} is not after ${needles[index - 1]}`).toBeGreaterThan(positions[index - 1]);
    }
  };
  // Ticked Orderly Liquidation first, then Fair Market and Forced Liquidation.
  const ticked = () => ({
    client_name: "Fixture Client", currency: "CAD", include_valuation_table: true,
    include_valuation_summary_in_transmittal: true, valuation_methods: ["OLV", "FML", "FLV"],
    valuation_data: { baseFMV: 160, methods: methods.map((record) => ({ ...record,
      percentage: ({ FML: 100, TKV: 70, OLV: 77, FLV: 52 } as Record<string, number>)[record.method] })) },
    lots: [{ lot_number: "1", title: "Reviewed order asset", estimated_value: 160, image_urls: [] }],
    total_appraised_value: 160,
  });

  it("orders the codes and leaves the saved selection as ticked", () => {
    const report = ticked();
    const before = structuredClone(report);
    expect(ASSET_VALUATION_REPORT_ORDER).toEqual(["FMV", "FLV", "OLV", "TKV"]);
    expect(resolveAssetValuationCodes(report)).toEqual(["FMV", "FLV", "OLV"]);
    expect(resolveAssetValuationCodes({ ...report, valuation_methods: ["TKV", "OLV", "FLV", "FML"] })).toEqual(["FMV", "FLV", "OLV", "TKV"]);
    // Only the order changes: the stored list, the Fair Market fallbacks and the legacy fallback are as before.
    expect(normalizeAssetReportValuationMethods(report)).toEqual(["OLV", "FML", "FLV"]);
    expect(resolveAssetValuationCodes({ include_valuation_table: false, valuation_methods: [] })).toEqual(["FMV"]);
    expect(resolveAssetValuationCodes({ valuation_data: { methods: [{ method: "OLV" }, { method: "FLV" }] } })).toEqual(["FLV", "OLV"]);
    expect(report).toEqual(before);
  });

  it("sorts saved method records without adding, dropping or changing any", () => {
    const records = [{ method: "TKV", value: 1 }, { method: "unknown", value: 2 }, { method: "OLV", value: 3 }, { method: "FML", value: 4 }];
    expect(sortByAssetValuationReportOrder(records, valuationRecordCode)).toEqual([
      { method: "FML", value: 4 }, { method: "OLV", value: 3 }, { method: "TKV", value: 1 }, { method: "unknown", value: 2 },
    ]);
    expect(records.map((record) => record.method)).toEqual(["TKV", "unknown", "OLV", "FML"]);
  });

  it("lists FMV, FLV, OLV in the valuation table and its recommendation", async () => {
    ai.create.mockClear();
    const xml = await textOf(await buildValuationTable(ticked()));
    expectInOrder(xml, ["Saved FML name", "Saved FLV name", "Saved OLV name"]);
    expect(xml).not.toContain("Saved TKV name");
    const prompt = String((ai.create.mock.calls[0] as any)?.[0]?.messages?.[0]?.content);
    expectInOrder(prompt, ["FMV:", "FLV:", "OLV:"]);
  });

  it("lists FMV, FLV, OLV on the certificate and in the transmittal letter", async () => {
    const report = ticked();
    expect(resolveSelectedAssetValuationMethods(report).map((method) => method.code)).toEqual(["FMV", "FLV", "OLV"]);
    const certificate = await textOf(await buildCertificateOfAppraisal(report, 9360, "December 1, 2026"));
    expect(certificate).toContain("Fair Market Value &amp; Forced Liquidation Value &amp; Orderly Liquidation Value");
    expectInOrder(certificate, ["Total Fair Market Value", "Total Forced Liquidation Value", "Total Orderly Liquidation Value"]);
    const letter = await textOf(buildTransmittalLetter(report, "December 1, 2026"));
    expect(letter).toContain("premise of Fair Market Value and Forced Liquidation Value and Orderly Liquidation Value");
  });

  it("lists FMV, FLV, OLV columns on Schedule A in Word and PDF with unchanged amounts", async () => {
    const report = ticked();
    const rows = buildScheduleRows(report);
    expect(rows[0].valuations).toEqual([
      { code: "FMV", value: "CAD 160.00" }, { code: "FLV", value: "CAD 83.20" }, { code: "OLV", value: "CAD 123.20" },
    ]);
    const xml = await textOf(await buildAssetScheduleSection(report));
    const header = xml.split("</w:tr>")[0];
    expect([...header.matchAll(/>(FMV|TKV|OLV|FLV)<\/w:t>/g)].map((match) => match[1])).toEqual(["FMV", "FLV", "OLV"]);
    const template = handlebars.compile(await fs.readFile("src/templates/asset_schedule.html", "utf8"));
    const html = template({ schedule_rows: rows, currency_code: "CAD" });
    expect([...html.matchAll(/class="value-heading">([A-Z]+)</g)].map((match) => match[1])).toEqual(["FMV", "FLV", "OLV"]);
  });
});

describe("Asset report method names (owner, 2026-12-01)", () => {
  it("names TKV Turn Key Value everywhere a report labels it", async () => {
    const report = { currency: "CAD", valuation_methods: ["TKV", "FML"], include_valuation_table: true,
      valuation_data: { baseFMV: 100, methods: [] },
      lots: [{ lot_number: "1", title: "Asset", estimated_value: 100, image_urls: [] }], total_appraised_value: 100 };
    expect(resolveSelectedAssetValuationMethods(report).map((method) => method.label)).toEqual(["Fair Market Value", "Turn Key Value"]);
    expect(resolveAssetValuationCode("Turn Key Value")).toBe("TKV");
    expect(resolveAssetValuationCode("Turnkey Value")).toBe("TKV");
  });

  it("prints today's code and name for records saved with older defaults, and keeps typed names", async () => {
    expect(assetValuationMethodName("TKV", "Trade Value (TKV / Kelly Value)")).toBe("Turn Key Value");
    expect(assetValuationMethodName("FMV", "Fair Market Value (FML / FMV In Use)")).toBe("Fair Market Value");
    expect(assetValuationMethodName("TKV", "")).toBe("Turn Key Value");
    expect(assetValuationMethodName("OLV", "Auction reserve range")).toBe("Auction reserve range");
    ai.create.mockClear();
    const xml = await textOf(await buildValuationTable({ currency: "CAD", valuation_methods: ["FML", "TKV"],
      valuation_data: { baseFMV: 100, methods: [
        { method: "FML", fullName: "Fair Market Value (FML / FMV In Use)", value: 100, percentage: 100 },
        { method: "TKV", fullName: "Trade Value (TKV / Kelly Value)", value: 70, percentage: 70 },
      ] } }));
    expectInOrderOf(xml, [">FMV<", ">Fair Market Value<", ">TKV<", ">Turn Key Value<"]);
    expect(xml).not.toContain(">FML<");
    expect(xml).not.toContain("Kelly Value");
  });
});

/** Every needle is present and each appears after the one before it. */
function expectInOrderOf(text: string, needles: string[]) {
  const positions = needles.map((needle) => text.indexOf(needle));
  for (const [index, position] of positions.entries()) {
    expect(position, `${needles[index]} is missing`).toBeGreaterThanOrEqual(0);
    if (index > 0) expect(position, `${needles[index]} is not after ${needles[index - 1]}`).toBeGreaterThan(positions[index - 1]);
  }
}
