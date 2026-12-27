import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AuctioneerIncomingItem,
  AuctioneerWorkItemSetup,
} from "@/services/auctioneer";
import IncomingPage from "./page";
import { advanceAuthSession } from "@/lib/auth-storage";

const mocks = vi.hoisted(() => ({
  getIncoming: vi.fn(),
  getArrivalPhotoRequests: vi.fn().mockResolvedValue([]),
  getCompletedArrivalPhotoRequests: vi.fn().mockResolvedValue([]),
  search: "",
  getStatus: vi.fn(),
  getIncomingSummary: vi.fn(),
  claim: vi.fn(),
  getSetup: vi.fn(),
  releaseClaim: vi.fn(),
  removeFromIncoming: vi.fn(),
  getCapturePermission: vi.fn(),
  reopenContractPart: vi.fn(),
  sendToOriginator: vi.fn(),
  takeBackFromOriginator: vi.fn(),
  mergeReceived: vi.fn(),
  routerPush: vi.fn(),
  authUser: {
    _id: "user-1",
    email: "appraiser@example.com",
    username: "Alex Morgan",
  } as {
    _id: string;
    email: string;
    username: string;
  } | null,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(mocks.search),
  useRouter: () => ({
    push: mocks.routerPush,
    replace: vi.fn(),
  }),
}));

vi.mock("@/context/AuthContext", () => ({
  useAuthContext: () => ({
    user: mocks.authUser,
    loading: false,
  }),
}));

vi.mock("@/services/auctioneer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/auctioneer")>();
  const service = {
    getIncoming: mocks.getIncoming,
    getArrivalPhotoRequests: mocks.getArrivalPhotoRequests,
    getCompletedArrivalPhotoRequests: mocks.getCompletedArrivalPhotoRequests,
    getStatus: mocks.getStatus,
    getIncomingSummary: mocks.getIncomingSummary,
    claim: mocks.claim,
    getSetup: mocks.getSetup,
    releaseClaim: mocks.releaseClaim,
    removeFromIncoming: mocks.removeFromIncoming,
    getCapturePermission: mocks.getCapturePermission,
    reopenContractPart: mocks.reopenContractPart,
    sendToOriginator: mocks.sendToOriginator,
    takeBackFromOriginator: mocks.takeBackFromOriginator,
    mergeReceived: mocks.mergeReceived,
  };
  return {
    ...actual,
    default: service,
    AuctioneerService: service,
  };
});

const availableItem: AuctioneerIncomingItem = {
  cycleKey: "cycle-100",
  contractId: "contract-100",
  contractNo: "CV-100",
  customerName: "Northfield Plant Ltd",
  eventId: "event-100",
  eventTitle: "Fleet dispersal",
  eventDate: "2026-08-12T10:00:00.000Z",
  location: "Leeds",
  kind: "scheduleA",
  lotCount: 14,
  status: "available",
};

const claimedItem: AuctioneerIncomingItem = {
  ...availableItem,
  cycleKey: "cycle-claimed",
  workItemId: "work-claimed",
  contractNo: "CV-200",
  status: "claimed",
  claimedByMe: true,
  claimedBy: {
    _id: "user-1",
    username: "Alex Morgan",
  },
  selectedReportType: "asset",
};

function setupFor(
  item: AuctioneerIncomingItem,
  reportType: "asset" | "lotListing" = "asset"
): AuctioneerWorkItemSetup {
  return {
    workItemId: item.workItemId || "work-100",
    cycleKey: item.cycleKey,
    kind: item.kind,
    reportType,
    contract: {
      id: item.contractId,
      contractNo: item.contractNo,
      customerName: item.customerName,
      consignorName: item.consignorName,
      salespersonName: item.salespersonName,
      eventId: item.eventId,
      eventTitle: item.eventTitle,
      eventDate: item.eventDate,
      location: item.location,
    },
    lots: [],
  };
}

const swrTestConfig = {
  provider: () => new Map(),
  dedupingInterval: 0,
  revalidateOnFocus: false,
  revalidateOnReconnect: false,
  shouldRetryOnError: false,
};

function IncomingHarness() {
  return (
    <SWRConfig
      value={swrTestConfig}
    >
      <IncomingPage />
    </SWRConfig>
  );
}

function renderIncoming() {
  return render(<IncomingHarness />);
}

async function selectContract(contractNo: string) {
  const review = await screen.findByRole("button", {
    name: `Review ${contractNo}`,
  });
  fireEvent.click(review);
  const panel = screen.getByRole("complementary", {
    name: "Selected contract",
  });
  await waitFor(() => expect(panel).toHaveAttribute("data-open", "true"));
  return panel;
}

