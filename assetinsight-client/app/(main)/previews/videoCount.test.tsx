/*
 * The Previews queue shows Videos beside Lots and Images (owner, 2026-11-27:
 * "anywhere there is a count of Lot, Images, you add Video"): on each Lot
 * Listing card, from the queue summary's video_count, and on each saved draft's
 * line, from its media. Videos show even at 0.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LotListing } from "@/services/lotListing";
import type { ReportDraftMediaDescriptor, ReportDraftRecord } from "@/services/reportDrafts";
import PreviewsPage from "./page";

const mocks = vi.hoisted(() => ({
  getAssetReports: vi.fn(),
  getLotListings: vi.fn(),
  listDrafts: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/reports/InitialPreviewRetry", () => ({ default: () => null }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/services/salvage", async (original) => ({
  ...await original<typeof import("@/services/salvage")>(),
  SalvageService: { getReports: vi.fn().mockResolvedValue({ data: [] }) },
}));
vi.mock("@/services/assets", () => ({
  getAssetReports: mocks.getAssetReports,
  getSubmittedReports: vi.fn().mockResolvedValue({ data: [] }),
  deleteAssetReport: vi.fn(),
  resubmitReport: vi.fn(),
}));
vi.mock("@/services/lotListing", () => ({
  getLotListings: mocks.getLotListings,
  getSubmittedLotListings: vi.fn().mockResolvedValue({ data: [] }),
  deleteLotListing: vi.fn(),
  resubmitLotListing: vi.fn(),
}));
vi.mock("@/services/realEstate", () => ({
  RealEstateService: { getReports: vi.fn().mockResolvedValue({ data: [] }), deleteReport: vi.fn() },
}));
vi.mock("@/services/reportDrafts", () => ({
  ReportDraftService: { list: mocks.listDrafts, promotePreview: vi.fn(), processPreview: vi.fn() },
  draftKindForRecord: (draft: { type: string }) => (draft.type === "lotListing" ? "lot-listing" : "asset"),
}));

function lotListing(id: string, contractNo: string, counts: { lot_count: number; image_count: number; video_count?: number }) {
  return {
    _id: id,
    user: "user-1",
    status: "preview",
    workflow_stage: "preview_ready",
    details: { contract_no: contractNo, currency: "CAD" },
    imageUrls: [],
    createdAt: "2026-11-26T09:00:00.000Z",
    updatedAt: "2026-11-26T09:30:00.000Z",
    ...counts,
  } as LotListing;
}

function media(slot: ReportDraftMediaDescriptor["slot"], mimeType: string, index: number): ReportDraftMediaDescriptor {
  return { clientFileId: `${slot}-${index}`, slot, index, name: `${slot}-${index}`, mimeType, size: 10, lastModified: 0 };
}

/** The details list of the card titled "Contract `contractNo`" (owner, 2026-11-28). */
function cardFields(contractNo: string) {
  const row = screen.getByRole("heading", { name: `Contract ${contractNo}` }).closest("li");
  if (!row) throw new Error(`No card for ${contractNo}`);
  const list = row.querySelector("dl");
  if (!list) throw new Error(`No details on ${contractNo}`);
  return Array.from(list.querySelectorAll("dt")).map((term) => [term.textContent, term.nextElementSibling?.textContent]);
}

describe("Previews video counts", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/previews");
    mocks.getAssetReports.mockReset().mockResolvedValue({ data: [] });
    mocks.getLotListings.mockReset().mockResolvedValue({
      data: [
        lotListing("with-videos", "CTR-VIDEOS", { lot_count: 4, image_count: 18, video_count: 3 }),
        // A server that predates video_count still shows Videos, as 0.
        lotListing("older-server", "CTR-OLDER", { lot_count: 2, image_count: 6 }),
      ],
    });
    mocks.listDrafts.mockReset().mockResolvedValue([]);
  });

  it("shows Videos after Images on each Lot Listing card", async () => {
    render(<PreviewsPage />);
    await screen.findByRole("heading", { name: "Contract CTR-VIDEOS" });
    expect(cardFields("CTR-VIDEOS")).toEqual([
      ["Lots", "4"],
      ["Currency", "CAD"],
      ["Images", "18"],
      ["Videos", "3"],
    ]);
    expect(cardFields("CTR-OLDER")).toContainEqual(["Videos", "0"]);
  });

  it("names a draft's videos after its images, a video MIME type included", async () => {
    const draft: ReportDraftRecord = {
      _id: "draft-videos",
      user: "user-1",
      clientDraftId: "client-draft-videos",
      type: "lotListing",
      storageMode: "r2_media",
      revision: 1,
      contractNo: "CTR-DRAFT",
      title: "Draft with videos",
      formData: {},
      lots: [{ id: "a" }, { id: "b" }],
      media: [
        media("main", "image/jpeg", 0),
        media("extra", "image/jpeg", 1),
        media("main", "image/png", 2),
        media("video", "video/mp4", 3),
        media("main", "video/quicktime", 4),
      ],
      previewStatus: "idle",
      createdAt: "2026-11-26T08:00:00.000Z",
      updatedAt: "2026-11-26T08:30:00.000Z",
    } as ReportDraftRecord;
    const noVideo = { ...draft, _id: "draft-photos", clientDraftId: "client-draft-photos", title: "Draft photos only",
      lots: [{ id: "a" }], media: [media("main", "image/jpeg", 0)] } as ReportDraftRecord;
    mocks.listDrafts.mockResolvedValue([draft, noVideo]);

    render(<PreviewsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: /Draft Previews/i }));

    const withVideos = (await screen.findByRole("heading", { name: "Draft with videos" })).closest("li") as HTMLElement;
    expect(within(withVideos).getByText(/Contract: CTR-DRAFT/)).toHaveTextContent("2 lots · 3 images · 2 videos · Updated");

    const photosOnly = screen.getByRole("heading", { name: "Draft photos only" }).closest("li") as HTMLElement;
    expect(within(photosOnly).getByText(/Contract: CTR-DRAFT/)).toHaveTextContent("1 lot · 1 image · 0 videos · Updated");
  });
});
