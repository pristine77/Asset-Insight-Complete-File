import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceNotification } from "@/services/notifications";
import { NotificationsService } from "@/services/notifications";
import { previewReminderDetails } from "@/lib/previewReminderNotification";
import NotificationModal from "./NotificationModal";
import NotificationsPage from "@/app/(main)/notifications/page";

const mocks = vi.hoisted(() => ({ ownerId: "owner-1", swr: vi.fn(), push: vi.fn(), toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("swr", () => ({ default: mocks.swr, mutate: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/components/ui/toast", () => ({ toast: mocks.toast }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("@/context/AuthContext", () => ({ useAuthContext: () => ({ user: { _id: mocks.ownerId } }) }));
vi.mock("next/link", () => ({ default: ({ children, prefetch: _prefetch, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => <a {...props}>{children}</a> }));
vi.mock("@/services/notifications", () => ({
  notificationCacheKey: () => "/notifications?page=1&limit=10",
  NotificationsService: { list: vi.fn(), markRead: vi.fn().mockResolvedValue(undefined), markAllRead: vi.fn(), remove: vi.fn() },
}));
const reportId = "69209256be08b81c6d33e76f";
const reminder: WorkspaceNotification = {
  id: "notice-1", type: "preview_review_reminder", title: "Report needs correction", body: "Legacy message", read: false, createdAt: "2026-09-13T10:00:00Z",
  data: { subject: "Please review contract 93530", message: "Hello appraiser,\n\nReview your saved lots.\nThank you.", reportError: "FMV missing for lots 1 and 5.", correctionSteps: ["Enter an amount for each missing value.", "Save and resubmit once."], reportId, reportType: "LotListing", contractNo: "93530", route: "javascript:alert(1)" },
};
beforeEach(() => {
  mocks.ownerId = "owner-1";
  vi.clearAllMocks();
  mocks.swr.mockReturnValue({ data: { items: [reminder], total: 1, unreadCount: 1 }, isLoading: false });
});

describe("full saved preview notification messages", () => {
  it("opens a full message without navigating and uses an explicit safe related-preview link", () => {
    const onClose = vi.fn();
    render(<NotificationModal onClose={onClose} />);
    fireEvent.click(screen.getByRole("link", { name: /Report needs correction/ }));
    expect(onClose).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Please review contract 93530" })).toBeVisible();
    expect(screen.getByText("FMV missing for lots 1 and 5.")).toBeVisible();
    expect(screen.getByText("Save and resubmit once.")).toBeVisible();
    expect(screen.getByText(/Hello appraiser/).textContent).toBe(reminder.data!.message);
    expect(screen.getByRole("link", { name: "Open related preview" })).toHaveAttribute("href", `/previews?reportId=${reportId}&reportType=lotListing`);
    fireEvent.click(screen.getByRole("button", { name: "Back to notifications" }));
    expect(screen.getByRole("link", { name: /Report needs correction/ })).toHaveFocus();
    expect(NotificationsService.markRead).toHaveBeenCalledWith("notice-1");
  });

  it("preserves a 12k body and literal markup without creating HTML elements", () => {
    const message = `<script>not executable</script>\n${"Review this lot. ".repeat(800)}\nEND OF MESSAGE`;
    mocks.swr.mockReturnValue({ data: { items: [{ ...reminder, data: { ...reminder.data, message } }] } });
    const { container } = render(<NotificationModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("link", { name: /Report needs correction/ }));
    expect(screen.getByText(/END OF MESSAGE/).textContent).toBe(message);
    expect(container.querySelector("script")).toBeNull();
  });

  it("keeps full details readable even if the read receipt fails", async () => {
    vi.mocked(NotificationsService.markRead).mockRejectedValueOnce(new Error("offline"));
    render(<NotificationModal onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("link", { name: /Report needs correction/ }));
    expect(await screen.findByText("FMV missing for lots 1 and 5.")).toBeVisible();
  });

  it("lets the notification center expand the same full message and report action", () => {
    render(<NotificationsPage />);
    fireEvent.click(screen.getByText("Read message and report guidance"));
    expect(screen.getByText("FMV missing for lots 1 and 5.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open related preview" })).toBeVisible();
  });

  it("does not change unrelated CRM notification navigation", () => {
    mocks.swr.mockReturnValue({ data: { items: [{ ...reminder, type: "crm_task", title: "CRM task", data: { route: "/incoming" } }] } });
    const onClose = vi.fn();
    render(<NotificationModal onClose={onClose} />);
    fireEvent.click(screen.getByRole("link", { name: /CRM task/ }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.queryByLabelText("Report notification details")).toBeNull();
  });

  it("links canonical CRM task and transfer notices to the new workspace", () => {
    mocks.swr.mockReturnValue({ data: { items: [
      { ...reminder, id: "crm-task", type: "crm_due", title: "Call prospect", data: { taskId: reportId, route: "/incoming" } },
      { ...reminder, id: "crm-transfer", type: "crm_transfer_request", title: "Transfer request", data: { leadId: reportId } },
    ] } });
    render(<NotificationModal onClose={vi.fn()} />);
    expect(screen.getByRole("link", { name: /Call prospect/ })).toHaveAttribute("href", `/crm/tasks?task=${reportId}`);
    expect(screen.getByRole("link", { name: /Transfer request/ })).toHaveAttribute("href", "/crm/transfers");
    expect(NotificationsService.markRead).not.toHaveBeenCalled();
  });

  it("offers the same CRM task link in the full notification center", () => {
    mocks.swr.mockReturnValue({ data: { items: [{ ...reminder, type: "crm_due", title: "Call prospect", data: { taskId: reportId } }], total: 1, unreadCount: 1 } });
    render(<NotificationsPage />);
    expect(screen.getByRole("link", { name: "Open CRM" })).toHaveAttribute("href", `/crm/tasks?task=${reportId}`);
    expect(NotificationsService.markRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Open CRM" }));
    expect(NotificationsService.markRead).toHaveBeenCalledWith("notice-1");
  });

  it.each(["javascript:alert(1)", "../../account", "report-1", ""])("does not create a preview link from invalid id %s", (id) => {
    expect(previewReminderDetails({ ...reminder, data: { ...reminder.data, reportId: id } })?.previewHref).toBeNull();
  });
  it("supports old body-only reminders and rejects unrelated report types", () => {
    expect(previewReminderDetails({ ...reminder, data: {} })?.message).toBe("Legacy message");
    expect(previewReminderDetails({ ...reminder, data: { reportId, reportType: "Salvage" } })?.previewHref).toBeNull();
    expect(previewReminderDetails({ ...reminder, type: undefined, data: { type: "preview_review_reminder", message: "From push" } })?.message).toBe("From push");
  });
  it.each(["/drafts", "/dashboard"])("keeps legacy %s draft reminders linked to Drafts instead of treating their ID as a report", (route) => {
    expect(previewReminderDetails({ ...reminder, data: { reportId, reportType: "LotListing", contractNo: "93530", route } }))
      .toMatchObject({ previewHref: "/drafts", linkLabel: "Open drafts", message: reminder.body });
  });

  describe("deleting several at once (owner, 2026-11-26: \"multi notification deletion\")", () => {
    const crm = (id: string, title: string): WorkspaceNotification => ({
      id, type: "crm_due", title, body: `${title} is overdue.`, read: true, createdAt: "2026-11-26T10:00:00Z", data: { route: "/incoming" },
    });
    const three = [crm("n-1", "CRM Task Overdue A"), crm("n-2", "CRM Task Overdue B"), crm("n-3", "CRM Tasks Need Attention")];

    beforeEach(() => {
      mocks.swr.mockReturnValue({ data: { items: three, total: 3, unreadCount: 0 }, isLoading: false });
      vi.mocked(NotificationsService.remove).mockResolvedValue(undefined);
    });

    it("Select shows a box on each notification; a row ticks instead of opening, and the row trash buttons step aside", () => {
      const onClose = vi.fn();
      render(<NotificationModal onClose={onClose} />);
      expect(screen.queryByRole("group", { name: "Select notifications" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      expect(screen.getByRole("group", { name: "Select notifications" })).toBeVisible();
      expect(screen.queryByRole("button", { name: /^Delete CRM/ })).toBeNull();
      expect(screen.queryByRole("link", { name: /CRM Task Overdue A/ })).toBeNull();
      fireEvent.click(screen.getByText("CRM Task Overdue A"));
      expect(screen.getByRole("checkbox", { name: "Select CRM Task Overdue A" })).toBeChecked();
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByText("1 selected")).toBeVisible();
      expect(screen.getByRole("button", { name: /Delete 1 selected/ })).toBeEnabled();
    });

    it("Select all, one confirmation, then every selected notification is deleted and selecting ends", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      render(<NotificationModal onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      const bar = screen.getByRole("group", { name: "Select notifications" });
      fireEvent.click(within(bar).getByRole("checkbox"));
      expect(screen.getByText("3 selected")).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: /Delete 3 selected/ }));
      expect(confirm).toHaveBeenCalledWith("Delete 3 selected notifications?");
      await waitFor(() => expect(mocks.toast.success).toHaveBeenCalledWith("Deleted 3 notifications"));
      expect(vi.mocked(NotificationsService.remove).mock.calls.map(([id]) => id)).toEqual(["n-1", "n-2", "n-3"]);
      expect(screen.queryByRole("group", { name: "Select notifications" })).toBeNull();
      confirm.mockRestore();
    });

    it("deletes nothing when the confirmation is cancelled", () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      render(<NotificationModal onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select CRM Task Overdue B" }));
      fireEvent.click(screen.getByRole("button", { name: /Delete 1 selected/ }));
      expect(NotificationsService.remove).not.toHaveBeenCalled();
      expect(screen.getByRole("checkbox", { name: "Select CRM Task Overdue B" })).toBeChecked();
      confirm.mockRestore();
    });

    it("one the server refuses stays selected, with a message; the others are deleted", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      vi.mocked(NotificationsService.remove).mockImplementation(async (id: string) => {
        if (id === "n-2") throw new Error("Notification not found");
      });
      render(<NotificationModal onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select CRM Task Overdue A" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select CRM Task Overdue B" }));
      fireEvent.click(screen.getByRole("button", { name: /Delete 2 selected/ }));
      await waitFor(() => expect(mocks.toast.error).toHaveBeenCalledWith("1 notification could not be deleted. Try again."));
      expect(mocks.toast.success).toHaveBeenCalledWith("Deleted 1 notification");
      expect(screen.getByRole("checkbox", { name: "Select CRM Task Overdue B" })).toBeChecked();
      expect(screen.queryByRole("checkbox", { name: "Select CRM Task Overdue A" })).toBeNull();
      expect(screen.getByRole("group", { name: "Select notifications" })).toBeVisible();
      confirm.mockRestore();
    });

    it("Cancel leaves selecting with nothing deleted", () => {
      render(<NotificationModal onClose={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select CRM Tasks Need Attention" }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByRole("group", { name: "Select notifications" })).toBeNull();
      expect(screen.getByRole("link", { name: /CRM Tasks Need Attention/ })).toBeVisible();
      expect(NotificationsService.remove).not.toHaveBeenCalled();
    });

    it("does not carry a pending deletion receipt or selection into another account", async () => {
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
      let finishDelete!: () => void;
      vi.mocked(NotificationsService.remove).mockReturnValue(new Promise<void>((resolve) => {
        finishDelete = resolve;
      }));
      const onClose = vi.fn();
      const { rerender } = render(<NotificationModal onClose={onClose} />);
      fireEvent.click(screen.getByRole("button", { name: "Select" }));
      fireEvent.click(screen.getByRole("checkbox", { name: "Select CRM Task Overdue B" }));
      fireEvent.click(screen.getByRole("button", { name: "Delete 1 selected" }));
      expect(NotificationsService.remove).toHaveBeenCalledOnce();
      mocks.ownerId = "owner-2";
      rerender(<NotificationModal onClose={onClose} />);
      await act(async () => { finishDelete(); });
      expect(screen.queryByRole("group", { name: "Select notifications" })).toBeNull();
      expect(screen.getByRole("link", { name: /CRM Task Overdue B/ })).toBeVisible();
      expect(mocks.toast.success).not.toHaveBeenCalled();
      confirm.mockRestore();
    });
  });

  it("does not treat arbitrary dashboard URLs as legacy draft reminders", () => {
    for (const route of ["https://example.test/dashboard", "//example.test/dashboard", "/dashboard/other"]) {
      expect(previewReminderDetails({ ...reminder, data: { ...reminder.data, route } }))
        .toMatchObject({ previewHref: `/previews?reportId=${reportId}&reportType=lotListing`, linkLabel: "Open related preview" });
    }
  });
});
