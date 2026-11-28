/*
 * Asset preview Report Statistics show Videos right after Images (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video"), each
 * distinct lot video once, and 0 when the report has none.
 */
import { render, screen, within } from "@testing-library/react";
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

function previewWithLots(lots: Array<Record<string, unknown>>, imageCount: number) {
  return {
    data: {
      status: "preview",
      grouping_mode: "single_lot",
      image_count: imageCount,
      imageUrls: [],
      preview_data: {
        client_name: "Video Count Client",
        location: "Test Yard, Regina",
        currency: "CAD",
        grouping_mode: "single_lot",
        valuation_methods: ["FML"],
        valuation_data: { methods: [{ method: "FML", fullName: "Fair Market Value", percentage: 100 }] },
        lots: lots.map((lot, index) => ({
          lot_number: String(index + 1),
          title: `Lot ${index + 1}`,
          categories: "Equipment",
          description: "Test lot",
          details: "",
          estimated_value: "CA$1,000",
          sub_mode: "single_lot",
          image_indices: [],
          extra_image_urls: [],
          condition_report_specs: {},
          ...lot,
        })),
      },
    },
  };
}

function statistics() {
  const heading = screen.getByText(/Report Statistics/);
  const box = heading.parentElement;
  if (!box) throw new Error("Report Statistics has no container");
  return within(box);
}

async function renderPreview(response: ReturnType<typeof previewWithLots>) {
  render(
    <PreviewModal
      isOpen
      reportId="video-count-preview"
      onClose={vi.fn()}
      loadPreviewDataOverride={vi.fn().mockResolvedValue(response)}
    />
  );
  await screen.findByDisplayValue("Video Count Client");
}

describe("Asset preview Report Statistics videos", () => {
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

  it("shows Videos after Images, counting each distinct lot video once", async () => {
    await renderPreview(
      previewWithLots(
        [
          { video_urls: ["https://cdn.test/a.mp4", "https://cdn.test/b.mp4"] },
          { video_urls: ["https://cdn.test/a.mp4", ""] },
          {},
        ],
        7
      )
    );
    const stats = statistics();
    const videoTile = screen.getByTestId("asset-preview-video-count");
    expect(within(videoTile).getByText("Videos")).toBeInTheDocument();
    expect(within(videoTile).getByText("2")).toBeInTheDocument();

    const labels = stats.getAllByText(/^(Total Lots|Images|Videos)$/).map((node) => node.textContent);
    expect(labels).toEqual(["Total Lots", "Images", "Videos"]);
    expect(stats.getByText("Total Lots").previousElementSibling).toHaveTextContent("3");
    expect(stats.getByText("Images").previousElementSibling).toHaveTextContent("7");
  });

  it("shows 0 Videos when no lot has a video", async () => {
    await renderPreview(previewWithLots([{}, { video_urls: [] }], 4));
    const videoTile = screen.getByTestId("asset-preview-video-count");
    expect(within(videoTile).getByText("Videos")).toBeInTheDocument();
    expect(within(videoTile).getByText("0")).toBeInTheDocument();
  });
});
