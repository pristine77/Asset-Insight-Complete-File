/*
 * Dashboard layout (owner, 2026-11-28: "use the empty space"): Reports, Lots
 * and Incoming work sit in one row of three tiles, the Reporting activity
 * chart follows across the full width, and Recent reports comes straight
 * after. The data, the Open queue link and the 7D/31D/6M range buttons are
 * unchanged.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardAnalytics } from "@/services/dashboard";
import DashboardPage from "./page";

const mocks = vi.hoisted(() => ({
  dynamicIndex: 0,
  routerPush: vi.fn(),
  getAnalytics: vi.fn(),
  getMyReports: vi.fn(),
  getStatus: vi.fn(),
  getIncomingSummary: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.routerPush, replace: vi.fn(), refresh: vi.fn(), prefetch: vi.fn(), back: vi.fn(), forward: vi.fn() }),
}));
// The page loads four components lazily, in this order: Real Estate form,
// Salvage form, the activity chart, the leaderboard. Only the chart matters.
vi.mock("next/dynamic", () => ({
  default: () => {
    const index = mocks.dynamicIndex++;
    return function Deferred({ data }: { data?: unknown[] }) {
      return index === 2 ? <div data-testid="activity-chart" data-points={data?.length ?? 0} /> : null;
    };
  },
}));
vi.mock("@/components/BottomDrawer", () => ({ default: () => null }));
vi.mock("@/components/dashboard/WorkspaceClock", () => ({ WorkspaceClock: () => <span>Clock</span> }));
vi.mock("@/components/reports/ReportThumbnail", () => ({ ReportThumbnail: () => <span /> }));
vi.mock("@/context/AuthContext", () => ({
  useAuthContext: () => ({ user: { _id: "user-1", username: "femi" }, sessionPresent: true }),
}));
vi.mock("@/services/auctioneer", () => ({
  AuctioneerService: { getStatus: mocks.getStatus, getIncomingSummary: mocks.getIncomingSummary },
}));
vi.mock("@/services/salvage", () => ({ salvageStatusPath: (id: string) => `/salvage/status/${id}` }));
vi.mock("@/services/dashboard", () => ({ DashboardService: { getAnalytics: mocks.getAnalytics } }));
vi.mock("@/services/reportDrafts", () => ({ draftKindForRecord: () => "asset" }));
vi.mock("@/services/reportFormNavigation", () => ({ navigateToReportForm: vi.fn() }));
vi.mock("@/services/reports", () => ({ ReportsService: { getMyReports: mocks.getMyReports } }));

const analytics: DashboardAnalytics = {
  rangeDays: 31,
  generatedAt: "2026-11-28T12:00:00.000Z",
  totals: { reports: 14, lots: 52 },
  series: [
    { date: "2026-11-26", reports: 2, lots: 7 },
    { date: "2026-11-27", reports: 5, lots: 19 },
    { date: "2026-11-28", reports: 7, lots: 26 },
  ],
  leaderboard: { entries: [], totals: { users: 1, reports: 14, lots: 52 } },
};

function renderDashboard() {
  // A fresh SWR cache per test, so one test's data never leaks into another.
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <DashboardPage />
    </SWRConfig>
  );
}

describe("Dashboard summary layout", () => {
  beforeEach(() => {
    mocks.routerPush.mockReset();
    mocks.getAnalytics.mockReset().mockResolvedValue(analytics);
    mocks.getMyReports.mockReset().mockResolvedValue([]);
    mocks.getStatus.mockReset().mockResolvedValue({ enabled: true, configured: true });
    mocks.getIncomingSummary.mockReset().mockResolvedValue({ availableCount: 9 });
  });

  it("puts Reports, Lots and Incoming work in one row of three tiles", async () => {
    renderDashboard();

    const tiles = screen.getByTestId("dashboard-tiles");
    await within(tiles).findByText("14");
    expect(tiles).toHaveClass("metricRow");
    // Exactly three tiles, in this order, all children of the one row.
    expect(tiles.children).toHaveLength(3);
    const [reports, lots, incoming] = Array.from(tiles.children) as HTMLElement[];
    expect(reports).toHaveTextContent("Reports · 31 days14");
    expect(lots).toHaveTextContent("Lots · 31 days52");
    expect(incoming).toHaveTextContent("Incoming work");
    expect(await within(incoming).findByText("9 available")).toBeInTheDocument();

    fireEvent.click(within(incoming).getByRole("button", { name: "Open queue" }));
    expect(mocks.routerPush).toHaveBeenCalledWith("/incoming");
  });

  it("runs the activity chart after the tiles and before Recent reports", async () => {
    renderDashboard();

    const tiles = screen.getByTestId("dashboard-tiles");
    const activity = screen.getByTestId("dashboard-activity");
    const recent = screen.getByRole("region", { name: "Recent reports" });

    // Its own full-width block straight after the tile row, not a column
    // beside the tiles.
    expect(tiles.nextElementSibling).toBe(activity);
    expect(tiles.contains(activity)).toBe(false);
    expect(activity.parentElement).toBe(tiles.parentElement);
    expect(tiles.compareDocumentPosition(activity) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(activity.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(within(activity).getByRole("heading", { name: "Lots and reports by date" })).toBeInTheDocument();
    expect(await within(activity).findByTestId("activity-chart")).toHaveAttribute("data-points", "3");
  });

  it("keeps the 7D / 31D / 6M range buttons, which relabel the tiles", async () => {
    renderDashboard();
    const tiles = screen.getByTestId("dashboard-tiles");
    await within(tiles).findByText("14");

    const range = screen.getByLabelText("Activity range");
    expect(within(range).getAllByRole("button").map((button) => button.textContent)).toEqual(["7D", "31D", "6M"]);

    fireEvent.click(within(range).getByRole("button", { name: "6M" }));
    await waitFor(() => expect(mocks.getAnalytics).toHaveBeenLastCalledWith(183));
    expect(within(tiles).getByText("Reports · 6 months")).toBeInTheDocument();
    expect(within(tiles).getByText("Lots · 6 months")).toBeInTheDocument();
  });
});
