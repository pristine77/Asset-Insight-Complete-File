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
    expect(screen.getByRole("link", { name: /Report & claim/ })).toHaveTextContent("✓");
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
      acv_worksheet: { age_years: 1, components: [] }, replacement_cost_references: "Dealers", imageUrls: ["x"] });
    expect(Object.keys(sent).sort()).toEqual(["acv_worksheet", "betterment_rate", "inspection_date", "photo_captions", "repair_notes", "replacement_cost_references"]);
  });
});
