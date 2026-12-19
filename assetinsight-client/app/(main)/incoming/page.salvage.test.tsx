/*
   An Appraisal from Auctioneer 2.0 in Incoming (owner 2026-12-03, first named
   Salvage Appraisal). Owner 2026-12-04: "Just Appraisal, remove salvage",
   "Allow for Push to Asset Insight to send to Multi People" and "the multi
   people doing same report can merge": claiming it opens the Asset form, the
   other people it went to are named, and the approved PDF's way back to the
   contract is shown with Retry.
*/
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctioneerIncomingItem, AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { advanceAuthSession, captureAuthSession } from "@/lib/auth-storage";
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
  sendSalvageReturn: vi.fn(),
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
    sendSalvageReturn: mocks.sendSalvageReturn,
  };
  return { ...actual, default: service, AuctioneerService: service };
});

const appraisalItem: AuctioneerIncomingItem = {
  cycleKey: "cycle-salvage",
  contractId: "contract-77",
  contractNo: "C-77",
  customerName: "Prairie Mutual",
  eventTitle: "",
  location: "Regina, Saskatchewan, Canada",
  kind: "salvageAppraisal",
  lotCount: 3,
  status: "available",
  alsoWith: [{ id: "user-2", name: "Jordan Lee" }],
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

const appraisalSetup = {
  workItemId: "work-salvage",
  cycleKey: "cycle-salvage",
  kind: "salvageAppraisal",
  reportType: "asset",
  clientSubmissionId: "auctioneer2-abc",
  status: "claimed",
  contract: { id: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual", eventTitle: "", location: "Regina" },
  lots: [],
  salvageAppraisal: { contractNumber: "C-77", currency: "CAD", items: [] },
} as AuctioneerWorkItemSetup;

/** Mine, with its report made, as claimed. */
function myAppraisal(overrides: Partial<AuctioneerIncomingItem> = {}): AuctioneerIncomingItem {
  return {
    ...appraisalItem,
    status: "report_created",
    claimedByMe: true,
    claimedBy: { _id: "user-1", username: "Alex Morgan" },
    workItemId: "work-salvage",
    selectedReportType: "asset",
    reportId: "report-77",
    ...overrides,
  };
}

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

describe("Incoming Appraisal", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    window.sessionStorage.clear();
    mocks.getIncoming.mockResolvedValue([appraisalItem, ordinaryItem]);
    mocks.getStatus.mockResolvedValue({ enabled: true, configured: true, reachable: true });
    mocks.getIncomingSummary.mockResolvedValue({ availableCount: 2 });
    mocks.getCapturePermission.mockResolvedValue({ reopen: { allowed: false, reason: null, reopenUntil: null } });
    mocks.claim.mockResolvedValue(appraisalSetup);
  });

  it("chooses Asset report, offers no Salvage or Lot listing when shared, and names the items and the other people", async () => {
    renderIncoming();
    const panel = await selectContract("C-77");

    const asset = within(panel).getByRole("radio", { name: /Asset report/ });
    expect(asset).toHaveAttribute("aria-checked", "true");
    expect(asset).toBeEnabled();
    // Owner 2026-12-19: no Lot listing on an Appraisal; Salvage is for one person only.
    expect(within(panel).queryByRole("radio", { name: /Lot listing/ })).toBeNull();
    expect(within(panel).queryByRole("radio", { name: /Salvage/ })).toBeNull();
    expect(within(panel).getByText("3 Schedule A items · Appraisal")).toBeVisible();
    expect(within(panel).getByText("Also with: Jordan Lee")).toBeVisible();
    expect(screen.queryByText(/Salvage Appraisal/)).toBeNull();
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

  it("claims as Asset and opens the Asset form with the work item", async () => {
    renderIncoming();
    const panel = await selectContract("C-77");

    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));

    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith("cycle-salvage", "asset"));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/create/asset"));
    expect(JSON.parse(window.sessionStorage.getItem("cv:report-form-handoff:v1") || "null")).toMatchObject({
      version: 1,
      kind: "asset",
      returnTo: "/incoming",
      ownerId: "user-1",
      sessionRevision: captureAuthSession().revision,
      auctioneer: { workItemId: "work-salvage", kind: "salvageAppraisal", reportType: "asset" },
    });
  });

  /*
    Owner 2026-12-19: "can the add Salvage option so user can do salvage
    report?", "Remove the Lot Listing", "Salvage is only done by one person."
  */
  it("offers Salvage on an Appraisal pushed to one person, and claims and opens it as Salvage", async () => {
    mocks.getIncoming.mockResolvedValue([{ ...appraisalItem, alsoWith: undefined, selectedReportType: "asset", reportTypes: ["asset", "salvage"] }]);
    mocks.claim.mockResolvedValue({ ...appraisalSetup, reportType: "salvage" });
    renderIncoming();
    const panel = await selectContract("C-77");

    const radios = within(panel).getAllByRole("radio");
    expect(radios.map((radio) => radio.textContent)).toEqual([
      expect.stringContaining("Asset report"),
      expect.stringContaining("Salvage"),
    ]);
    expect(within(panel).getByRole("radio", { name: /Asset report/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(panel).getByRole("radio", { name: /Salvage/ }));
    expect(within(panel).getByRole("radio", { name: /Salvage/ })).toHaveAttribute("aria-checked", "true");

    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith("cycle-salvage", "salvage"));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/create/salvage"));
    expect(JSON.parse(window.sessionStorage.getItem("cv:report-form-handoff:v1") || "null")).toMatchObject({
      kind: "salvage",
      returnTo: "/incoming",
      auctioneer: { workItemId: "work-salvage", kind: "salvageAppraisal", reportType: "salvage" },
    });
  });

  // 2026-12-19: pushed to more people while the panel is open, Salvage goes away and the person is told.
  it("replaces a Salvage choice the server stops offering, and says so, without claiming", async () => {
    mocks.getIncoming.mockResolvedValue([{ ...appraisalItem, alsoWith: undefined, selectedReportType: "asset", reportTypes: ["asset", "salvage"] }]);
    renderIncoming();
    const panel = await selectContract("C-77");
    fireEvent.click(within(panel).getByRole("radio", { name: /Salvage/ }));

    mocks.getIncoming.mockResolvedValue([{ ...appraisalItem, selectedReportType: "asset", reportTypes: ["asset"] }]);
    fireEvent.click(screen.getByRole("button", { name: /^Refresh$/ }));
    expect(await screen.findByText(/Salvage is no longer offered for this contract, so Asset report is chosen instead/)).toBeVisible();
    await waitFor(() => expect(within(panel).queryByRole("radio", { name: /Salvage/ })).toBeNull());
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("claims a one-person Appraisal as Asset when Asset report stays chosen", async () => {
    mocks.getIncoming.mockResolvedValue([{ ...appraisalItem, alsoWith: undefined, selectedReportType: "asset", reportTypes: ["asset", "salvage"] }]);
    renderIncoming();
    const panel = await selectContract("C-77");
    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith("cycle-salvage", "asset"));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/create/asset"));
  });

  it("uses the Salvage flow when the provider marks an available Appraisal as legacy", async () => {
    mocks.getIncoming.mockResolvedValue([{ ...appraisalItem, selectedReportType: "salvage" }]);
    mocks.claim.mockResolvedValue({ ...appraisalSetup, reportType: "salvage" });
    renderIncoming();
    const panel = await selectContract("C-77");
    expect(within(panel).getByRole("radio", { name: /Salvage/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith("cycle-salvage", "salvage"));
    await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/create/salvage"));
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
      finishClaim(appraisalSetup);
    });
    expect(mocks.routerPush).not.toHaveBeenCalled();
    expect(window.sessionStorage.getItem("cv:report-form-handoff:v1")).toBeNull();
  });

  // Owner 2026-12-05: sent by its user, like Lot Listing and Asset reports.
  it("waits for approval, then lets the user send the report to Auctioneer", async () => {
    mocks.getIncoming.mockResolvedValue([myAppraisal({ salvageReturn: { state: "awaiting_approval" } })]);
    const view = renderIncoming();
    let panel = await selectContract("C-77");
    expect(within(panel).getByRole("status")).toHaveTextContent("You can send the report to Auctioneer 2.0 once it is approved and released.");
    expect(within(panel).queryByRole("button", { name: "Send to Auctioneer 2.0" })).toBeNull();
    view.unmount();

    const ready = myAppraisal({ salvageReturn: { state: "ready" } });
    mocks.getIncoming.mockResolvedValue([ready]);
    mocks.sendSalvageReturn.mockImplementation(async () => {
      mocks.getIncoming.mockResolvedValue([{ ...ready, status: "sent", salvageReturn: { state: "sent" } }]);
      return { workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent" } };
    });
    renderIncoming();
    panel = await selectContract("C-77");
    expect(within(panel).getByRole("status")).toHaveTextContent("The report is approved and released.");
    fireEvent.click(within(panel).getByRole("button", { name: "Send to Auctioneer 2.0" }));
    await waitFor(() => expect(mocks.sendSalvageReturn).toHaveBeenCalledWith("work-salvage"));
    expect(await within(panel).findByText("The approved report is filed on the contract in Auctioneer 2.0.")).toBeVisible();
    expect(within(panel).queryByRole("button", { name: "Send to Auctioneer 2.0" })).toBeNull();
  });

  it("shows a failed return to Auctioneer, retries it, and opens the report in My Reports", async () => {
    const mine = myAppraisal({ salvageReturn: { state: "failed", error: "Auctioneer 2.0 could not be reached." } });
    mocks.getIncoming.mockResolvedValue([mine]);
    mocks.sendSalvageReturn.mockImplementation(async () => {
      mocks.getIncoming.mockResolvedValue([{ ...mine, status: "sent", salvageReturn: { state: "sent" } }]);
      return { workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent" } };
    });
    renderIncoming();
    const panel = await selectContract("C-77");

    expect(within(panel).getByRole("alert")).toHaveTextContent("Auctioneer 2.0 could not be reached.");
    fireEvent.click(within(panel).getByRole("button", { name: "Retry sending to Auctioneer" }));

    await waitFor(() => expect(mocks.sendSalvageReturn).toHaveBeenCalledWith("work-salvage"));
    expect(await within(panel).findByText("The approved report is filed on the contract in Auctioneer 2.0.")).toBeVisible();

    fireEvent.click(within(panel).getByRole("button", { name: "Open report" }));
    expect(mocks.routerPush).toHaveBeenCalledWith("/reports?search=C-77");
  });

  it("says when the Appraisal went back with another person's or the merged report", async () => {
    mocks.getIncoming.mockResolvedValue([myAppraisal({ status: "sent", salvageReturn: { state: "sent", withAnotherReport: true } })]);
    renderIncoming();
    // Finished work is on the Completed tab.
    fireEvent.click(await screen.findByRole("tab", { name: /Completed 1/ }));
    const panel = await selectContract("C-77");
    expect(within(panel).getByText(/went back to Auctioneer 2\.0 with another report/)).toBeVisible();
  });

  it("opens the Salvage report's status page for one claimed as Salvage before 2026-12-04", async () => {
    mocks.getIncoming.mockResolvedValue([myAppraisal({ selectedReportType: "salvage", salvageReturn: { state: "awaiting_approval" } })]);
    renderIncoming();
    const panel = await selectContract("C-77");
    fireEvent.click(within(panel).getByRole("button", { name: "Open report" }));
    expect(mocks.routerPush).toHaveBeenCalledWith("/salvage/status/report-77");
  });
});
