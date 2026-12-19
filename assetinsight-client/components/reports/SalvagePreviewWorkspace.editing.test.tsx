/**
 * Owner, 2026-12-05: "user can edit every section / money values of report in
 * preview, regenerate and produce". The new report parts (inspection date,
 * betterment %, estimate notes, photo captions, the ACV worksheet) are edited
 * here and saved; Save & regenerate saves and then creates the files from the
 * saved revision; empty required boxes stop both.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SalvageService, salvageEditableData, type SalvageReport } from "@/services/salvage";
import type { SalvageAssessmentInputs, SalvageAssessmentV2 } from "@/lib/salvageAssessment";
import SalvagePreviewWorkspace from "./SalvagePreviewWorkspace";

const navigation = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("@/services/salvage", async (original) => ({
  ...await original<typeof import("@/services/salvage")>(),
  SalvageService: { getPreview: vi.fn(), savePreview: vi.fn(), submit: vi.fn(), retry: vi.fn(), research: vi.fn() },
}));
vi.mock("@/services/reports", () => ({ ReportsService: { downloadReport: vi.fn() } }));
vi.mock("@/components/forms/salvage/ImageAnnotatorModal", () => ({ default: () => null }));

const report = (overrides: Partial<SalvageReport> = {}): SalvageReport => ({
  _id: "salvage-1", file_number: "CLAIM-157", createdAt: "2026-12-01T10:00:00Z",
  status: "preview", revision: 2, workflow_stage: "preview_ready", downloadable: false,
  imageUrls: ["https://assetinsight.pro/one.jpg", "https://assetinsight.pro/two.jpg"],
  preview_data: {
    file_number: "CLAIM-157", claim_number: "CL-1", report_date: "2026-12-01", appraiser_comments: "Notes",
    repair_items: [{ name: "Door", sku: "D-1", quantity: 1, unit_price: 100, line_total: 100 }],
    labour_breakdown: [{ task: "Fit door", hours: 2, rate_per_hour: 50, line_total: 100 }],
  },
  ...overrides,
});
/** A researched report: parts 400 and labour 200 from the research, the labour line estimated by the software. */
function researched(): SalvageReport {
  const inputs: SalvageAssessmentInputs = {
    year: 2018, make: "Ford", model: "F-150", trim: null, powertrain: null, vin: null, odometer: null, odometerUnit: null,
    province: "ON", market: null, effectiveDate: null, lossType: null, condition: null, damageDescription: null,
    documentedBrand: null, brandProvince: null, brandEvidenceRef: null, currency: "CAD",
    repairItems: [{ description: "Front bumper", quantity: 1, unitPrice: 400, referenceIds: [], appraiserReason: "Dealer quote." }],
    labourItems: [{ description: "Replace bumper", hours: 2, rate: null, referenceIds: [], appraiserReason: "Software estimate from photo 1; check before relying on it.", estimate: "software" }],
    labourRate: 100, charges: [], sellerCosts: { fees: null, transport: null, storage: null, disposal: null },
    suppliedComparables: [], suppliedReferences: [], overrides: { preLoss: null, asIs: null },
  };
  const conclusion = { amount: null, low: null, high: null, currency: "CAD" as const, priceBasis: null, status: "insufficient_evidence" as const,
    comparableIds: [], method: "Not enough comparables", referenceIds: [] };
  const assessment: SalvageAssessmentV2 = {
    schemaVersion: 2, generatedAt: "2026-12-01T10:00:00Z", inputs, researchedInputs: structuredClone(inputs), stale: false,
    photoFindings: [], candidates: [], comparables: [], references: [], valuations: { preLoss: conclusion, asIs: conclusion },
    repairs: { parts: [{ ...inputs.repairItems[0], total: 400 }], labour: [{ ...inputs.labourItems[0], total: 200 }], charges: [],
      partsTotal: 400, labourTotal: 200, chargesTotal: null, knownSubtotal: 600, total: 600, status: "complete" },
    netRecovery: { gross: null, deductions: { ...inputs.sellerCosts }, knownDeductions: 0, total: null, status: "incomplete", formula: "Gross minus seller costs" },
    limitations: [], research: {},
  };
  return report({ preview_data: { ...report().preview_data, assessment, shop_supplies_rate: 10, tax_rate: 13, software_drafts: { tax_rate: 13 } } });
}
async function open(value = report()) {
  vi.mocked(SalvageService.getPreview).mockResolvedValue({ data: value });
  render(<SalvagePreviewWorkspace reportId="salvage-1" />);
  await screen.findByDisplayValue("CLAIM-157");
}
const tab = (name: RegExp) => fireEvent.click(screen.getByRole("tab", { name }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } });
});

