/*
 * Every Previews card leads with its contract number (owner, 2026-11-28:
 * "do 5-9"): the title reads "Contract 825956" and the customer sits on a
 * smaller muted line under it. Before, Lot Listing cards showed the contract
 * and Asset cards the customer. A report with no contract keeps the title it
 * had, so no card is blank.
 */
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PreviewsPage from "./page";

const mocks = vi.hoisted(() => ({
  getAssetReports: vi.fn(),
  getLotListings: vi.fn(),
  getRealEstateReports: vi.fn(),
  getSalvageReports: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/reports/InitialPreviewRetry", () => ({ default: () => null }));
vi.mock("@/components/ui/toast", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/services/salvage", async (original) => ({
  ...await original<typeof import("@/services/salvage")>(),
  SalvageService: { getReports: mocks.getSalvageReports },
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
  RealEstateService: { getReports: mocks.getRealEstateReports, deleteReport: vi.fn() },
}));
vi.mock("@/services/reportDrafts", () => ({
  ReportDraftService: { list: vi.fn().mockResolvedValue([]), promotePreview: vi.fn(), processPreview: vi.fn() },
  draftKindForRecord: (draft: { type: string }) => (draft.type === "lotListing" ? "lot-listing" : "asset"),
}));

/** A queue row shaped like the server's preview summary (previewQueueSummary.ts). */
function row(id: string, fields: Record<string, unknown>) {
  return {
    _id: id,
    user: "user-1",
    status: "preview",
    workflow_stage: "preview_ready",
    imageUrls: [],
    createdAt: "2026-11-28T09:00:00.000Z",
    updatedAt: "2026-11-28T09:30:00.000Z",
    ...fields,
  };
}

/** The <li> card whose title heading is `title`. */
function card(title: string) {
  const item = screen.getByRole("heading", { name: title }).closest("li");
  if (!item) throw new Error(`No card titled ${title}`);
  return item as HTMLElement;
}

describe("Previews card titles", () => {
  beforeEach(() => {
    window.history.replaceState({}, "", "/previews");
    mocks.getAssetReports.mockReset().mockResolvedValue({ data: [] });
    mocks.getLotListings.mockReset().mockResolvedValue({ data: [] });
    mocks.getRealEstateReports.mockReset().mockResolvedValue({ data: [] });
    mocks.getSalvageReports.mockReset().mockResolvedValue({ data: [] });
  });

  it("titles an Asset card with its contract and puts the customer on the line under it", async () => {
    mocks.getAssetReports.mockResolvedValue({
      data: [row("asset-1", { client_name: "Femi J", contract_no: "825956", preview_data: { client_name: "Femi J", contract_no: "825956" } })],
    });
    render(<PreviewsPage />);

    const heading = await screen.findByRole("heading", { name: "Contract 825956" });
    const customer = within(card("Contract 825956")).getByText("Femi J");
    // Directly under the title, as its own smaller line, not part of the title.
    expect(heading.nextElementSibling).toBe(customer);
    expect(customer.tagName).toBe("P");
    expect(customer).toHaveClass("reportSubtitle");
    expect(screen.queryByRole("heading", { name: "Femi J" })).not.toBeInTheDocument();
    // The kind label stays as it was.
    expect(within(card("Contract 825956")).getByText("Asset")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Preview Asset report: Contract 825956, Femi J" })).toBeVisible();
  });

  it("titles a Lot Listing card the same way, with no customer line when it has none", async () => {
    mocks.getLotListings.mockResolvedValue({
      data: [row("lot-1", { contract_no: "825957", preview_data: { contract_no: "825957" }, lot_count: 3, image_count: 9 })],
    });
    render(<PreviewsPage />);

    await screen.findByRole("heading", { name: "Contract 825957" });
    const lotCard = card("Contract 825957");
    expect(within(lotCard).getByText("Lot Listing")).toBeInTheDocument();
    expect(lotCard.querySelector(".reportSubtitle")).toBeNull();
    expect(screen.getByRole("button", { name: "Preview Lot Listing report: Contract 825957" })).toBeVisible();
  });

  it("keeps the customer as the title of a card with no contract number", async () => {
    mocks.getAssetReports.mockResolvedValue({
      data: [row("asset-2", { client_name: "No Contract Customer", preview_data: { client_name: "No Contract Customer", contract_no: "  " } })],
    });
    render(<PreviewsPage />);

    await screen.findByRole("heading", { name: "No Contract Customer" });
    const noContract = card("No Contract Customer");
    expect(within(noContract).queryByText(/^Contract /)).not.toBeInTheDocument();
    expect(noContract.querySelector(".reportSubtitle")).toBeNull();
  });

  it("keeps the Real Estate address and Salvage file number titles, which carry no contract", async () => {
    mocks.getRealEstateReports.mockResolvedValue({
      data: [row("re-1", { property_type: "residential", property_details: { address: "12 Main St, Regina", owner_name: "Owner Name" } })],
    });
    mocks.getSalvageReports.mockResolvedValue({
      data: [row("sv-1", { file_number: "SV-2026-041", currency: "CAD", preview_data: { claim_number: "CLM-9" } })],
    });
    render(<PreviewsPage />);

    expect(await screen.findByRole("heading", { name: "12 Main St, Regina" })).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "SV-2026-041" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^Contract / })).not.toBeInTheDocument();
  });
});
