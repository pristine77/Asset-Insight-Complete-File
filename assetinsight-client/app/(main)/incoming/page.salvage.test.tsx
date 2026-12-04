/*
   A Salvage Appraisal from Auctioneer 2.0 in Incoming (owner 2026-12-03): "If
   its sent to asset insight, it will always default the option report in asset
   insight to Salvage. A new option there." Claiming it opens the Salvage form,
   and the approved PDF's way back to the contract is shown with Retry.
*/
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctioneerIncomingItem, AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { advanceAuthSession } from "@/lib/auth-storage";
import IncomingPage from "./page";

const mocks = vi.hoisted(() => ({
  getIncoming: vi.fn(),
  getStatus: vi.fn(),
  getIncomingSummary: vi.fn(),
  claim: vi.fn(),
  getSetup: vi.fn(),
  releaseClaim: vi.fn(),
  getCapturePermission: vi.fn(),
  reopenContractPart: vi.fn(),
  retrySalvageReturn: vi.fn(),
  routerPush: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: mocks.routerPush, replace: vi.fn() }),
}));

vi.mock("@/context/AuthContext", () => ({
  useAuthContext: () => ({ user: { _id: "user-1", email: "appraiser@example.com", username: "Alex Morgan" }, loading: false }),
}));

vi.mock("@/services/auctioneer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/auctioneer")>();
  const service = {
    getIncoming: mocks.getIncoming,
    getArrivalPhotoRequests: vi.fn().mockResolvedValue([]),
    getCompletedArrivalPhotoRequests: vi.fn().mockResolvedValue([]),
    getStatus: mocks.getStatus,
    getIncomingSummary: mocks.getIncomingSummary,
    claim: mocks.claim,
    getSetup: mocks.getSetup,
    releaseClaim: mocks.releaseClaim,
    getCapturePermission: mocks.getCapturePermission,
    reopenContractPart: mocks.reopenContractPart,
    retrySalvageReturn: mocks.retrySalvageReturn,
  };
  return { ...actual, default: service, AuctioneerService: service };
});

const salvageItem: AuctioneerIncomingItem = {
  cycleKey: "cycle-salvage",
  contractId: "contract-77",
  contractNo: "C-77",
  customerName: "Prairie Mutual",
  eventTitle: "",
  location: "Regina, Saskatchewan, Canada",
  kind: "salvageAppraisal",
  lotCount: 3,
  status: "available",
  selectedReportType: "salvage",
};

const ordinaryItem: AuctioneerIncomingItem = {
  cycleKey: "cycle-100",
  contractId: "contract-100",
  contractNo: "CV-100",
  customerName: "Northfield Plant Ltd",
  eventTitle: "Fleet dispersal",
  location: "Leeds",
  kind: "scheduleA",
  lotCount: 14,
  status: "available",
};

const salvageSetup = {
  workItemId: "work-salvage",
  cycleKey: "cycle-salvage",
  kind: "salvageAppraisal",
  reportType: "salvage",
  clientSubmissionId: "auctioneer2-abc",
  status: "claimed",
  contract: { id: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual", eventTitle: "", location: "Regina" },
  lots: [],
  salvageAppraisal: { contractNumber: "C-77", currency: "CAD", items: [] },
} as AuctioneerWorkItemSetup;

function renderIncoming() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false }}>
      <IncomingPage />
    </SWRConfig>
  );
}

async function selectContract(contractNo: string) {
  fireEvent.click(await screen.findByRole("button", { name: `Review ${contractNo}` }));
  const panel = screen.getByRole("complementary", { name: "Selected contract" });
  await waitFor(() => expect(panel).toHaveAttribute("data-open", "true"));
  return panel;
}

