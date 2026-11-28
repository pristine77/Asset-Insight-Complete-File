/**
 * Drafts window: a draft kept after its upload was accepted shows again only
 * when its report stopped without a preview, with the reason (2026-11-05).
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InputsHistoryModal from "./InputsHistoryModal";

const mocks = vi.hoisted(() => ({ list: vi.fn(), delete: vi.fn(), localDelete: vi.fn(), smartDelete: vi.fn(), error: vi.fn(), success: vi.fn(), userId: "user-1" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/context/AuthContext", () => ({ useAuthContext: () => ({ user: { _id: mocks.userId } }) }));
vi.mock("@/components/forms/drafts/storage", () => ({
  deleteScopedDraft: mocks.localDelete,
  listScopedDrafts: vi.fn(async () => []),
}));
vi.mock("@/components/forms/smartUpload/storage", () => ({ deleteSmartUploadDraft: mocks.smartDelete }));
vi.mock("@/services/reportDrafts", () => ({
  ReportDraftService: { list: mocks.list, delete: mocks.delete },
  draftKindForRecord: (draft: any) => (draft.type === "lotListing" ? "lot-listing" : "asset"),
}));
vi.mock("@/services/reportFormNavigation", () => ({ navigateToReportForm: vi.fn() }));
vi.mock("@/services/savedInputs", () => ({ SavedInputService: { getAll: vi.fn(async () => []) } }));
vi.mock("@/components/ui/toast", () => ({ toast: { error: mocks.error, success: mocks.success, info: vi.fn() } }));

const base = {
  user: "user-1", type: "asset", storageMode: "r2_media", revision: 3, contractNo: "95200", formData: {},
  lots: [{}, {}], media: [], createdAt: "2026-11-04T15:00:00.000Z", updatedAt: "2026-11-04T15:05:00.000Z",
};

describe("Drafts window", () => {
  beforeEach(() => {
    for (const value of Object.values(mocks)) if (typeof value === "function") value.mockReset();
    mocks.userId = "user-1";
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  const draft = { ...base, _id: "kept", clientDraftId: "kept", discardRevision: "a".repeat(64) };

  it("discards the displayed snapshot and clears local copies only after confirmation", async () => {
    mocks.list.mockResolvedValue([draft]);
    let done!: () => void;
    mocks.delete.mockReturnValue(new Promise<void>((resolve) => { done = resolve; }));
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete 95200" }));
    expect(mocks.delete).toHaveBeenCalledExactlyOnceWith("kept", draft.discardRevision);
    expect(mocks.localDelete).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Delete 95200" })).toBeInTheDocument();
    done();
    await waitFor(() => expect(mocks.localDelete).toHaveBeenCalledExactlyOnceWith("user-1", "asset", "kept"));
    expect(mocks.smartDelete).toHaveBeenCalledExactlyOnceWith("user-1", "asset", "kept");
    expect(screen.queryByRole("button", { name: "Delete 95200" })).not.toBeInTheDocument();
  });

  it.each(["conflict", "uncertain"])("keeps the row and local photos on %s without fetching a newer token", async (failure) => {
    mocks.list.mockResolvedValue([draft]);
    mocks.delete.mockRejectedValue(failure === "conflict" ? { response: { status: 409, data: { message: "Draft changed. Reopen Drafts." } } } : new Error("Deletion unconfirmed"));
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete 95200" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalled());
    expect(screen.getByRole("button", { name: "Delete 95200" })).toBeInTheDocument();
    expect(mocks.localDelete).not.toHaveBeenCalled();
    expect(mocks.smartDelete).not.toHaveBeenCalled();
    expect(mocks.list).toHaveBeenCalledTimes(1);
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it("does not clear local copies for a late receipt after switching accounts", async () => {
    mocks.list.mockResolvedValue([draft]);
    let done!: () => void;
    mocks.delete.mockReturnValue(new Promise<void>((resolve) => { done = resolve; }));
    const props = { isOpen: true, onClose: vi.fn(), onLoadInput: vi.fn() };
    const view = render(<InputsHistoryModal {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete 95200" }));
    mocks.userId = "user-2";
    view.rerender(<InputsHistoryModal {...props} />);
    done();
    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(mocks.localDelete).not.toHaveBeenCalled();
    expect(mocks.smartDelete).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  const second = { ...base, _id: "second", clientDraftId: "second", contractNo: "95201", discardRevision: "b".repeat(64) };

  it("deletes several selected drafts after one confirmation", async () => {
    mocks.list.mockResolvedValue([draft, second]);
    mocks.delete.mockResolvedValue(undefined);
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Select drafts" }));
    // Selecting hides the single-row delete buttons.
    expect(screen.queryByRole("button", { name: "Delete 95200" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 selected" }));
    expect(window.confirm).toHaveBeenCalledExactlyOnceWith("Delete 2 selected drafts? This cannot be undone.");
    await waitFor(() => expect(mocks.success).toHaveBeenCalledExactlyOnceWith("Deleted 2 drafts"));
    expect(mocks.delete).toHaveBeenNthCalledWith(1, "kept", draft.discardRevision);
    expect(mocks.delete).toHaveBeenNthCalledWith(2, "second", second.discardRevision);
    expect(mocks.localDelete).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("list", { name: "Report drafts" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete \d+ selected/ })).not.toBeInTheDocument();
  });

  it("keeps a draft the server refused selected and still deletes the rest", async () => {
    mocks.list.mockResolvedValue([draft, second]);
    mocks.delete.mockImplementation(async (id: string) => {
      if (id === "kept") throw { response: { status: 409, data: { message: "Draft changed." } } };
    });
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Select drafts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select 95200" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select 95201" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete 2 selected" }));
    await waitFor(() => expect(mocks.error).toHaveBeenCalledTimes(1));
    expect(mocks.error.mock.calls[0][0]).toContain("1 draft could not be deleted (95200)");
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith("Deleted 1 draft");
    expect(screen.getByRole("checkbox", { name: "Select 95200" })).toBeChecked();
    expect(screen.queryByRole("checkbox", { name: "Select 95201" })).not.toBeInTheDocument();
    expect(mocks.localDelete).toHaveBeenCalledExactlyOnceWith("user-1", "asset", "second");
  });

  it("pages long lists ten at a time and keeps selections across pages", async () => {
    const many = Array.from({ length: 23 }, (_, i) => ({
      ...base, _id: `d${i}`, clientDraftId: `d${i}`, contractNo: String(96000 + i), discardRevision: "c".repeat(64),
    }));
    mocks.list.mockResolvedValue(many);
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    const rows = async () => within(await screen.findByRole("list", { name: "Report drafts" })).getAllByRole("listitem");
    expect(await rows()).toHaveLength(10);
    expect(screen.getByText(/Page 1 of 3/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous page" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Select drafts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select page" }));
    expect(screen.getByText("10 selected")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(screen.getByText(/Page 2 of 3/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Select 96010" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select 96010" }));
    expect(screen.getByText("11 selected")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(await rows()).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Next page" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    expect(screen.getByRole("checkbox", { name: "Select 96000" })).toBeChecked();
  });

  it("notes a kept draft whose report stopped, and leaves ordinary drafts plain", async () => {
    mocks.list.mockResolvedValue([
      { ...base, _id: "kept", clientDraftId: "kept", title: "Dustin Hawkins",
        submission: { status: "failed", reportId: "r1", reportType: "asset", message: "Duplicate lot number 1.",
          sentAt: "2026-11-04T15:06:00.000Z", failedAt: "2026-11-04T15:09:00.000Z" } },
      { ...base, _id: "plain", clientDraftId: "plain", contractNo: "95201" },
    ]);
    render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
    const list = await screen.findByRole("list", { name: "Report drafts" });
    const notes = within(list).getAllByTestId("draft-submission-failed");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent("processing stopped: Duplicate lot number 1.");
    expect(notes[0]).toHaveTextContent("Use Retry on the report in Previews");
  });

  // Owner, 2026-11-28 ("do 5-9"): the "How your drafts are saved" pop-up opens
  // by itself only the first time; afterwards Drafts opens straight to the
  // list and the header's "How drafts are saved" link shows it on demand.
  describe("draft recovery pop-up", () => {
    const notice = () => screen.queryByRole("dialog", { name: "How your drafts are saved" });
    const openDrafts = async () => {
      const view = render(<InputsHistoryModal isOpen onClose={vi.fn()} onLoadInput={vi.fn()} />);
      await screen.findByText("No saved drafts yet");
      return view;
    };

    beforeEach(() => {
      window.localStorage.clear();
      mocks.list.mockResolvedValue([]);
    });

    it("opens by itself the first time only, then from the header link", async () => {
      const first = await openDrafts();
      expect(notice()).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      expect(notice()).not.toBeInTheDocument();
      first.unmount();

      await openDrafts();
      expect(notice()).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "How drafts are saved" }));
      expect(notice()).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Close draft storage information" }));
      expect(notice()).not.toBeInTheDocument();
    });

    it("is remembered once shown, even when Drafts is closed without dismissing it", async () => {
      const first = await openDrafts();
      expect(notice()).toBeInTheDocument();
      first.unmount();

      await openDrafts();
      expect(notice()).not.toBeInTheDocument();
    });

    it("still opens every time, as before, when browser storage is blocked", async () => {
      const blocked = () => {
        throw new DOMException("Storage is disabled", "SecurityError");
      };
      vi.spyOn(Storage.prototype, "getItem").mockImplementation(blocked);
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(blocked);

      const first = await openDrafts();
      expect(notice()).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      expect(notice()).not.toBeInTheDocument();
      first.unmount();

      await openDrafts();
      expect(notice()).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Got it" }));
      fireEvent.click(screen.getByRole("button", { name: "How drafts are saved" }));
      expect(notice()).toBeInTheDocument();
    });
  });
});