describe("Editing the Salvage report in its preview", () => {
  it("saves, then creates the report files from the saved revision, in one step", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Date of inspection"), { target: { value: "2026-11-24" } });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    vi.mocked(SalvageService.submit).mockResolvedValue({ data: report({ revision: 3, status: "processing", workflow_stage: "generating_files", files_generating: true }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save & regenerate report" })));
    expect(SalvageService.savePreview).toHaveBeenCalledWith("salvage-1", expect.objectContaining({ inspection_date: "2026-11-24" }), 2);
    expect(SalvageService.submit).toHaveBeenCalledWith("salvage-1", 3, false);
    expect(navigation.push).toHaveBeenLastCalledWith("/salvage/status/salvage-1");
  });

  it("keeps the saved edits when the files could not be started, and says so", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Follow-up"), { target: { value: "Upon Request" } });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3, preview_data: { ...report().preview_data, follow_up: "Upon Request" } }) });
    vi.mocked(SalvageService.submit).mockRejectedValue(new Error("Approval is closed"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save & regenerate report" })));
    expect(screen.getByRole("alert")).toHaveTextContent("Your changes were saved, but new report files were not started: Approval is closed");
    expect(screen.getByText("Saved revision 3")).toBeVisible();
    expect(screen.getByRole("button", { name: "Submit report" })).toBeEnabled();
  });

  it("stops both saves while a required box is empty and names it", async () => {
    await open(report({ preview_data: { ...report().preview_data, policy_number: "P-1", date_received: "2026-11-30", next_report_due: "2026-12-30", insured_name: "Prairie Haul" } }));
    // Every required box is filled; only recommended ones are left, which never block (owner 2026-12-19).
    expect(screen.getByRole("link", { name: /Report & claim/ })).toHaveTextContent("3 to add");
    fireEvent.change(screen.getByLabelText("Claim number"), { target: { value: " " } });
    expect(within(screen.getByRole("navigation", { name: "Report sections" })).getByText("1 left")).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save & regenerate report" })));
    expect(screen.getByRole("alert")).toHaveTextContent("Fill the required box before saving: Claim number.");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).not.toHaveBeenCalled();
    expect(SalvageService.submit).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Claim number")).toHaveAttribute("aria-invalid", "true");
  });

  it("takes a betterment % off each part and totals the estimate as the report prints it", async () => {
    await open();
    tab(/Repair estimate/);
    fireEvent.change(screen.getByLabelText(/Betterment on parts/), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Taxes"), { target: { value: "5" } });
    expect(screen.getByLabelText(/Less betterment/)).toHaveValue("$10.00");
    // 100 parts − 10 betterment + 100 labour + 5 taxes
    expect(screen.getByLabelText("Total repair estimate")).toHaveValue("$195.00");
    expect(screen.getByLabelText("Part #")).toHaveValue("D-1");
    fireEvent.change(screen.getByLabelText("Estimate notes"), { target: { value: "GST is the responsibility of the insured." } });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenCalledWith("salvage-1", expect.objectContaining({
      betterment_rate: 10, repair_estimate: { taxes: 5 }, repair_notes: "GST is the responsibility of the insured.",
    }), 2);
  });

  it("preserves explicit zero amounts when the estimate also has rates", async () => {
    await open(report({ preview_data: { ...report().preview_data, shop_supplies_rate: 10, tax_rate: 13,
      repair_summary: { taxes: 5 }, repair_estimate: { shop_supplies: 20, taxes: 25 } } }));
    tab(/Repair estimate/);
    const taxes = screen.getByRole("spinbutton", { name: /^Taxes/ });
    const supplies = screen.getByRole("spinbutton", { name: /^Shop supplies(?! \()/ });
    expect(taxes).toHaveValue(5);
    expect(screen.getByLabelText("Total repair estimate")).toHaveValue("$225.00");

    fireEvent.change(taxes, { target: { value: "0" } });
    fireEvent.change(supplies, { target: { value: "" } });
    expect(screen.getByLabelText("Total repair estimate")).toHaveValue("$210.00");
    fireEvent.change(supplies, { target: { value: "0" } });
    expect(screen.getByLabelText("Total repair estimate")).toHaveValue("$200.00");

    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenCalledWith("salvage-1", expect.objectContaining({
      repair_estimate: { taxes: 0, shop_supplies: 0 }, repair_summary: { taxes: 0, shop_supplies: 0 },
    }), 2);
  });

  it("captions photos in order", async () => {
    await open();
    tab(/Photos/);
    fireEvent.change(screen.getByLabelText("Caption for photo 2"), { target: { value: "Rear bumper." } });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(vi.mocked(SalvageService.savePreview).mock.calls[0][1]).toMatchObject({ photo_captions: ["", "Rear bumper."] });
  });

  it("works out the ACV worksheet and can use its rounded value as the Actual Cash Value", async () => {
    await open();
    tab(/Valuation/);
    fireEvent.click(screen.getByRole("button", { name: /Add component/ }));
    fireEvent.change(screen.getByLabelText("Age (years)"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Component 1"), { target: { value: "Mixer drum" } });
    fireEvent.change(screen.getByLabelText("Component 1 replacement cost"), { target: { value: "142475" } });
    fireEvent.change(screen.getByLabelText("Component 1 annual rate"), { target: { value: "8.9" } });
    // 142,475 × 0.911³ = 107,719.37, rounded to 107,700
    expect(screen.getAllByText("$107,719.37").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /Use as Actual Cash Value/ }));
    expect(screen.getByLabelText("Actual Cash Value")).toHaveValue(107700);
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(vi.mocked(SalvageService.savePreview).mock.calls[0][1]).toMatchObject({
      actual_cash_value: 107700,
      acv_worksheet: { age_years: 3, components: [{ name: "Mixer drum", replacement_cost: 142475, annual_rate: 8.9 }] },
    });
  });

  it("sends the new report fields with Save changes", () => {
    const sent = salvageEditableData({ inspection_date: "2026-11-24", photo_captions: ["Plate"], betterment_rate: 6, repair_notes: "PST n/a",
      acv_worksheet: { age_years: 1, components: [] }, replacement_cost_references: "Dealers", imageUrls: ["x"],
      shop_supplies_rate: 5, tax_rate: 13, software_drafts: { tax_rate: 13, repair_notes: "PST n/a" } });
    expect(Object.keys(sent).sort()).toEqual(["acv_worksheet", "betterment_rate", "inspection_date", "photo_captions", "repair_notes", "replacement_cost_references", "shop_supplies_rate", "tax_rate"]);
  });

  it("never sends back what the software drafted, for the report or a unit", () => {
    const sent = salvageEditableData({ appraiser_comments: "Notes", software_drafts: { appraiser_comments: "Notes" },
      additional_units: [{ id: "u2", tax_rate: 11, shop_supplies_rate: null, software_drafts: { tax_rate: 11 } }, { research: false }] });
    expect(sent).toEqual({ appraiser_comments: "Notes", additional_units: [{ id: "u2", tax_rate: 11, shop_supplies_rate: null }, { research: false }] });
  });
});

