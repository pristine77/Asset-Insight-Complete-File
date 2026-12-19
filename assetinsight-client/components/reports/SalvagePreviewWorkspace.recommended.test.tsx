/**
 * Owner 2026-12-19: "Can you mark the textbox that is needed to produce a good
 * report so user knows to complete it? Dont make it a blocker if not filler."
 * The boxes a good report needs say "Recommended" while empty, a required box
 * holding "Not provided" asks for the real value, the section list counts
 * what is left to add, and none of it stops a save.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SalvageService, type SalvageReport } from "@/services/salvage";
import { SALVAGE_RECOMMENDED_NOTE, SALVAGE_STAND_IN_NOTE } from "@/lib/salvageRecommendedFields";
import SalvagePreviewWorkspace from "./SalvagePreviewWorkspace";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/services/salvage", async (original) => ({
  ...await original<typeof import("@/services/salvage")>(),
  SalvageService: { getPreview: vi.fn(), savePreview: vi.fn(), submit: vi.fn(), retry: vi.fn(), research: vi.fn() },
}));
vi.mock("@/services/reports", () => ({ ReportsService: { downloadReport: vi.fn() } }));
vi.mock("@/components/forms/salvage/ImageAnnotatorModal", () => ({ default: () => null }));

const report = (data: Record<string, unknown> = {}): SalvageReport => ({
  _id: "salvage-1", file_number: "85944", createdAt: "2026-12-12T10:00:00Z",
  status: "preview", revision: 1, workflow_stage: "preview_ready", downloadable: false,
  imageUrls: ["https://assetinsight.pro/one.jpg"],
  preview_data: {
    file_number: "85944", claim_number: "Not provided", policy_number: "Not provided", report_date: "2026-12-12",
    date_received: "2025-05-01", next_report_due: "2026-12-12", insured_name: "Not provided",
    appraiser_name: "Femi John", appraiser_phone: "3062711527", appraiser_email: "appraiser@example.test",
    adjuster_name: "Not provided", company_name: "Not provided", company_address: "Not provided",
    appraiser_comments: "Desk valuation from photos only.", year: "2019", make: "Apex",
    ...data,
  },
});
async function open(value = report()) {
  vi.mocked(SalvageService.getPreview).mockResolvedValue({ data: value });
  render(<SalvagePreviewWorkspace reportId="salvage-1" />);
  await screen.findByDisplayValue("85944");
}
const nav = () => within(screen.getByRole("navigation", { name: "Report sections" }));

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } });
});

describe("boxes a good Salvage report needs", () => {
  it("marks empty recommended boxes and stand-in values, and leaves filled boxes alone", async () => {
    await open();
    expect(screen.getByLabelText("Date of loss")).toHaveAccessibleDescription(SALVAGE_RECOMMENDED_NOTE);
    expect(screen.getByLabelText("Date of inspection")).toHaveAccessibleDescription(SALVAGE_RECOMMENDED_NOTE);
    expect(screen.getByLabelText("Our opinion – cause of loss")).toHaveAccessibleDescription(SALVAGE_RECOMMENDED_NOTE);
    // Required and filled, but only with a stand-in.
    expect(screen.getByLabelText("Claim number")).toHaveAccessibleDescription(SALVAGE_STAND_IN_NOTE);
    expect(screen.getByLabelText("Company name")).toHaveAccessibleDescription(SALVAGE_STAND_IN_NOTE);
    // Filled with real values: no mark.
    expect(screen.getByLabelText("File number")).not.toHaveAccessibleDescription();
    expect(screen.getByLabelText("Appraiser name")).not.toHaveAccessibleDescription();
    expect(screen.getAllByText("Recommended").length).toBeGreaterThan(5);
  });

  it("counts what is left to add in the section list, apart from required boxes", async () => {
    await open();
    // Date of inspection, date of loss, reported loss type, and three "Not provided".
    expect(screen.getByRole("link", { name: /Report & claim/ })).toHaveTextContent("6 to add");
    expect(screen.getByRole("link", { name: /Cause of loss/ })).toHaveTextContent("1 to add");
    // Unit 1: model, VIN, hour / km reading and damage description (year and make are filled).
    expect(screen.getByRole("link", { name: /Unit 1/ })).toHaveTextContent("4 to add");
    expect(screen.getByRole("link", { name: /Appraiser & contacts/ })).toHaveTextContent("3 to add");
    expect(nav().getByText("Makes the report stronger; you can save without it.")).toBeVisible();

    fireEvent.change(screen.getByLabelText("Claim number"), { target: { value: "CL-2026-88" } });
    fireEvent.change(screen.getByLabelText("Date of loss"), { target: { value: "2026-12-01" } });
    expect(screen.getByRole("link", { name: /Report & claim/ })).toHaveTextContent("4 to add");
    expect(screen.getByLabelText("Claim number")).not.toHaveAccessibleDescription();
    // Filled, the box keeps a quiet Recommended tag (owner 2026-12-19: "mark every box").
    expect(screen.getByLabelText("Date of loss")).toHaveAccessibleDescription("Recommended");
  });

  it("takes N/A typed in a recommended box as the appraiser's answer", async () => {
    await open();
    expect(screen.getByLabelText("Hour / kilometre reading")).toHaveAccessibleDescription(SALVAGE_RECOMMENDED_NOTE);
    fireEvent.change(screen.getByLabelText("Hour / kilometre reading"), { target: { value: "N/A" } });
    expect(screen.getByLabelText("Hour / kilometre reading")).toHaveAccessibleDescription("Recommended");
    expect(screen.getByRole("link", { name: /Unit 1/ })).toHaveTextContent("3 to add");
  });

  // Owner 2026-12-19: "Yes, mark every box".
  it("marks every other box Optional, keeps the red * alone on filled required boxes, and explains all four marks", async () => {
    await open();
    for (const label of ["Unit name", "Licence plate", "Coverage", "Deductible", "Cause of loss – comments", "Procurement notes"]) {
      expect(screen.getByLabelText(label)).toHaveAccessibleDescription("Optional");
    }
    fireEvent.click(screen.getByRole("tab", { name: /Inspection & damage/ }));
    expect(screen.getByLabelText("Repairable")).toHaveAccessibleDescription("Optional");
    expect(screen.getByLabelText("Pre-existing damage")).toHaveAccessibleDescription("Optional");
    expect(screen.getByLabelText("Report date")).not.toHaveAccessibleDescription();
    expect(nav().getByText("Needed to create the report.")).toBeVisible();
    expect(nav().getByText("Filled by the software; check it and edit as needed.")).toBeVisible();
    expect(nav().getByText("May stay blank; the report prints N/A or leaves it out.")).toBeVisible();
  });

  it("never stops a save for a recommended box", async () => {
    await open();
    fireEvent.change(screen.getByLabelText("Appraiser comments"), { target: { value: "Desk valuation from four photos." } });
    vi.mocked(SalvageService.savePreview).mockResolvedValue({ data: report({ appraiser_comments: "Desk valuation from four photos." }) });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save changes" })));
    expect(SalvageService.savePreview).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Fill the required/)).toBeNull();
  });
});
