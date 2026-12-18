/*
 * A merge of several people's reports keeps each person's lots together and
 * names who inspected each lot (owner 2026-12-18; InspectedByChip.tsx).
 */
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import PreviewModal from "./PreviewModal";

const mocks = vi.hoisted(() => ({
  getAssetCategorySpecs: vi.fn(),
  reverseGeocode: vi.fn(),
}));

vi.mock("@/services/assets", () => ({
  getPreviewData: vi.fn(),
  updatePreviewData: vi.fn(),
  submitForApproval: vi.fn(),
  getSubmittedPreviewData: vi.fn(),
  resubmitReport: vi.fn(),
  getAssetCategorySpecs: mocks.getAssetCategorySpecs,
  refreshAssetSpecPdf: vi.fn(),
  uploadPreviewLotImages: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

vi.mock("@/services/browserLocation", () => ({
  BrowserLocationService: { reverseGeocode: mocks.reverseGeocode },
}));

vi.mock("@/services/reportDrafts", () => ({
  ReportDraftService: { promotePreview: vi.fn() },
}));

function mergedPreview(inspectors: Array<string | undefined>) {
  return {
    data: {
      status: "preview",
      grouping_mode: "mixed",
      image_count: 0,
      imageUrls: [],
      preview_data: {
        client_name: "Merged Contract Client",
        location: "Test Yard, Regina",
        currency: "CAD",
        grouping_mode: "mixed",
        is_merged_report: true,
        merged_from_report_ids: ["a", "b"],
        valuation_methods: ["FML"],
        valuation_data: { methods: [{ method: "FML", fullName: "Fair Market Value", percentage: 100 }] },
        lots: inspectors.map((inspector, index) => ({
          lot_id: `merged-${index + 1}`,
          lot_number: String(index + 1),
          mixed_group_index: index + 1,
          title: `Lot ${index + 1}`,
          categories: "Equipment",
          description: "Test lot",
          details: "",
          estimated_value: "CA$1,000",
          sub_mode: "single_lot",
          image_indices: [],
          extra_image_urls: [],
          condition_report_specs: {},
          ...(inspector ? { merge_inspected_by: inspector } : {}),
        })),
      },
    },
  };
}

async function renderPreview(response: ReturnType<typeof mergedPreview>) {
  render(
    <PreviewModal
      isOpen
      reportId="merged-inspectors-preview"
      onClose={vi.fn()}
      loadPreviewDataOverride={vi.fn().mockResolvedValue(response)}
    />
  );
  await screen.findByDisplayValue("Merged Contract Client");
}

describe("Asset preview of a merge of several inspectors' reports", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    mocks.getAssetCategorySpecs.mockReset().mockResolvedValue({ categories: [], specs: [] });
    mocks.reverseGeocode.mockReset().mockResolvedValue({ location: "Test Yard, Regina" });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts each person's lots with a heading and names the inspector on every lot", async () => {
    await renderPreview(mergedPreview(["Jay Francis", "Jay Francis", "Jay Francis", "Chad Guay", "Chad Guay"]));

    expect(screen.getByText("Lots 1 to 3 (3 lots)")).toBeInTheDocument();
    expect(screen.getByText("Lots 4 to 5 (2 lots)")).toBeInTheDocument();
    // One chip per lot, plus one in the heading of that person's lots.
    expect(screen.getAllByLabelText("Inspected by Jay Francis")).toHaveLength(4);
    expect(screen.getAllByLabelText("Inspected by Chad Guay")).toHaveLength(3);
  });

  it("shows no inspector label on a report without names", async () => {
    await renderPreview(mergedPreview([undefined, undefined]));
    expect(screen.queryByLabelText(/^Inspected by /)).not.toBeInTheDocument();
  });
});