/*
  Owner, 2026-12-05: the software drafts sections from the photos (captions,
  estimate notes, the appraiser's comments, the repair tax rate, repair lines);
  the preview tags each until the appraiser edits it, and the repair total uses
  the shop supplies and tax rates where no amount is typed.
*/
describe("Software drafts and repair rates in the preview", () => {
  const drafts = {
    appraiser_comments: "Front-end collision damage seen in the photos.", repair_notes: "PST is not applicable.", tax_rate: 13,
    photo_captions: ["Identification plate.", "Front bumper."],
  };
  const drafted = (extra: Record<string, unknown> = {}) => report({ preview_data: {
    ...report().preview_data, appraiser_comments: "Front-end collision damage seen in the photos.  ", repair_notes: "PST is not applicable.", tax_rate: 13,
    photo_captions: ["Identification   plate.", "Rear bumper."], software_drafts: drafts, ...extra,
  } });
  const labelOf = (id: string) => document.querySelector(`label[for="${id}"]`);
  // Each box's tag is its description (owner 2026-12-19: "mark every box").
  const box = (id: string) => document.getElementById(id)!;
  const note = () => screen.queryByRole("note");

  it("tags each section still as the software drafted it, until it is edited", async () => {
    await open(drafted());
    expect(note()).toHaveTextContent("Sections marked Software draft were written by the software from the photos. Check or edit them, then Save & regenerate report.");
    expect(screen.getByLabelText("Appraiser comments")).toHaveAccessibleDescription("Software draft");
    tab(/Repair estimate/);
    expect(box("salvage-repair_notes")).toHaveAccessibleDescription(/^Software draft/);
    expect(box("salvage-tax_rate")).toHaveAccessibleDescription(/^Software draft/);
    tab(/Photos/);
    // Caption 1 matches once its spaces are evened out; caption 2 was changed.
    expect(screen.getByLabelText("Caption for photo 1")).toHaveAccessibleDescription("Software draft");
    expect(screen.getByLabelText("Caption for photo 2")).toHaveAccessibleDescription("Optional");

    fireEvent.change(screen.getByLabelText("Appraiser comments"), { target: { value: "Front-end collision damage, confirmed on site." } });
    expect(screen.getByLabelText("Appraiser comments")).not.toHaveAccessibleDescription();
    fireEvent.change(screen.getByLabelText("Caption for photo 1"), { target: { value: "VIN plate." } });
    expect(screen.getByLabelText("Caption for photo 1")).toHaveAccessibleDescription("Optional");
    tab(/Repair estimate/);
    fireEvent.change(screen.getByLabelText("Estimate notes", { exact: false }), { target: { value: "GST is the responsibility of the insured." } });
    expect(box("salvage-repair_notes")).not.toHaveAccessibleDescription(/Software draft/);
    expect(note()).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "12" } });
    expect(box("salvage-tax_rate")).not.toHaveAccessibleDescription(/Software draft/);
    expect(note()).not.toBeInTheDocument();
    // Typing the drafted rate again is the draft again.
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "13" } });
    expect(box("salvage-tax_rate")).toHaveAccessibleDescription(/^Software draft/);

    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    const sent = vi.mocked(SalvageService.savePreview).mock.calls[0][1];
    expect(sent).toMatchObject({ tax_rate: 13, repair_notes: "GST is the responsibility of the insured.", photo_captions: ["VIN plate.", "Rear bumper."] });
    expect(salvageEditableData(sent)).not.toHaveProperty("software_drafts");
  });

  it("shows no tag or note for a report the software drafted nothing for", async () => {
    await open(report({ preview_data: { ...report().preview_data, tax_rate: 13, repair_notes: "PST is not applicable." } }));
    expect(note()).not.toBeInTheDocument();
    expect(screen.queryByText("Software draft")).not.toBeInTheDocument();
  });

  it("works out shop supplies and taxes from their rates, and a typed amount wins", async () => {
    await open();
    tab(/Repair estimate/);
    const total = () => screen.getByLabelText("Total repair estimate");
    fireEvent.change(screen.getByLabelText(/Shop supplies \(% of labour\)/), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "13" } });
    // 100 parts + 100 labour + 10 shop supplies (10% of labour) + 27.30 taxes (13% of 210)
    expect(total()).toHaveValue("$237.30");
    expect(labelOf("salvage-estimate-taxes")).toHaveTextContent("Leave blank to use the rate: 13% = $27.30");
    fireEvent.change(screen.getByLabelText(/^Taxes/), { target: { value: "5" } });
    expect(total()).toHaveValue("$215.00");
    fireEvent.change(screen.getByLabelText(/^Taxes/), { target: { value: "" } });
    expect(total()).toHaveValue("$237.30");
    fireEvent.change(screen.getByLabelText(/^Shop supplies(?! \()/), { target: { value: "4" } });
    // 100 + 100 + 4, then 13% of 204
    expect(total()).toHaveValue("$230.52");
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "" } });
    expect(total()).toHaveValue("$204.00");
    expect(labelOf("salvage-estimate-taxes")).not.toHaveTextContent("Leave blank");
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenCalledWith("salvage-1", expect.objectContaining({ shop_supplies_rate: 10, tax_rate: null }), 2);
  });

  it("totals a researched unit 1 with its rates, and its drafted lines keep the note until checked", async () => {
    await open(researched());
    const figure = () => within(screen.getByRole("region", { name: "Report figures" })).getByText("Repair estimate").nextElementSibling;
    // 400 parts + 200 labour + 20 shop supplies (10% of labour) + 80.60 taxes (13% of 620)
    expect(figure()).toHaveTextContent("$700.60");
    tab(/Repair estimate/);
    expect(screen.getByLabelText(/Shop supplies \(% of labour\)/)).toHaveValue(10);
    expect(box("unit1-tax_rate")).toHaveAccessibleDescription(/^Software draft/);
    // A typed amount wins over its rate, even 0.
    fireEvent.change(screen.getByLabelText(/^Taxes/), { target: { value: "0" } });
    expect(figure()).toHaveTextContent("$620.00");
    fireEvent.change(screen.getByLabelText(/^Taxes/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "5" } });
    expect(figure()).toHaveTextContent("$651.00");
    expect(box("unit1-tax_rate")).not.toHaveAccessibleDescription(/Software draft/);
    // The software's labour line still needs checking.
    expect(note()).toBeInTheDocument();
    tab(/Research/);
    fireEvent.click(screen.getByRole("button", { name: "Mark checked labour 1" }));
    expect(note()).not.toBeInTheDocument();
  });

  it("signs the report with a drawn signature, and Clear goes back to the uploaded one (owner, 2026-12-05)", async () => {
    const ink = { clearRect: vi.fn(), beginPath: vi.fn(), arc: vi.fn(), fill: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), stroke: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ink as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,U0lHTkVE");
    Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", { configurable: true, value: () => undefined });
    await open();
    expect(screen.getByText(/Left empty, the signature uploaded in Settings → Appraiser profile is used/)).toBeVisible();
    const pad = screen.getByLabelText("Draw appraiser signature");
    fireEvent.pointerDown(pad, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(pad, { clientX: 40, clientY: 20, pointerId: 1 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 3, preview_data: { ...report().preview_data, appraiser_signature_data_url: "data:image/png;base64,U0lHTkVE" } }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenLastCalledWith("salvage-1", expect.objectContaining({ appraiser_signature_data_url: "data:image/png;base64,U0lHTkVE" }), 2);
    expect(await screen.findByText("Printed in the report once the preview is saved.")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ revision: 4 }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenLastCalledWith("salvage-1", expect.objectContaining({ appraiser_signature_data_url: "" }), 3);
    expect(salvageEditableData({ appraiser_signature_data_url: "data:image/png;base64,U0lHTkVE" })).toEqual({ appraiser_signature_data_url: "data:image/png;base64,U0lHTkVE" });
    vi.restoreAllMocks();
  });
});