describe("Incoming Salvage Appraisal", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    window.sessionStorage.clear();
    mocks.getIncoming.mockResolvedValue([salvageItem, ordinaryItem]);
    mocks.getStatus.mockResolvedValue({ enabled: true, configured: true, reachable: true });
    mocks.getIncomingSummary.mockResolvedValue({ availableCount: 2 });
    mocks.getCapturePermission.mockResolvedValue({ reopen: { allowed: false, reason: null, reopenUntil: null } });
    mocks.claim.mockResolvedValue(salvageSetup);
  });

  it("chooses Salvage, the only option that can be chosen, and names the Schedule A items", async () => {
    renderIncoming();
    const panel = await selectContract("C-77");

    const salvage = within(panel).getByRole("radio", { name: /Salvage/ });
    expect(salvage).toHaveAttribute("aria-checked", "true");
    expect(salvage).toBeEnabled();
    expect(salvage).toHaveTextContent("Salvage appraisal report for the insurer.");
    for (const name of [/Asset report/, /Lot listing/]) {
      const option = within(panel).getByRole("radio", { name });
      expect(option).toBeDisabled();
      expect(option).toHaveAttribute("aria-checked", "false");
    }
    expect(within(panel).getByText("3 Schedule A items · Salvage Appraisal")).toBeVisible();
  });

  it("keeps the two existing options for an ordinary contract", async () => {
    renderIncoming();
    const panel = await selectContract("CV-100");

    const radios = within(panel).getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      expect.stringContaining("Asset report"),
      expect.stringContaining("Lot listing"),
    ]);
    for (const radio of radios) expect(radio).toBeEnabled();
    expect(within(panel).getByRole("radio", { name: /Asset report/ })).toHaveAttribute("aria-checked", "true");
  });

  it("claims as Salvage and opens the Salvage form with the work item", async () => {
    renderIncoming();
    const panel = await selectContract("C-77");

    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));

    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith("cycle-salvage", "salvage"));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/create/salvage"));
    expect(JSON.parse(window.sessionStorage.getItem("cv:report-form-handoff:v1") || "null")).toMatchObject({
      version: 1,
      kind: "salvage",
      returnTo: "/incoming",
      ownerId: "user-1",
      sessionRevision: expect.any(Number),
      auctioneer: { workItemId: "work-salvage", reportType: "salvage" },
    });
  });

  it("does not open a stale claim if the account changes before it returns", async () => {
    let finishClaim!: (setup: AuctioneerWorkItemSetup) => void;
    mocks.claim.mockReturnValue(new Promise<AuctioneerWorkItemSetup>((resolve) => { finishClaim = resolve; }));
    renderIncoming();
    const panel = await selectContract("C-77");
    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledTimes(1));
    await act(async () => {
      advanceAuthSession();
      finishClaim(salvageSetup);
    });
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("cv:report-form-handoff:v1")).toBeNull();
  });

  it("shows a failed return to Auctioneer and retries it", async () => {
    const mine: AuctioneerIncomingItem = {
      ...salvageItem,
      status: "report_created",
      claimedByMe: true,
      claimedBy: { _id: "user-1", username: "Alex Morgan" },
      workItemId: "work-salvage",
      reportId: "report-77",
      salvageReturn: { state: "failed", error: "Auctioneer 2.0 could not be reached." },
    };
    mocks.getIncoming.mockResolvedValue([mine]);
    mocks.retrySalvageReturn.mockImplementation(async () => {
      mocks.getIncoming.mockResolvedValue([{ ...mine, status: "sent", salvageReturn: { state: "sent" } }]);
      return { workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent" } };
    });
    renderIncoming();
    const panel = await selectContract("C-77");

    expect(within(panel).getByRole("alert")).toHaveTextContent("Auctioneer 2.0 could not be reached.");
    fireEvent.click(within(panel).getByRole("button", { name: "Retry sending to Auctioneer" }));

    await waitFor(() => expect(mocks.retrySalvageReturn).toHaveBeenCalledWith("work-salvage"));
    expect(await within(panel).findByText("The approved Salvage report is filed on the contract in Auctioneer 2.0.")).toBeVisible();

    fireEvent.click(within(panel).getByRole("button", { name: "Open report" }));
    expect(mocks.routerPush).toHaveBeenCalledWith("/salvage/status/report-77");
  });
});
