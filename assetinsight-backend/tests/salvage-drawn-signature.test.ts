import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import sharp from "sharp";
import PizZip from "pizzip";
import { SALVAGE_SIGNATURE_MAX_BYTES, salvageSignatureDataUrl } from "../src/service/salvageAppraisalFields.js";
import { editableSalvageData, salvageSnapshot } from "../src/service/salvageWorkflowService.js";
import { hasSalvageAppraisalFields } from "../src/service/salvageAppraisalExport.js";
import { salvageReportSignature } from "../src/service/salvageAppendixPages.js";
import { generateSalvageDocx } from "../src/service/docx/salvageDocxBuilder.js";

/*
  The signature drawn in the Salvage preview (owner, 2026-12-05: "E-signature
  like Asset Appraisal? ... Yes, add it"). It is saved with the report, signs
  the Report Summary and Certification in the PDF and Word report, and an
  empty box leaves the appraiser profile's uploaded signature in use.
*/

/** What the website's and app's signature boxes send: a transparent 900x260 PNG with ink. */
async function drawn(ink = { width: 300, height: 60 }) {
  const stroke = await sharp({ create: { width: ink.width, height: ink.height, channels: 4, background: "#111827" } }).png().toBuffer();
  const png = await sharp({ create: { width: 900, height: 260, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: stroke, left: 120, top: 90 }]).png().toBuffer();
  return `data:image/png;base64,${png.toString("base64")}`;
}
const fromDataUri = (uri: string) => Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
const profileUrl = "https://signature.test/uploaded.png";

afterEach(() => vi.restoreAllMocks());

describe("the drawn signature field", () => {
  it("accepts a PNG or JPEG drawing and clears on an empty value", async () => {
    const signature = await drawn();
    expect(salvageSignatureDataUrl(signature)).toBe(signature);
    expect(salvageSignatureDataUrl(signature.replace("data:image/png", "data:image/PNG"))).toBe(signature);
    expect(salvageSignatureDataUrl("data:image/jpeg;base64,/9j/4AAQ")).toBe("data:image/jpeg;base64,/9j/4AAQ");
    expect(salvageSignatureDataUrl("")).toBe("");
    expect(salvageSignatureDataUrl(null)).toBe("");
  });

  it.each([
    ["a web address", "https://example.test/signature.png"],
    ["another image type", "data:image/gif;base64,R0lGODlh"],
    ["an SVG", "data:image/svg+xml;base64,PHN2Zz4="],
    ["non-image bytes with a PNG data URL", "data:image/png;base64,bm90IGFuIGltYWdl"],
    ["plain text", "my signature"],
    ["a number", 42],
  ])("refuses %s", (_label, value) => {
    expect(() => salvageSignatureDataUrl(value)).toThrow("PNG or JPEG");
  });

  it("refuses a drawing larger than 300 KB", () => {
    const big = `data:image/png;base64,${Buffer.alloc(SALVAGE_SIGNATURE_MAX_BYTES + 1, 1).toString("base64")}`;
    expect(() => salvageSignatureDataUrl(big)).toThrow("too large");
  });

  it("is saved from the preview, kept in the snapshot and cleared with an empty value", async () => {
    const signature = await drawn();
    expect(editableSalvageData({ appraiser_signature_data_url: signature }).appraiser_signature_data_url).toBe(signature);
    expect(salvageSnapshot({ preview_data: { appraiser_signature_data_url: signature } }).appraiser_signature_data_url).toBe(signature);
    expect(editableSalvageData({ appraiser_signature_data_url: "" }).appraiser_signature_data_url).toBe("");
    expect(() => editableSalvageData({ appraiser_signature_data_url: "https://example.test/x.png" })).toThrow("PNG or JPEG");
  });

  it("never moves an older report to the appraisal layout by itself", async () => {
    expect(hasSalvageAppraisalFields({ appraiser_signature_data_url: await drawn() })).toBe(false);
  });
});

describe("the signature that signs the report", () => {
  it("uses the drawn signature, trimmed to its ink on white, before the uploaded one", async () => {
    const get = vi.spyOn(axios, "get");
    const signature = await salvageReportSignature({ appraiser_signature_data_url: await drawn(), appraiser_profile: { signatureUrl: profileUrl } });
    expect(signature.startsWith("data:image/png;base64,")).toBe(true);
    const meta = await sharp(fromDataUri(signature)).metadata();
    expect([meta.width, meta.height]).toEqual([300, 60]);
    // Flattened on white, so it prints the same on any page background.
    expect((await sharp(fromDataUri(signature)).stats()).isOpaque).toBe(true);
    expect(get).not.toHaveBeenCalled();
  });

  it("uses the appraiser profile's uploaded signature when the box is empty", async () => {
    const uploaded = await sharp({ create: { width: 200, height: 80, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const get = vi.spyOn(axios, "get").mockResolvedValue({ data: uploaded, status: 200, headers: {} });
    const signature = await salvageReportSignature({ appraiser_signature_data_url: "", appraiser_profile: { signatureUrl: profileUrl } });
    expect(get).toHaveBeenCalledWith(profileUrl, expect.anything());
    expect((await sharp(fromDataUri(signature)).metadata()).width).toBe(200);
  });

  it("falls back to the uploaded signature when the drawing cannot be read", async () => {
    const uploaded = await sharp({ create: { width: 200, height: 80, channels: 3, background: "#ffffff" } }).png().toBuffer();
    vi.spyOn(axios, "get").mockResolvedValue({ data: uploaded, status: 200, headers: {} });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const signature = await salvageReportSignature({ appraiser_signature_data_url: "data:image/png;base64,bm90IGFuIGltYWdl", appraiser_profile: { signatureUrl: profileUrl } });
    expect((await sharp(fromDataUri(signature)).metadata()).width).toBe(200);
  });

  it("leaves the line blank when there is neither", async () => {
    expect(await salvageReportSignature({})).toBe("");
    expect(await salvageReportSignature({ appraiser_profile: { name: "No signature" } })).toBe("");
  });

  it("prints the drawn signature in the Word report without an uploaded one", async () => {
    const report = {
      report_number: 1, language: "en", currency: "CAD", report_date: "2026-12-05", file_number: "SIGN-1", appraiser_name: "Test Appraiser",
      item_type: "Tractor", make: "Make", actual_cash_value: 100, value_basis: "acv", imageUrls: [],
      appraiser_profile: { name: "Test Appraiser" }, appraiser_signature_data_url: await drawn(),
    };
    const xml = new PizZip(await generateSalvageDocx(report)).file("word/document.xml")!.asText();
    expect(xml).toContain('descr="Appraiser signature"');
    const unsigned = new PizZip(await generateSalvageDocx({ ...report, appraiser_signature_data_url: "" })).file("word/document.xml")!.asText();
    expect(unsigned).not.toContain('descr="Appraiser signature"');
  });
});
