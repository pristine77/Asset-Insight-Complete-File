import { describe, expect, it, vi } from "vitest";
import { Document, Packer } from "docx";
import PizZip from "pizzip";
import fs from "node:fs/promises";
import handlebars from "handlebars";
import axios from "axios";
import sharp from "sharp";
import { buildScheduleRows } from "../src/service/assetSchedulePdfService.js";
import { buildAssetScheduleSection } from "../src/service/docx/builders/assetScheduleSection.js";
import { resolveAssetValuationCodes } from "../src/utils/assetValuationSelection.js";
import { resolveSelectedAssetValuationMethods } from "../src/service/docx/builders/certificate.js";
import { clearImageCache } from "../src/service/docx/builders/utils.js";

const lot = {
  lot_number: "1", title: "(8) Chrome Bar Stools w/ USB-C",
  description: "Stale long generated description that must not be printed",
  details: "Unreviewed details must not be appended", estimated_value: 160,
  image_urls: [], condition_report_specs: {},
};
const documentZipFor = async (report: any) => {
  const children = await buildAssetScheduleSection(report);
  const buffer = await Packer.toBuffer(new Document({ sections: [{ children }] }));
  return new PizZip(buffer);
};
const xmlFor = async (report: any) => (await documentZipFor(report)).file("word/document.xml")!.asText();
const headers = (xml: string) => [...xml.split("</w:tr>")[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]);