describe("Incoming", () => {
  beforeEach(() => {
    mocks.search = "";
    mocks.getArrivalPhotoRequests.mockReset().mockResolvedValue([]);
    mocks.getIncoming.mockReset();
    mocks.getStatus.mockReset();
    mocks.getIncomingSummary.mockReset();
    mocks.claim.mockReset();
    mocks.getSetup.mockReset();
    mocks.releaseClaim.mockReset();
    mocks.getCapturePermission.mockReset();
    mocks.reopenContractPart.mockReset();
    mocks.sendToOriginator.mockReset();
    mocks.takeBackFromOriginator.mockReset();
    mocks.mergeReceived.mockReset();
    mocks.routerPush.mockReset();
    window.sessionStorage.clear();
    mocks.authUser = {
      _id: "user-1",
      email: "appraiser@example.com",
      username: "Alex Morgan",
    };

    mocks.getIncoming.mockResolvedValue([availableItem]);
    mocks.getStatus.mockResolvedValue({
      enabled: true,
      configured: true,
      reachable: true,
    });
    mocks.claim.mockResolvedValue(setupFor(availableItem));
    mocks.getSetup.mockResolvedValue(setupFor(claimedItem));
    mocks.releaseClaim.mockResolvedValue(undefined);
    mocks.getCapturePermission.mockResolvedValue({ reopen: { allowed: false, reason: null, reopenUntil: null } });
  });

  it("shows a lightweight loading state until the queue and status resolve", async () => {
    let resolveIncoming!: (items: AuctioneerIncomingItem[]) => void;
    let resolveStatus!: (status: {
      enabled: boolean;
      configured: boolean;
    }) => void;
    mocks.getIncoming.mockReturnValue(
      new Promise<AuctioneerIncomingItem[]>((resolve) => {
        resolveIncoming = resolve;
      })
    );
    mocks.getStatus.mockReturnValue(
      new Promise((resolve) => {
        resolveStatus = resolve;
      })
    );

    renderIncoming();
    expect(
      screen.getByRole("status", { name: "" })
    ).toHaveTextContent(/Loading incoming contracts/);

    await act(async () => {
      resolveIncoming([]);
      resolveStatus({ enabled: true, configured: true });
    });
    expect(await screen.findByText("No assigned lots")).toBeInTheDocument();
    expect(mocks.getIncoming).toHaveBeenCalledWith();
  });

  it("renders an empty queue without hiding the workspace", async () => {
    mocks.getIncoming.mockResolvedValue([]);
    renderIncoming();

    expect(await screen.findByRole("heading", { name: "Incoming" })).toBeInTheDocument();
    expect(screen.getByText("No assigned lots")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No Auctioneer lots are currently assigned to your account."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check again" })).toBeEnabled();
  });

  it("does not load assigned work until an authenticated user ID exists", async () => {
    mocks.authUser = null;

    renderIncoming();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.getIncoming).not.toHaveBeenCalled();
    expect(mocks.getStatus).not.toHaveBeenCalled();
  });

  /*
   * OWNER, 2026-09-29: "fix this screen so that it only leaves the contract that
   * has not been sent back to Auctioneer 2.0. Any contract completed moves to
   * completed tab."
   *
   * Everything assigned sat in one list, so a contract whose report had already
   * gone back was mixed in with the ones still waiting and had to be told apart
   * by its status badge. The queue is what somebody works down each morning.
   */
  describe("outstanding and completed", () => {
    const sentItem: AuctioneerIncomingItem = {
      ...claimedItem,
      cycleKey: "cycle-sent",
      workItemId: "work-sent",
      contractNo: "CV-300",
      status: "sent",
    };

    it("leaves only the unsent contracts in the queue", async () => {
      mocks.getIncoming.mockResolvedValue([claimedItem, sentItem]);
      renderIncoming();

      expect(await screen.findByText("CV-200")).toBeVisible();
      expect(screen.queryByText("CV-300")).toBeNull();
    });

    it("moves a sent contract to the completed tab", async () => {
      mocks.getIncoming.mockResolvedValue([claimedItem, sentItem]);
      renderIncoming();

      await screen.findByText("CV-200");
      fireEvent.click(screen.getByRole("tab", { name: /Completed/ }));

      expect(await screen.findByText("CV-300")).toBeVisible();
      expect(screen.queryByText("CV-200")).toBeNull();
    });

    // Owner, 2026-12-05: "add numbering to all tasks in the App and Web".
    it("numbers the contracts of the tab shown from 1", async () => {
      mocks.getIncoming.mockResolvedValue([
        availableItem,
        claimedItem,
        sentItem,
        { ...availableItem, cycleKey: "cycle-500", contractId: "contract-500", contractNo: "CV-500" },
      ]);
      renderIncoming();

      const table = await screen.findByRole("table");
      expect(within(table).getByRole("columnheader", { name: "Number" })).toBeInTheDocument();
      const rows = within(table).getAllByRole("row").slice(1);
      expect(rows).toHaveLength(3);
      expect(within(rows[0]).getByRole("img", { name: "1 of 3" })).toHaveTextContent(/^1$/);
      expect(within(rows[0]).getByText("CV-100")).toBeInTheDocument();
      expect(within(rows[1]).getByRole("img", { name: "2 of 3" })).toHaveTextContent(/^2$/);
      expect(within(rows[1]).getByText("CV-200")).toBeInTheDocument();
      expect(within(rows[2]).getByRole("img", { name: "3 of 3" })).toBeInTheDocument();

      // The Completed tab counts its own rows.
      fireEvent.click(screen.getByRole("tab", { name: /Completed/ }));
      await screen.findByText("CV-300");
      expect(screen.getByRole("img", { name: "1 of 1" })).toHaveTextContent(/^1$/);
      expect(screen.queryByRole("img", { name: /of 3$/ })).toBeNull();
    });

    it("counts each tab, so the rows on screen are explained", async () => {
      mocks.getIncoming.mockResolvedValue([claimedItem, sentItem]);
      renderIncoming();

      expect(await screen.findByRole("tab", { name: /Outstanding 1/ })).toBeVisible();
      expect(screen.getByRole("tab", { name: /Completed 1/ })).toBeVisible();
    });

    it("keeps work that was abandoned rather than finished in the queue", async () => {
      /*
       * "sent" is the only finished state. Work given up on is not work
       * completed, and putting it out of sight is the opposite of what somebody
       * needs — it is the row that most wants attention.
       */
      mocks.getIncoming.mockResolvedValue([
        { ...claimedItem, cycleKey: "cycle-abandoned", contractNo: "CV-400", status: "abandoned" },
      ]);
      renderIncoming();

      expect(await screen.findByText("CV-400")).toBeVisible();
    });

    it("says which emptiness it means when everything is done", async () => {
      // Not "no assigned lots" — there are lots, they are simply all finished,
      // and saying so points at the tab that has them.
      mocks.getIncoming.mockResolvedValue([sentItem]);
      renderIncoming();

      expect(await screen.findByText("Everything assigned is done")).toBeVisible();
      expect(
        screen.getByText(/They are on the Completed tab/)
      ).toBeVisible();
    });

    it("says something different when nothing has been sent back yet", async () => {
      mocks.getIncoming.mockResolvedValue([claimedItem]);
      renderIncoming();

      await screen.findByText("CV-200");
      fireEvent.click(screen.getByRole("tab", { name: /Completed/ }));

      expect(await screen.findByText("Nothing sent back yet")).toBeVisible();
    });
  });

  describe("Re-Open completed contracts", () => {
    const sent = { ...claimedItem, status: "sent" as const };
    const allowed = { reopen: { allowed: true, reason: null, reopenUntil: "2026-10-27T15:00:00.000Z" } };
    const reopened = { contractId: sent.contractId, reopened: true, alreadyOpen: false, accessRevision: 2 };
    async function openCompleted() {
      await screen.findByRole("tab", { name: /Completed/ });
      fireEvent.click(screen.getByRole("tab", { name: /Completed/ }));
      return selectContract(sent.contractNo);
    }

    it("requires fresh allowed permission rather than an event date or cached row", async () => {
      mocks.getIncoming.mockResolvedValue([{ ...sent, reopenUntil: "2099-01-01T00:00:00.000Z", eventClosed: false }]);
      renderIncoming();
      const panel = await openCompleted();
      await waitFor(() => expect(mocks.getCapturePermission).toHaveBeenCalledWith(sent.contractId));
      expect(within(panel).queryByRole("button", { name: "Re-Open" })).toBeNull();
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
    });

    it("uses allowed permission even when the local row has not reached sent status", async () => {
      mocks.getIncoming.mockResolvedValue([claimedItem]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      renderIncoming();
      const panel = await selectContract(claimedItem.contractNo);
      expect(await within(panel).findByRole("button", { name: "Re-Open" })).toBeEnabled();
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
    });

    it("rechecks permission, locks double clicks and selects fresh work with its new revision", async () => {
      let finish!: (value: typeof reopened) => void;
      mocks.getIncoming.mockResolvedValueOnce([sent]).mockResolvedValue([
        sent, { ...availableItem, contractId: sent.contractId, cycleKey: "reopen-cycle", kind: "unknown", accessRevision: 2 },
      ]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      mocks.reopenContractPart.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      renderIncoming();
      const panel = await openCompleted();
      const button = await within(panel).findByRole("button", { name: "Re-Open" });
      expect(within(panel).getByText(/Re-open until 27 Oct.*9:00/)).toHaveTextContent("Saskatchewan");
      fireEvent.click(button);
      fireEvent.click(button);
      await waitFor(() => expect(mocks.reopenContractPart).toHaveBeenCalledExactlyOnceWith(sent.contractId));
      expect(mocks.getCapturePermission).toHaveBeenCalledTimes(2);
      expect(mocks.claim).not.toHaveBeenCalled();
      await act(async () => finish(reopened));
      await waitFor(() => expect(screen.getByRole("tab", { name: /Outstanding/ })).toHaveAttribute("aria-selected", "true"));
      expect(screen.getByRole("button", { name: "Claim and create report" })).toBeEnabled();
      expect(mocks.getIncoming).toHaveBeenLastCalledWith(true);
      expect(mocks.routerPush).not.toHaveBeenCalled();
    });

    it("refuses without posting when the deadline changed after the button appeared", async () => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValueOnce(allowed).mockResolvedValue({
        reopen: { allowed: false, reason: "LOTS_CLOSING_STARTED", reopenUntil: null },
      });
      renderIncoming();
      const panel = await openCompleted();
      fireEvent.click(await within(panel).findByRole("button", { name: "Re-Open" }));
      expect(await within(panel).findByRole("alert")).toHaveTextContent("lots have started closing");
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: `Review ${sent.contractNo}` })).toBeVisible();
    });

    it.each([
      ["EVENT_CLOSED", "event is closed or cancelled"],
      ["PROPOSAL_REVIEWED", "proposal has already been reviewed"],
      ["REVOKED", "assignment to this contract has been revoked"],
      ["NO_GRANT", "not currently assigned"],
      ["AMBIGUOUS_REOPEN_USER", "could not identify your contract assignment"],
    ])("shows useful refusal guidance for %s", async (code, message) => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      mocks.reopenContractPart.mockRejectedValue({ response: { status: 409, data: { code, message: "http://127.0.0.1/internal Request failed with status code 409" } } });
      renderIncoming();
      const panel = await openCompleted();
      fireEvent.click(await within(panel).findByRole("button", { name: "Re-Open" }));
      expect(await within(panel).findByRole("alert")).toHaveTextContent(message);
      expect(within(panel).getByRole("alert")).not.toHaveTextContent(/409|127\.0\.0\.1/);
      expect(screen.getByRole("button", { name: `Review ${sent.contractNo}` })).toBeVisible();
    });

    it("offers explicit reconciliation of an uncertain prior request even after allowed becomes false", async () => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValue({
        confirmationPending: true, reopen: { allowed: false, reason: null, reopenUntil: null },
      });
      mocks.reopenContractPart.mockResolvedValue({ ...reopened, reopened: false, alreadyOpen: true });
      renderIncoming();
      const panel = await openCompleted();
      const check = await within(panel).findByRole("button", { name: "Check Re-Open" });
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
      fireEvent.click(check);
      await waitFor(() => expect(mocks.reopenContractPart).toHaveBeenCalledExactlyOnceWith(sent.contractId));
      expect(await within(panel).findByRole("alert")).toHaveTextContent("Your part is open");
      expect(within(panel).getByRole("button", { name: "Refresh Incoming" })).toBeEnabled();
    });

    it("does not turn a pending check into a new reopen after its old intent is cleared", async () => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValueOnce({
        confirmationPending: true, reopen: { allowed: false, reason: null, reopenUntil: null },
      }).mockResolvedValue(allowed);
      renderIncoming();
      const panel = await openCompleted();
      fireEvent.click(await within(panel).findByRole("button", { name: "Check Re-Open" }));
      expect(await within(panel).findByRole("alert")).toHaveTextContent("previous Re-Open request has already been checked");
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
      expect(await within(panel).findByRole("button", { name: "Re-Open" })).toBeEnabled();
    });

    it("keeps confirmed access after refresh fails and retries only the queue", async () => {
      mocks.getIncoming.mockResolvedValueOnce([sent]).mockRejectedValueOnce(new Error("http://localhost/private"))
        .mockResolvedValue([{ ...availableItem, contractId: sent.contractId, accessRevision: 2 }]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      mocks.reopenContractPart.mockResolvedValue(reopened);
      renderIncoming();
      const panel = await openCompleted();
      fireEvent.click(await within(panel).findByRole("button", { name: "Re-Open" }));
      expect(await within(panel).findByRole("alert")).toHaveTextContent("Your part is open, but Incoming could not refresh");
      fireEvent.click(within(panel).getByRole("button", { name: "Refresh Incoming" }));
      await waitFor(() => expect(screen.getByRole("tab", { name: /Outstanding/ })).toHaveAttribute("aria-selected", "true"));
      expect(mocks.reopenContractPart).toHaveBeenCalledTimes(1);
    });

    it("ignores a late success after the signed-in session changes", async () => {
      let finish!: (value: typeof reopened) => void;
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      mocks.reopenContractPart.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      renderIncoming();
      const panel = await openCompleted();
      fireEvent.click(await within(panel).findByRole("button", { name: "Re-Open" }));
      await waitFor(() => expect(mocks.reopenContractPart).toHaveBeenCalledTimes(1));
      advanceAuthSession();
      await act(async () => finish(reopened));
      expect(mocks.getIncoming).toHaveBeenCalledTimes(1);
      expect(mocks.routerPush).not.toHaveBeenCalled();
    });

    it("cannot use a previous session's displayed button before React receives the account change", async () => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValue(allowed);
      renderIncoming();
      const panel = await openCompleted();
      const button = await within(panel).findByRole("button", { name: "Re-Open" });
      advanceAuthSession();
      fireEvent.click(button);
      expect(mocks.getCapturePermission).toHaveBeenCalledTimes(1);
      expect(mocks.reopenContractPart).not.toHaveBeenCalled();
    });

    it("shows a safe retry when permission cannot be loaded", async () => {
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockRejectedValue(new Error("http://127.0.0.1/private status code 409"));
      renderIncoming();
      const panel = await openCompleted();
      expect(await within(panel).findByRole("status")).toHaveTextContent("Re-open availability could not be checked");
      expect(within(panel).queryByRole("button", { name: "Re-Open" })).toBeNull();
      mocks.getCapturePermission.mockResolvedValue(allowed);
      fireEvent.click(within(panel).getByRole("button", { name: "Check again" }));
      expect(await within(panel).findByRole("button", { name: "Re-Open" })).toBeEnabled();
    });

    it("hides previously cached permission until a new selection finishes checking", async () => {
      let finish!: (value: typeof allowed) => void;
      mocks.getIncoming.mockResolvedValue([sent]);
      mocks.getCapturePermission.mockResolvedValueOnce(allowed).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
      renderIncoming();
      const panel = await openCompleted();
      await within(panel).findByRole("button", { name: "Re-Open" });
      fireEvent.click(within(panel).getByRole("button", { name: "Close contract details" }));
      await waitFor(() => expect(panel).toHaveAttribute("data-open", "false"));
      await selectContract(sent.contractNo);
      await waitFor(() => expect(mocks.getCapturePermission).toHaveBeenCalledTimes(2));
      expect(within(panel).queryByRole("button", { name: "Re-Open" })).toBeNull();
      await act(async () => finish(allowed));
      expect(await within(panel).findByRole("button", { name: "Re-Open" })).toBeEnabled();
    });
  });

  it("renders every proposal row returned by the incoming items contract", async () => {
    mocks.getIncoming.mockResolvedValue([
      {
        ...availableItem,
        cycleKey: "proposal:825291",
        contractId: "contract-825291",
        contractNo: "825291",
        eventTitle: "ProposalInAssetInsight",
        kind: "unknown",
        lotCount: 0,
      },
      {
        ...availableItem,
        cycleKey: "proposal:825295",
        contractId: "contract-825295",
        contractNo: "825295",
        eventTitle: "ProposalInAssetInsight",
        kind: "scheduleA",
      },
    ]);

    renderIncoming();

    expect(
      await screen.findByRole("button", { name: "Review 825291" })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Review 825295" })
    ).toBeVisible();
    expect(screen.getAllByText("ProposalInAssetInsight")).toHaveLength(2);
    expect(mocks.getIncoming).toHaveBeenCalledWith();
  });

  it("shows description, customer, consignor and salesperson separately in the queue and selected contract", async () => {
    mocks.getIncoming.mockResolvedValue([{
      ...claimedItem,
      description: "Farm equipment",
      consignorName: "Northfield Consignor",
      salespersonName: "Sam Sales",
    }]);
    renderIncoming();

    const table = await screen.findByRole("table");
    const roles = [
      ["Description", "Farm equipment"],
      ["Customer", "Northfield Plant Ltd"],
      ["Consignor", "Northfield Consignor"],
      ["Salesperson", "Sam Sales"],
    ];
    for (const [role, name] of roles) {
      expect(within(table).getByRole("columnheader", { name: role })).toBeVisible();
      expect(within(table).getByRole("cell", { name })).toHaveAttribute("data-label", role);
    }

    const panel = await selectContract("CV-200");
    for (const [role, name] of roles) {
      const label = within(panel).getAllByRole("term").find((term) => term.textContent === role);
      expect(label?.nextElementSibling).toHaveTextContent(name);
    }
  });

  it("preserves a long description as plain text in the queue and selected contract", async () => {
    const description = `Equipment <img src=x onerror=alert(1)> ${"A".repeat(420)}`;
    mocks.getIncoming.mockResolvedValue([{ ...claimedItem, description }]);
    renderIncoming();

    const table = await screen.findByRole("table");
    const cell = table.querySelector('td[data-label="Description"]');
    expect(cell?.textContent).toBe(description);
    expect(cell).toHaveAttribute("title", description);
    expect(cell?.querySelector("img")).toBeNull();

    const panel = await selectContract("CV-200");
    const label = within(panel).getAllByRole("term").find((term) => term.textContent === "Description");
    expect(label?.nextElementSibling?.textContent).toBe(description);
    expect(label?.nextElementSibling?.querySelector("img")).toBeNull();
    expect(mocks.getIncoming).toHaveBeenCalledTimes(1);
    expect(mocks.getSetup).not.toHaveBeenCalled();
  });

  it("shows unavailable description and contact roles without borrowing other values", async () => {
    mocks.getIncoming.mockResolvedValue([claimedItem]);
    renderIncoming();

    // The queue shows a quiet dash and tells a screen reader "Not supplied"
    // (owner 2026-10-31: "Clean up this UI"); the panel below spells it out.
    const table = await screen.findByRole("table");
    for (const role of ["Description", "Consignor", "Salesperson"]) {
      const cell = table.querySelector(`td[data-label="${role}"]`);
      expect(cell?.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^—$/);
      expect(cell?.querySelector(".sr-only")).toHaveTextContent(/^Not supplied$/);
      expect(cell?.firstElementChild).toHaveAttribute("title", "Not supplied");
      // A phone leaves empty fields out of the card (owner 2026-11-01).
      expect(cell).toHaveAttribute("data-empty", "true");
    }
    expect(table.querySelector('td[data-label="Customer"]')).not.toHaveAttribute("data-empty");
    expect(within(table).getByRole("cell", { name: "Northfield Plant Ltd" })).toHaveAttribute("data-label", "Customer");

    const panel = await selectContract("CV-200");
    for (const role of ["Description", "Consignor", "Salesperson"]) {
      const label = within(panel).getAllByRole("term").find((term) => term.textContent === role);
      expect(label?.nextElementSibling).toHaveTextContent(/^Not supplied$/);
    }
    const customer = within(panel).getAllByRole("term").find((term) => term.textContent === "Customer");
    expect(customer?.nextElementSibling).toHaveTextContent("Northfield Plant Ltd");
  });

  it("gives the table the width until a contract is selected", async () => {
    // Owner 2026-10-31: "allow the table to occupy more space. Use dead space".
    mocks.getIncoming.mockResolvedValue([claimedItem]);
    renderIncoming();

    await screen.findByRole("table");
    const panel = screen.getByRole("complementary", { name: "Selected contract" });
    expect(panel).toHaveAttribute("data-open", "false");
    expect(panel).toBeEmptyDOMElement();
    expect(panel.parentElement).toHaveAttribute("data-panel", "false");

    await selectContract("CV-200");
    expect(panel.parentElement).toHaveAttribute("data-panel", "true");
  });

  it("drops the previous user's rows while the next user's queue loads", async () => {
    let resolveSecondUser!: (items: AuctioneerIncomingItem[]) => void;
    mocks.getIncoming
      .mockResolvedValueOnce([availableItem])
      .mockReturnValueOnce(
        new Promise<AuctioneerIncomingItem[]>((resolve) => {
          resolveSecondUser = resolve;
        })
      );

    const rendered = renderIncoming();
    expect(
      await screen.findByRole("button", { name: "Review CV-100" })
    ).toBeVisible();

    mocks.authUser = {
      _id: "user-2",
      email: "second@example.com",
      username: "Second User",
    };
    rendered.rerender(<IncomingHarness />);

    await waitFor(() => expect(mocks.getIncoming).toHaveBeenCalledTimes(2));
    expect(
      screen.queryByRole("button", { name: "Review CV-100" })
    ).not.toBeInTheDocument();
    expect(screen.getByText(/Loading incoming contracts/)).toBeInTheDocument();
    expect(
      mocks.getIncoming.mock.calls.every((args) => args.length === 0)
    ).toBe(true);

    await act(async () => {
      resolveSecondUser([]);
    });
    expect(await screen.findByText("No assigned lots")).toBeInTheDocument();
  });

  it.each([
    [
      { enabled: false, configured: true },
      "Incoming is currently disabled by your administrator.",
    ],
    [
      { enabled: true, configured: false },
      "Incoming needs an Auctioneer connection before contracts can be loaded.",
    ],
  ])(
    "explains an unavailable integration",
    async (status, message) => {
      mocks.getIncoming.mockResolvedValue([]);
      mocks.getStatus.mockResolvedValue(status);
      renderIncoming();

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByText("Incoming is not configured")).toBeInTheDocument();
    }
  );

  it("surfaces a reachable-status failure as an actionable error", async () => {
    mocks.getIncoming.mockRejectedValue(new Error("network down"));
    mocks.getStatus.mockResolvedValue({
      enabled: true,
      configured: true,
      reachable: false,
      message: "Auctioneer is temporarily offline.",
    });
    renderIncoming();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Auctioneer is temporarily offline."
    );
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeEnabled();
  });

  it("selects a report type and claims an available contract", async () => {
    mocks.claim.mockResolvedValue(setupFor(availableItem, "lotListing"));
    renderIncoming();
    const panel = await selectContract("CV-100");

    const lotListing = within(panel).getByRole("radio", {
      name: /Lot listing/,
    });
    fireEvent.click(lotListing);
    expect(lotListing).toHaveAttribute("aria-checked", "true");
    fireEvent.click(
      within(panel).getByRole("button", {
        name: "Claim and create report",
      })
    );

    await waitFor(() =>
      expect(mocks.claim).toHaveBeenCalledWith("cycle-100", "lotListing")
    );
    await waitFor(() =>
      expect(mocks.routerPush).toHaveBeenCalledWith("/create/lot-listing")
    );
    expect(
      JSON.parse(
        window.sessionStorage.getItem("cv:report-form-handoff:v1") || "null"
      )
    ).toMatchObject({
      version: 1,
      kind: "lot-listing",
      returnTo: "/incoming",
      auctioneer: { reportType: "lotListing" },
    });
  });

  it("refreshes the queue and explains a claim conflict", async () => {
    mocks.claim.mockRejectedValue({ response: { status: 409, data: {} } });
    renderIncoming();
    const panel = await selectContract("CV-100");

    fireEvent.click(
      within(panel).getByRole("button", {
        name: "Claim and create report",
      })
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Another user claimed this contract first. The queue has been refreshed."
    );
    expect(mocks.getIncoming.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // 2026-12-19: a 409 with the server's reason shows that reason, not the race wording.
  it("shows the server's reason for a refused claim", async () => {
    mocks.claim.mockRejectedValue({
      response: { status: 409, data: { message: "You already opened this Appraisal as Salvage. Refresh Incoming to continue it." } },
    });
    renderIncoming();
    const panel = await selectContract("CV-100");
    fireEvent.click(within(panel).getByRole("button", { name: "Claim and create report" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You already opened this Appraisal as Salvage. Refresh Incoming to continue it.");
  });

  it("resumes a work item already claimed by the current user", async () => {
    mocks.getIncoming.mockResolvedValue([claimedItem]);
    renderIncoming();
    const panel = await selectContract("CV-200");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Resume report" })
    );

    await waitFor(() =>
      expect(mocks.getSetup).toHaveBeenCalledWith("work-claimed")
    );
    expect(mocks.routerPush).toHaveBeenCalledWith("/create/asset");
    expect(
      JSON.parse(
        window.sessionStorage.getItem("cv:report-form-handoff:v1") || "null"
      )
    ).toMatchObject({
      version: 1,
      kind: "asset",
      returnTo: "/incoming",
      auctioneer: { reportType: "asset" },
    });
  });

  // Owner 2026-12-08: a Proposal shared by adding a person says who has it open.
  it("names who else has a contract open, with no way to claim or release it", async () => {
    mocks.getIncoming.mockResolvedValue([
      {
        ...availableItem,
        cycleKey: "cycle-held",
        contractNo: "826105",
        status: "claimed",
        claimedByMe: false,
        heldBy: { name: "Shane Mooyman" },
      },
    ]);
    renderIncoming();
    const panel = await selectContract("826105");

    expect(within(panel).getByText("Claimed by Shane Mooyman.")).toBeInTheDocument();
    expect(within(panel).getByText(/Claimed by Shane Mooyman\. It will remain visible/)).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Unavailable" })).toBeDisabled();
    expect(within(panel).queryByRole("button", { name: "Release claim" })).toBeNull();
  });

  it("releases a claimed work item and immediately refreshes", async () => {
    mocks.getIncoming.mockResolvedValue([claimedItem]);
    renderIncoming();
    const panel = await selectContract("CV-200");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Release claim" })
    );

    await waitFor(() =>
      expect(mocks.releaseClaim).toHaveBeenCalledWith("work-claimed")
    );
    expect(mocks.getIncoming.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  // Owner 2026-12-26: the office deleted the lot after its report was made.
  describe("a lot deleted in Auctioneer", () => {
    const message = "This lot was removed in Auctioneer. Ask the office to push it again.";
    const removedItem = { ...claimedItem, status: "report_created" as const, lotRemoved: { message } };

    it("says so, and leaves Incoming only when the user presses Remove", async () => {
      mocks.getIncoming.mockResolvedValue([removedItem]);
      mocks.removeFromIncoming.mockReset().mockImplementation(async () => { mocks.getIncoming.mockResolvedValue([]); });
      renderIncoming();
      const panel = await selectContract("CV-200");

      expect(within(panel).getByText(message)).toBeInTheDocument();
      expect(within(panel).getByText(/Your report and photos stay in My Reports/)).toBeInTheDocument();
      expect(screen.getByText("Removed in Auctioneer")).toBeInTheDocument();
      expect(within(panel).getByRole("button", { name: "Open report" })).toBeEnabled();
      expect(mocks.getCapturePermission).not.toHaveBeenCalled();
      expect(mocks.removeFromIncoming).not.toHaveBeenCalled();

      fireEvent.click(within(panel).getByRole("button", { name: "Remove from Incoming" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Review CV-200" })).not.toBeInTheDocument());
      expect(mocks.removeFromIncoming).toHaveBeenCalledExactlyOnceWith("work-claimed");
    });

    it("keeps the row and gives the reason when it cannot be removed", async () => {
      mocks.getIncoming.mockResolvedValue([removedItem]);
      mocks.removeFromIncoming.mockReset().mockRejectedValue({
        response: { status: 409, data: { message: "This lot can still be sent. Refresh Incoming to see it." } },
      });
      renderIncoming();
      const panel = await selectContract("CV-200");
      fireEvent.click(within(panel).getByRole("button", { name: "Remove from Incoming" }));
      expect(await screen.findByText("This lot can still be sent. Refresh Incoming to see it.")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Review CV-200" })).toBeInTheDocument();
    });

    it("says to send the report once the office pushed it again", async () => {
      mocks.getIncoming.mockResolvedValue([{ ...claimedItem, status: "report_created", lotPushedAgain: true }]);
      renderIncoming();
      const panel = await selectContract("CV-200");
      expect(within(panel).getByText("The office pushed this lot again. Send your report from My Reports.")).toBeInTheDocument();
      expect(screen.getByText("Ready to send")).toBeInTheDocument();
      expect(within(panel).queryByRole("button", { name: "Remove from Incoming" })).not.toBeInTheDocument();
      fireEvent.click(within(panel).getByRole("button", { name: "Open report" }));
      expect(mocks.routerPush).toHaveBeenCalledWith("/reports?search=CV-200");
    });

    it("offers Remove for nothing else", async () => {
      mocks.getIncoming.mockResolvedValue([{ ...claimedItem, status: "report_created" }]);
      renderIncoming();
      const panel = await selectContract("CV-200");
      expect(within(panel).queryByRole("button", { name: "Remove from Incoming" })).not.toBeInTheDocument();
    });
  });

  it("opens an existing report rather than recreating it", async () => {
    /*
       The link NAMES the contract. It used to push the bare list, so the reader
       arrived at 36 rows with nothing selected and nothing opened — which the
       owner reported, reasonably, as the button not working (2026-09-29).
       My Reports seeds its search from ?contract= and picks the tab holding it.
    */
    mocks.getIncoming.mockResolvedValue([
      {
        ...claimedItem,
        status: "report_created",
      },
    ]);
    renderIncoming();
    const panel = await selectContract("CV-200");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Open report" })
    );

    expect(mocks.routerPush).toHaveBeenCalledWith("/reports?search=CV-200");
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("falls back to the whole list when the contract has no number", async () => {
    /*
       A queue row can render as "Number unavailable". Linking to ?contract=
       with nothing after it would narrow My Reports to no rows at all, which is
       worse than showing everything.
    */
    mocks.getIncoming.mockResolvedValue([
      {
        ...claimedItem,
        contractNo: "",
        status: "report_created",
      },
    ]);
    renderIncoming();
    // The row DISPLAYS "Number unavailable", but its aria-label falls back to
    // "Review contract" — the label and the visible text differ here.
    const panel = await selectContract("contract");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Open report" })
    );

    expect(mocks.routerPush).toHaveBeenCalledWith("/reports");
  });

  it("escapes a contract number that would otherwise break the link", async () => {
    // Contract numbers are free text upstream; one with & or # in it would
    // silently truncate the query string.
    mocks.getIncoming.mockResolvedValue([
      {
        ...claimedItem,
        contractNo: "CV/200 & 300",
        status: "report_created",
      },
    ]);
    renderIncoming();
    const panel = await selectContract("CV/200 & 300");

    fireEvent.click(
      within(panel).getByRole("button", { name: "Open report" })
    );

    expect(mocks.routerPush).toHaveBeenCalledWith(
      "/reports?search=CV%2F200%20%26%20300"
    );
  });

  /*
     Owner 2026-12-11: a whole-contract Proposal pushed to several people.
     Each sends their report to the Originator (the salesperson on it), who
     merges them and sends one report to Auctioneer 2.0. "The 'Send to
     Originator' button will only show when it is applicable": the server
     says when, with canSendToOriginator.
  */
  describe("shared Proposal and its Originator", () => {
    const at = "2026-12-11T12:00:00.000Z";
    const personRow: AuctioneerIncomingItem = {
      ...claimedItem,
      cycleKey: "proposal-contract:826200:user-1",
      workItemId: "work-person",
      contractId: "contract-826200",
      contractNo: "826200",
      kind: "unknown",
      status: "report_created",
      reportId: "report-person",
      salespersonName: "Pat Lee",
    };
    const originatorRow: AuctioneerIncomingItem = {
      ...personRow,
      cycleKey: "proposal-contract:826200:user-1-originator",
      workItemId: "work-originator",
      reportId: "report-originator",
    };

    it("offers Send to the Originator only when the server says it applies, and asks first", async () => {
      mocks.getIncoming.mockResolvedValue([
        { ...personRow, sharedProposal: { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, canSendToOriginator: true } },
        {
          ...personRow,
          cycleKey: "proposal-contract:826201:user-1",
          workItemId: "work-other",
          contractId: "contract-826201",
          contractNo: "826201",
          sharedProposal: { originator: { id: "user-pat", name: "Pat Lee", isMe: false } },
        },
      ]);
      mocks.sendToOriginator.mockResolvedValue({ workItemId: "work-person", sentToOriginator: { name: "Pat Lee", at } });
      renderIncoming();

      // Not applicable: nothing extra at all.
      let panel = await selectContract("826201");
      expect(within(panel).queryByRole("button", { name: /Send to/ })).toBeNull();
      expect(within(panel).queryByText(/Sent to/)).toBeNull();
      expect(within(panel).getByRole("button", { name: "Open report" })).toBeEnabled();

      panel = await selectContract("826200");
      fireEvent.click(within(panel).getByRole("button", { name: "Send to Pat Lee" }));
      const dialog = await screen.findByRole("alertdialog", { name: "Send to Pat Lee?" });
      expect(dialog).toHaveTextContent(
        "Pat Lee merges everyone's reports for contract 826200 and sends one report to Auctioneer 2.0. You can take yours back until then."
      );

      // Cancel sends nothing.
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(mocks.sendToOriginator).not.toHaveBeenCalled();

      const calls = mocks.getIncoming.mock.calls.length;
      fireEvent.click(within(panel).getByRole("button", { name: "Send to Pat Lee" }));
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));
      await waitFor(() => expect(mocks.sendToOriginator).toHaveBeenCalledExactlyOnceWith("work-person"));
      await waitFor(() => expect(mocks.getIncoming.mock.calls.length).toBeGreaterThan(calls));
      expect(mocks.routerPush).not.toHaveBeenCalled();
    });

    it("shows the server's own refusal when sending to the Originator is refused", async () => {
      mocks.getIncoming.mockResolvedValue([
        { ...personRow, sharedProposal: { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, canSendToOriginator: true } },
      ]);
      mocks.sendToOriginator.mockRejectedValue({
        response: { status: 409, data: { success: false, message: "Pat Lee has already sent the merged report.", code: "auctioneer_proposal_handover_sent" } },
        message: "Request failed with status code 409",
      });
      renderIncoming();
      const panel = await selectContract("826200");
      fireEvent.click(within(panel).getByRole("button", { name: "Send to Pat Lee" }));
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Send" }));

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("Pat Lee has already sent the merged report.");
      expect(alert).not.toHaveTextContent(/Another user claimed|status code/);
    });

    it("says the report is with the Originator and lets the person take it back", async () => {
      mocks.getIncoming.mockResolvedValue([
        { ...personRow, sharedProposal: { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at } } },
      ]);
      mocks.takeBackFromOriginator.mockResolvedValue({ workItemId: "work-person", takenBack: true });
      renderIncoming();
      const panel = await selectContract("826200");

      expect(within(panel).getByText("Sent to Pat Lee to merge · 11 Dec")).toBeInTheDocument();
      expect(within(panel).queryByRole("button", { name: /Send to/ })).toBeNull();
      const calls = mocks.getIncoming.mock.calls.length;
      fireEvent.click(within(panel).getByRole("button", { name: "Take back" }));
      await waitFor(() => expect(mocks.takeBackFromOriginator).toHaveBeenCalledExactlyOnceWith("work-person"));
      await waitFor(() => expect(mocks.getIncoming.mock.calls.length).toBeGreaterThan(calls));
    });

    // Once merged, a report cannot be taken back (the server refuses it).
    it("says a report the Originator has merged is merged, with no Take back", async () => {
      mocks.getIncoming.mockResolvedValue([
        { ...personRow, sharedProposal: { originator: { id: "user-pat", name: "Pat Lee", isMe: false }, sentToOriginator: { at, merged: true } } },
      ]);
      renderIncoming();
      const panel = await selectContract("826200");

      expect(within(panel).getByText("Sent to Pat Lee · merged")).toBeInTheDocument();
      expect(within(panel).queryByText(/to merge/)).toBeNull();
      expect(within(panel).queryByRole("button", { name: "Take back" })).toBeNull();
      expect(within(panel).queryByRole("button", { name: /Send to/ })).toBeNull();
      expect(mocks.takeBackFromOriginator).not.toHaveBeenCalled();
    });

    it("lists what was sent to the Originator and merges it again, then shows the report being prepared", async () => {
      mocks.getIncoming.mockResolvedValue([
        {
          ...originatorRow,
          sharedProposal: {
            originator: { id: "user-1", name: "Alex Morgan", isMe: true },
            received: [
              { workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: true },
              { workItemId: "work-b", fromName: "Riley Moss", reportId: "report-b", at, merged: false },
            ],
            merged: { reportId: "merged-old", at },
          },
        },
      ]);
      mocks.mergeReceived.mockResolvedValue({
        workItemId: "work-originator", reportId: "merged-new", status: "processing", resumed: false,
        sourceCount: 3, mergedFrom: ["Shane Mooyman", "Riley Moss"], lotCount: 9,
      });
      renderIncoming();
      const panel = await selectContract("826200");

      const list = within(panel).getByRole("list", { name: "Sent to you to merge" });
      const entries = within(list).getAllByRole("listitem");
      expect(entries[0]).toHaveTextContent("Shane Mooyman · 11 Dec");
      expect(entries[0]).toHaveTextContent("merged");
      expect(entries[1]).toHaveTextContent("Riley Moss · 11 Dec");
      expect(entries[1]).not.toHaveTextContent("merged");
      expect(within(panel).queryByText(/Merged report ready/)).toBeNull();

      // The queue read after merging lists everything as merged.
      mocks.getIncoming.mockResolvedValue([
        {
          ...originatorRow,
          sharedProposal: {
            originator: { id: "user-1", name: "Alex Morgan", isMe: true },
            received: [
              { workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: true },
              { workItemId: "work-b", fromName: "Riley Moss", reportId: "report-b", at, merged: true },
            ],
            merged: { reportId: "merged-new", at },
          },
        },
      ]);
      fireEvent.click(within(panel).getByRole("button", { name: "Merge again" }));
      await waitFor(() => expect(mocks.mergeReceived).toHaveBeenCalledExactlyOnceWith("work-originator"));
      expect(mocks.claim).not.toHaveBeenCalled();
      // Still being prepared: no preview to open yet, so it says so with a link.
      expect(await within(panel).findByText(/Merged report is being prepared/)).toBeInTheDocument();
      expect(within(panel).queryByRole("button", { name: /Merge/ })).toBeNull();
      expect(within(panel).getByRole("link", { name: "Open the merged report" })).toHaveAttribute(
        "href", "/previews?reportId=merged-new&reportType=asset"
      );
      expect(mocks.routerPush).not.toHaveBeenCalled();
    });

    it("claims an unclaimed Proposal as an Asset report before merging, without opening the form", async () => {
      mocks.getIncoming.mockResolvedValue([
        {
          ...availableItem,
          cycleKey: "proposal-contract:826200:user-1",
          contractId: "contract-826200",
          contractNo: "826200",
          kind: "unknown",
          sharedProposal: {
            originator: { id: "user-1", name: "Alex Morgan", isMe: true },
            received: [{ workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: false }],
          },
        },
      ]);
      mocks.claim.mockResolvedValue({
        ...setupFor({ ...availableItem, cycleKey: "proposal-contract:826200:user-1", contractId: "contract-826200", contractNo: "826200" }),
        workItemId: "work-claimed-now",
      });
      mocks.mergeReceived.mockResolvedValue({
        workItemId: "work-claimed-now", reportId: "merged-1", status: "preview", resumed: false,
        sourceCount: 1, mergedFrom: ["Shane Mooyman"], lotCount: 4,
      });
      renderIncoming();
      const panel = await selectContract("826200");

      fireEvent.click(within(panel).getByRole("button", { name: "Merge into one report" }));
      await waitFor(() => expect(mocks.mergeReceived).toHaveBeenCalledExactlyOnceWith("work-claimed-now"));
      expect(mocks.claim).toHaveBeenCalledExactlyOnceWith("proposal-contract:826200:user-1", "asset");
      await waitFor(() => expect(mocks.routerPush).toHaveBeenCalledWith("/previews?reportId=merged-1&reportType=asset"));
      expect(mocks.routerPush).not.toHaveBeenCalledWith("/create/asset");
      expect(window.sessionStorage.getItem("cv:report-form-handoff:v1")).toBeNull();
    });

    it("opens the merged report once everything sent has been merged", async () => {
      mocks.getIncoming.mockResolvedValue([
        {
          ...originatorRow,
          sharedProposal: {
            originator: { id: "user-1", name: "Alex Morgan", isMe: true },
            received: [{ workItemId: "work-a", fromName: "Shane Mooyman", reportId: "report-a", at, merged: true }],
            merged: { reportId: "merged-9", at },
          },
        },
      ]);
      renderIncoming();
      const panel = await selectContract("826200");

      expect(within(panel).getByText(/Merged report ready/)).toBeInTheDocument();
      expect(within(panel).getByRole("link", { name: "Open the merged report" })).toHaveAttribute(
        "href", "/previews?reportId=merged-9&reportType=asset"
      );
      expect(within(panel).queryByRole("button", { name: /Merge/ })).toBeNull();
    });
  });
});


describe("arrival request states", () => {
  it("shows a load failure instead of an empty queue", async () => {
    mocks.search = "arrival";
    mocks.getIncoming.mockResolvedValue([]);
    mocks.getStatus.mockResolvedValue({ enabled: true, configured: true });
    mocks.getArrivalPhotoRequests.mockRejectedValue(new Error("network unavailable"));
    render(<SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}><IncomingPage /></SWRConfig>);
    fireEvent.click(await screen.findByRole("tab", { name: /Arrival Photo Requests/ }));
    await screen.findByText(/Arrival photo requests could not be loaded/);
    expect(screen.queryByText("No arrival photo requests")).not.toBeInTheDocument();
  });
  // Owner, 2026-11-04: Waiting / Completed inside the tab; sent ones go to Completed.
  it("lists the requests already sent on its Completed tab", async () => {
    mocks.search = "tab=arrival";
    mocks.getIncoming.mockResolvedValue([]);
    mocks.getStatus.mockResolvedValue({ enabled: true, configured: true });
    mocks.getArrivalPhotoRequests.mockResolvedValue([]);
    mocks.getCompletedArrivalPhotoRequests.mockResolvedValue([{
      requestId: "done-1", requestedAt: "2026-11-04T19:03:00Z", requestedBy: "Femi John", receivedAt: "2026-11-04T19:20:00Z",
      photoCount: 12, lotId: "lot-1", lotNumber: "0563", description: "2017 Ford Ranger Truck", serialNumber: null,
      make: null, model: null, year: null, location: null, contractId: "c-1", contractNumber: "825589",
      consignorName: "Mike Yurkiw", eventNumber: null,
    }]);
    render(<SWRConfig value={{ provider: () => new Map() }}><IncomingPage /></SWRConfig>);
    const arrivalTabs = await screen.findByRole("tablist", { name: "Arrival photo requests" });
    const completed = await within(arrivalTabs).findByRole("tab", { name: /Completed 1/ });
    expect(within(arrivalTabs).getByRole("tab", { name: /Waiting 0/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(completed);
    const row = await screen.findByTestId("completed-arrival-photo-request");
    expect(row).toHaveTextContent("0563");
    expect(row).toHaveTextContent("825589");
    expect(row).toHaveTextContent("12");
    expect(within(row).getByRole("img", { name: "1 of 1" })).toHaveTextContent(/^1$/);
    // The heading the owner asked to keep.
    expect(screen.getByText("Assigned contract queue")).toBeInTheDocument();
    mocks.search = "";
  });
  it("opens on Completed from the link Lot Listing follows after sending", async () => {
    mocks.search = "tab=arrival&view=completed";
    mocks.getArrivalPhotoRequests.mockResolvedValue([]);
    mocks.getCompletedArrivalPhotoRequests.mockResolvedValue([]);
    render(<SWRConfig value={{ provider: () => new Map() }}><IncomingPage /></SWRConfig>);
    const arrivalTabs = await screen.findByRole("tablist", { name: "Arrival photo requests" });
    await waitFor(() => expect(within(arrivalTabs).getByRole("tab", { name: /Completed/ })).toHaveAttribute("aria-selected", "true"));
    await screen.findByText("No arrival photos sent yet");
    mocks.search = "";
  });
  it("reacts to a cached route changing to the arrival query", async () => {
    mocks.search = "";
    mocks.getArrivalPhotoRequests.mockResolvedValue([]);
    const view = render(<SWRConfig value={{ provider: () => new Map() }}><IncomingPage /></SWRConfig>);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Outstanding/ })).toHaveAttribute("aria-selected", "true"));
    mocks.search = "tab=arrival";
    view.rerender(<SWRConfig value={{ provider: () => new Map() }}><IncomingPage /></SWRConfig>);
    await waitFor(() => expect(screen.getByRole("tab", { name: /Arrival Photo Requests/ })).toHaveAttribute("aria-selected", "true"));
    mocks.search = "";
  });
});
