/*
 * Merge Asset reports shows Videos beside Lots and Images (owner, 2026-11-27:
 * "anywhere there is a count of Lot, Images, you add Video"): in the selected
 * totals and on each report's line. A server that predates videoCount reads 0.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetMergeCandidate } from "@/services/assets";
import AssetMergeDialog from "./AssetMergeDialog";

const mocks = vi.hoisted(() => ({
  getAssetMergeCandidates: vi.fn(),
}));

vi.mock("@/services/assets", () => ({
  getAssetMergeCandidates: mocks.getAssetMergeCandidates,
  mergeAssetReports: vi.fn(),
}));

vi.mock("@/components/ui/toast", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

function candidate(overrides: Partial<AssetMergeCandidate>): AssetMergeCandidate {
  return {
    id: "report",
    isAnchor: false,
    eligible: true,
    status: "preview",
    clientName: "Client",
    contractNo: "CTR-VIDEO",
    createdAt: "2026-11-20T12:00:00.000Z",
    lotCount: 1,
    lotNumbers: ["1"],
    imageCount: 1,
    ...overrides,
  };
}

/** The value printed above a totals label. */
function totalFor(label: string) {
  const totals = screen.getByText("Reports", { selector: "dt" }).closest("dl");
  if (!totals) throw new Error("No totals list");
  return within(totals as HTMLElement).getByText(label, { selector: "dt" }).previousElementSibling;
}

describe("Asset merge video counts", () => {
  beforeEach(() => {
    window.localStorage.clear();
    mocks.getAssetMergeCandidates.mockReset().mockResolvedValue({
      contractNo: "CTR-VIDEO",
      contractKey: "ctr-video",
      anchorReportId: "anchor",
      candidates: [
        candidate({ id: "anchor", isAnchor: true, clientName: "Anchor Report", lotCount: 3, imageCount: 12, videoCount: 2 }),
        candidate({ id: "second", clientName: "Second Report", lotCount: 2, imageCount: 5, videoCount: 1 }),
        // An older server sends no videoCount at all.
        candidate({ id: "legacy", clientName: "Legacy Report", lotCount: 4, imageCount: 9 }),
      ],
    });
  });

  it("adds Videos to the selected totals, after Images", async () => {
    render(<AssetMergeDialog open anchorReportId="anchor" onClose={vi.fn()} onCreated={vi.fn()} />);
    await screen.findByText("Anchor Report");

    const labels = Array.from(
      (screen.getByText("Reports", { selector: "dt" }).closest("dl") as HTMLElement).querySelectorAll("dt")
    ).map((node) => node.textContent);
    expect(labels).toEqual(["Reports", "Lots", "Images", "Videos"]);
    expect(totalFor("Videos")).toHaveTextContent("2");

    fireEvent.click(screen.getByLabelText("Include Second Report"));
    expect(totalFor("Lots")).toHaveTextContent("5");
    expect(totalFor("Images")).toHaveTextContent("17");
    expect(totalFor("Videos")).toHaveTextContent("3");

    fireEvent.click(screen.getByLabelText("Include Legacy Report"));
    expect(totalFor("Videos")).toHaveTextContent("3");
  });

  it("shows each report's videos after its lots and images, 0 when not sent", async () => {
    render(<AssetMergeDialog open anchorReportId="anchor" onClose={vi.fn()} onCreated={vi.fn()} />);
    const anchorCard = (await screen.findByText("Anchor Report")).closest("article") as HTMLElement;
    expect(anchorCard).toHaveTextContent("3 lots · 12 images · 2 videos");

    const legacyCard = screen.getByText("Legacy Report").closest("article") as HTMLElement;
    expect(legacyCard).toHaveTextContent("4 lots · 9 images · 0 videos");
  });
});