describe("Asset Schedule A saved output authority", () => {
  it("fetches and embeds the first and last photo without downloading unused originals", async () => {
    const urls = ["first", "middle", "last"].map((name) => `https://images.example.test/${name}.jpg`);
    const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: "red" } }).jpeg().toBuffer();
    const fetch = vi.spyOn(axios, "get").mockResolvedValue({ data: image });
    try {
      const xml = await xmlFor({ imageUrls: urls, lots: [{ ...lot, image_indexes: [0, 1, 2] }] });
      expect(fetch.mock.calls.map(([url]) => url)).toEqual([urls[0], urls[2]]);
      expect(xml.match(/<w:drawing>/g)).toHaveLength(2);
    } finally {
      fetch.mockRestore();
      clearImageCache();
    }
  });

  it("fits wide and portrait photos within the Pictures column with all valuation methods", async () => {
    const [wide, portrait] = await Promise.all([
      sharp({ create: { width: 480, height: 160, channels: 3, background: "red" } }).jpeg().toBuffer(),
      sharp({ create: { width: 120, height: 360, channels: 3, background: "blue" } }).jpeg().toBuffer(),
    ]);
    const [wideUrl, portraitUrl] = [wide, portrait].map((image) => `data:image/jpeg;base64,${image.toString("base64")}`);
    const report = {
      currency: "USD",
      valuation_methods: ["FLV", "TKV", "OLV", "FMV"],
      lots: [
        { ...lot, estimated_value: 97_500_000_000, flv: 40_000_000_000, tkv: 58_200_000_000,
          olv: 61_000_000_000, image_urls: [wideUrl, portraitUrl] },
        { ...lot, lot_number: "2", image_urls: [wideUrl] },
      ],
    };
    const docx = await documentZipFor(report);
    const xml = docx.file("word/document.xml")!.asText();
    const gridWidths = [...xml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map(([, width]) => Number(width));
    const pictureWidth = gridWidths[9];
    const photoSlots = gridWidths.slice(10);
    expect(photoSlots).toHaveLength(3);
    expect(photoSlots[0] + photoSlots[1] + 70).toBeLessThanOrEqual(pictureWidth);
    expect(photoSlots[2] + 70).toBeLessThanOrEqual(pictureWidth);

    // Convert Word drawing extents to twips to compare with the table grid.
    const extents = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)]
      .map(([, width, height]) => ({ width: Number(width) / 635, height: Number(height) / 635 }));
    expect(extents).toHaveLength(3);
    extents.forEach(({ width, height }, index) => {
      expect(width + 40).toBeLessThanOrEqual(photoSlots[index]);
      expect(height).toBeLessThanOrEqual(112 * 15);
    });
    expect(Math.abs(extents[0].width - 3 * extents[0].height)).toBeLessThanOrEqual(3 * 15);
    expect(Math.abs(extents[1].height - 3 * extents[1].width)).toBeLessThanOrEqual(3 * 15);
    expect(extents[2].width).toBeGreaterThan(extents[0].width);

    const embeddedPhotos = docx.file(/^word\/media\/.*\.jpg$/).map((file) => file.asNodeBuffer());
    expect(embeddedPhotos).toHaveLength(2);
    expect(embeddedPhotos).toEqual(expect.arrayContaining([wide, portrait]));
  });

  it("fits orientation-tagged camera photographs using their upright dimensions", async () => {
    const image = await sharp({ create: { width: 300, height: 100, channels: 3, background: "red" } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const imageUrl = `data:image/jpeg;base64,${image.toString("base64")}`;
    const docx = await documentZipFor({ lots: [{ ...lot, image_urls: [imageUrl] }] });
    const [photo] = docx.file(/^word\/media\/.*\.jpg$/);
    const { width, height, orientation } = await sharp(photo.asNodeBuffer()).metadata();
    expect([width, height, orientation]).toEqual([100, 300, undefined]);
    const xml = docx.file("word/document.xml")!.asText();
    const [, widthEmu, heightEmu] = xml.match(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/) ?? [];
    expect(Number(heightEmu)).toBeGreaterThan(Number(widthEmu));
  });

  it("fits the full source photograph within the Schedule A PDF thumbnail", async () => {
    const photoUrl = "https://images.example.test/full-photo.jpg";
    const template = handlebars.compile(await fs.readFile("src/templates/asset_schedule.html", "utf8"));
    const html = template({ schedule_rows: buildScheduleRows({ lots: [{ ...lot, image_urls: [photoUrl] }] }) });
    expect(html).toContain(`src="${photoUrl}"`);
    expect(html).toMatch(/\.asset-image\s*\{[^}]*object-fit:\s*contain/);
  });

  it("prints the exact saved Title under Description without rewriting source data", async () => {
    const report = { lots: [lot], valuation_methods: ["FML"] };
    const before = structuredClone(report);
    expect(buildScheduleRows(report)[0].description).toBe(lot.title);
    const xml = await xmlFor(report);
    expect(headers(xml)).toContain("Description");
    expect(xml).toContain(lot.title);
    expect(xml).not.toContain(lot.description);
    expect(xml).not.toContain(lot.details);
    // DOCX `w:sz` values are half-points; Schedule A now uses readable 8–9 pt text.
    expect(xml).toContain('<w:sz w:val="16"/>');
    expect(xml).toContain('<w:sz w:val="18"/>');
    expect(report).toEqual(before);
  });

  it.each([
    [["FML"], ["FMV"]], [["OLV"], ["OLV"]], [["FLV"], ["FLV"]],
    // Owner, 2026-12-01: the columns follow FMV, FLV, OLV, TKV and not the saved order.
    [["TKV"], ["TKV"]], [["TKV", "FML", "OLV", "FLV"], ["FMV", "FLV", "OLV", "TKV"]],
    [["OLV", "FLV", "FML"], ["FMV", "FLV", "OLV"]],
    [[], []], [["bad-method"], []],
  ])("renders only selected columns %j, even with stale method data", async (selected, expected) => {
    // Chosen with the valuation table on, where the picker is visible.
    const report = { lots: [lot], include_valuation_table: true, valuation_methods: selected, valuation_data: { methods: [
      { method: "FML", percentage: 100 }, { method: "OLV", percentage: 77 },
      { method: "FLV", percentage: 52 }, { method: "TKV", percentage: 70 },
    ] } };
    expect(headers(await xmlFor(report))).toEqual([
      "Schedule A", "Asset #", "Year", "Description", "Usage", "Serial Number", ...expected, "Pictures",
    ]);
  });

  // Contract 94770 (2026-10-27): the app and website hide the method picker unless the
  // valuation table is on, and the report was saved with no methods, so its Appraisal
  // report printed no dollar values. That empty list means Fair Market Value.
  it("shows Fair Market Value for methods saved empty with the valuation table off", async () => {
    const report = { lots: [lot], include_valuation_table: false, valuation_methods: [] };
    expect(resolveAssetValuationCodes(report)).toEqual(["FMV"]);
    expect(resolveAssetValuationCodes({ ...report, include_valuation_table: undefined })).toEqual(["FMV"]);
    expect(headers(await xmlFor(report))).toEqual(["Schedule A", "Asset #", "Year", "Description", "Usage", "Serial Number", "FMV", "Pictures"]);
    expect(buildScheduleRows(report)[0].valuations.map((v) => v.value)).toEqual(["CAD 160.00"]);
  });

  it("uses each child's own Title and retains untitled legacy descriptions", () => {
    const rows = buildScheduleRows({ lots: [{ ...lot, items: [
      { title: "Child title", description: "Child narrative" },
      { title: "", description: "Legacy child description" },
    ] }, { title: "", description: "Legacy lot description" }] });
    expect(rows.map((row) => row.description)).toEqual([
      "Child title", "Legacy child description", "Legacy lot description",
    ]);
  });

  it("uses saved percentages, supports TKV and preserves explicit zero amounts", () => {
    const report = { valuation_methods: ["TKV", "OLV", "FLV", "FML"],
      valuation_data: { methods: [{ method: "TKV", percentage: 74 }, { method: "OLV", percentage: "81%" }, { method: "FLV", percentage: 52 }] },
      lots: [{ ...lot, olv: 0 }, { ...lot, estimated_value: 0 }, { ...lot, estimated_value: 101.25 }] };
    const rows = buildScheduleRows(report);
    // Saved as TKV, OLV, FLV, FML; listed FMV, FLV, OLV, TKV (owner, 2026-12-01) with the same amounts.
    expect(rows[0].valuations.map((v) => v.code)).toEqual(["FMV", "FLV", "OLV", "TKV"]);
    expect(rows[0].valuations.map((v) => v.value)).toEqual(["CAD 160.00", "CAD 83.20", "CAD 0.00", "CAD 118.40"]);
    expect(rows[1].valuations.map((v) => v.value)).toEqual(["CAD 0.00", "CAD 0.00", "CAD 0.00", "CAD 0.00"]);
    expect(rows[2].valuations.map((v) => v.value)).toEqual(["CAD 101.25", "CAD 52.65", "CAD 82.01", "CAD 74.93"]);
    expect(buildScheduleRows({ lots: [lot], valuation_methods: ["TKV", "OLV", "FLV"] })[0].valuations.map((v) => v.value)).toEqual(["", "", ""]);
  });

  it("does not duplicate parent method totals into child rows", () => {
    const report = { valuation_methods: ["OLV"], valuation_data: { methods: [{ method: "OLV", percentage: 80 }] },
      lots: [{ ...lot, olv: 128, items: [{ title: "One", estimated_value: 100 }, { title: "Two", estimated_value: 0 }] }] };
    expect(buildScheduleRows(report).map((row) => row.valuations[0].value)).toEqual(["CAD 80.00", "CAD 0.00"]);
  });

  it.each(Array.from({ length: 16 }, (_, mask) => [mask]))("keeps Word and PDF header/body columns aligned for selection %i", async (mask) => {
    const selected = ["FML", "TKV", "OLV", "FLV"].filter((_, i) => mask & (1 << i));
    const report = { lots: [lot], valuation_methods: selected };
    const codes = resolveAssetValuationCodes(report);
    const xml = await xmlFor(report);
    const widths = [...xml.matchAll(/<w:gridCol w:w="(\d+)"/g)].map((m) => Number(m[1]));
    expect(widths).toHaveLength(6 + codes.length);
    expect(widths.reduce((a, b) => a + b, 0)).toBe(14400);
    const template = handlebars.compile(await fs.readFile("src/templates/asset_schedule.html", "utf8"));
    const html = template({ schedule_rows: buildScheduleRows(report), currency_code: "CAD", description_width: 69 - codes.length * 8 });
    const ths = html.match(/<th\b/g) || [];
    const tds = html.match(/<td\b/g) || [];
    expect(ths.length).toBe(3 + codes.length);
    expect(tds.length).toBe(ths.length);
    expect(html).toContain(lot.title);
    expect(html).not.toContain(lot.description);
    expect(html).not.toContain(lot.details);
    expect(html).not.toContain("Estimated Value");
    for (const code of ["FMV", "TKV", "OLV", "FLV"]) {
      expect(html.includes(`class="value-heading">${code}<`)).toBe(codes.includes(code as any));
    }
  });

  it("does not restore stale methods in the certificate, and keeps legacy selection compatibility", () => {
    const valuation_data = { methods: [{ method: "FLV", value: 80 }, { method: "OLV", value: 120 }] };
    expect(resolveSelectedAssetValuationMethods({ valuation_methods: [" fml ", "FMV", "bad"], valuation_data }).map((m) => m.code)).toEqual(["FMV"]);
    expect(resolveSelectedAssetValuationMethods({ valuation_methods: [], include_valuation_table: true, valuation_data })).toEqual([]);
    expect(resolveAssetValuationCodes({ valuation_data })).toEqual(["FLV", "OLV"]);
    expect(resolveAssetValuationCodes({})).toEqual([]);
    expect(resolveSelectedAssetValuationMethods({}).map((m) => m.code)).toEqual(["FLV", "OLV"]);
  });
});
