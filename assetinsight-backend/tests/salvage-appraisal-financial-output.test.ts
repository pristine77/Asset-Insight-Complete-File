import { beforeEach, describe, expect, it, vi } from "vitest";
const output = vi.hoisted(() => ({ html: "" }));
vi.mock("puppeteer", () => ({ default: { launch: vi.fn(async () => ({
  close: async () => undefined, on: () => undefined,
  newPage: async () => ({
    setDefaultTimeout: () => undefined, setDefaultNavigationTimeout: () => undefined,
    setJavaScriptEnabled: async () => undefined, setRequestInterception: async () => undefined,
    on: () => undefined, emulateMediaType: async () => undefined,
    setContent: async (html: string) => { output.html = html; },
  }),
})) } }));
vi.mock("../src/service/salvagePdfLayout.js", async (original) => ({
  ...(await original<typeof import("../src/service/salvagePdfLayout.js")>()),
  renderSalvagePdfWithContents: async () => Buffer.from("isolated-PDF-layout"),
}));
import { generateSalvagePdfFromReport } from "../src/service/salvagePdfService.js";
import { buildSalvageAssessment } from "../src/service/salvageAssessment.js";
import { buildSalvageMarketView } from "../src/service/salvageMarketView.js";

beforeEach(() => { output.html = ""; });
const source = (patch: Record<string, any> = {}) => ({ file_number: "FINANCIAL-OUTPUT", appraiser_name: "Test Appraiser", company_name: "Insurer", language: "en", currency: "CAD", item_type: "Truck", actual_cash_value: 1000, imageUrls: [], ...patch });
const plain = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").replace(/&nbsp;/g, " ").trim();
const figures = () => [...output.html.matchAll(/<div class="figure[^\"]*">([\s\S]*?)<\/div>/g)].map((m) => plain(m[1]));
const estimatedAssessment = () => buildSalvageAssessment({
  inputs: { year: 2015, make: "Example", model: "Truck", market: "Regina", province: "SK", effectiveDate: "2026-12-12" },
  softwareEstimates: {
    generatedAt: "2026-12-12T12:00:00.000Z",
    preLoss: { amount: 4200, low: 3500, high: 5000, rationale: "Similar trucks in the region." },
    asIs: { amount: 900, low: 600, high: 1200, rationale: "Auction price of damaged trucks." },
    sellerCosts: { fees: { amount: 150, rationale: "Typical selling fee." }, disposal: { amount: 0, rationale: "Sold whole." } },
  },
});

describe("actual appraisal PDF template financial output", () => {
  it.each([
    ["en", "Confidence level · Low", "Software estimate — low confidence", "Estimated range", "no comparable sale or listing qualified"],
    ["fr", "Niveau de confiance · Faible", "Estimation du logiciel — confiance faible", "Fourchette estimée", "aucune vente ni annonce comparable"],
    ["es", "Nivel de confianza · Bajo", "Estimación del software — confianza baja", "Rango estimado", "ninguna venta ni anuncio comparable"],
  ])("labels projected ACV and salvage estimates and explains the confidence in %s", async (language, level, note, range, reason) => {
    await generateSalvagePdfFromReport(source({ language, assessment: estimatedAssessment() }));
    const content = plain(output.html);
    expect(content.split(level)).toHaveLength(3); // summary and market analysis
    expect(content.split(note)).toHaveLength(3); // ACV and as-is value
    expect(content).toContain(reason);
    expect(content).toContain(range);
    expect(content).not.toContain("from 0 comparable");
  });

  it("labels a secondary estimated ACV without labelling a separately entered amount", async () => {
    const assessment = estimatedAssessment();
    await generateSalvagePdfFromReport(source({ assessment, value_basis: "replacement",
      additional_units: [{ id: "u2", actual_cash_value: 4200, salvage_value: 900, assessment, imageUrls: [] }] }));
    expect(plain(output.html)).toContain("Actual Cash Value CA$4,200.00 Software estimate — low confidence");
    expect(output.html.match(/Software estimate — low confidence/g)).toHaveLength(2);
  });

  it("keeps rejected prices out of the calculation and marks software costs including zero", () => {
    const assessment = { ...estimatedAssessment(), candidates: [{ id: "unverified", basket: "pre_loss",
      verification: "unverified", eligible: false, price: 99999 }] };
    const market = buildSalvageMarketView({ assessment });
    expect(market.ledger).toEqual([expect.objectContaining({ amount: 4200, detail: "Software estimate · Estimated range 3,500–5,000" })]);
    expect(market.recovery.filter((line) => line.kind === "minus")).toEqual([
      expect.objectContaining({ amount: 150, detail: "Software estimate" }),
      expect.objectContaining({ amount: 0, detail: "Software estimate" }),
    ]);
  });

  it("prints unknown reserve as unknown and the unit count only in its own tile", async () => {
    await generateSalvagePdfFromReport(source({ additional_units: [{ id: "u2", actual_cash_value: 2000, imageUrls: [] }] }));
    expect(figures()[0]).toMatch(/^Recommended Reserve Not established less the deductible$/);
    expect(figures()[3]).toMatch(/^Units Appraised 2 /);
  });

  it("labels combined ACV and replacement values as Value and keeps each unit's chosen basis", async () => {
    await generateSalvagePdfFromReport(source({ additional_units: [{ id: "u2", value_basis: "replacement", replacement_cost: 2000, imageUrls: [] }] }));
    expect(figures()[1]).toMatch(/^Value .*3,000\.00$/);
    expect(output.html).toMatch(/choice on[^>]*>[\s\S]*?Replacement Cost/);
  });

  it("uses saved legacy USD consistently without converting amounts or stating Canadian dollars", async () => {
    const input = source({ currency: "USD", actual_cash_value: 12345 });
    const before = structuredClone(input);
    await generateSalvagePdfFromReport(input);
    expect(figures()[1]).toBe("Actual Cash Value $12,345.00");
    expect(figures()[1]).not.toContain("CA$");
    expect(output.html).toContain("Values are in US dollars");
    expect(output.html).not.toContain("Canadian dollars");
    expect(input).toEqual(before);
  });

  it("prints a second unit's explicit zero instead of its researched positive amount", async () => {
    const assessment = buildSalvageAssessment({ inputs: { overrides: { preLoss: { amount: 50000, description: "Appraiser value", appraiserReason: "Documented manual opinion for this isolated regression." } } } });
    await generateSalvagePdfFromReport(source({ additional_units: [{ id: "u2", unit_label: "Manual zero", actual_cash_value: 0, assessment, imageUrls: [] }] }));
    const row = output.html.match(/<tr><td>2<\/td>[\s\S]*?<\/tr>/)?.[0] || "";
    expect(plain(row)).toContain("$0.00");
    expect(figures()[1]).toContain("1,000.00");
  });
});
