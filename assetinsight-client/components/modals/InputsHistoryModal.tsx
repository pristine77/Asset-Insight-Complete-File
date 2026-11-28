"use client";

import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  FileText,
  HardDrive,
  History,
  Info,
  ListChecks,
  Trash2,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthContext } from "@/context/AuthContext";
import {
  deleteScopedDraft,
  listScopedDrafts,
  type ScopedDraftSummary,
} from "@/components/forms/drafts/storage";
import { deleteSmartUploadDraft } from "@/components/forms/smartUpload/storage";
import {
  ReportDraftService,
  draftKindForRecord,
  type ReportDraftRecord,
} from "@/services/reportDrafts";
import { navigateToReportForm } from "@/services/reportFormNavigation";
import {
  SavedInputService,
  type AssetFormData,
  type FormType,
  type RealEstateFormData,
  type SavedInput,
} from "@/services/savedInputs";
import { toast } from "@/components/ui/toast";
import styles from "./InputsHistoryModal.module.css";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onLoadInput: (savedInput: SavedInput) => void;
  formType?: FormType;
};

const DRAFT_STORAGE_NOTICE_KEY = "clearvalue:draft-storage-notice:v1";
/** Rows per page across Report drafts, Local drafts and Saved inputs together. */
export const DRAFTS_PAGE_SIZE = 10;

// One key per row across all three sections, for selection and progress.
const reportDraftKey = (draft: ReportDraftRecord) => `report:${draft._id}`;
const localDraftKey = (draft: ScopedDraftSummary) =>
  `local:${draft.kind}:${draft.scopeId || "default"}`;
const savedInputKey = (item: SavedInput) => `input:${item._id}`;

const reportDraftLabel = (draft: ReportDraftRecord) =>
  draft.contractNo ||
  draft.title ||
  (draftKindForRecord(draft) === "asset"
    ? "Untitled asset draft"
    : "Untitled lot listing draft");
const localDraftLabel = (draft: ScopedDraftSummary) =>
  draft.contractNo ||
  (draft.kind === "asset" ? "Untitled asset draft" : "Untitled lot listing draft");

type DeleteTarget = {
  key: string;
  label: string;
  /** Resolves false when the signed-in account changed before the server answered. */
  run: () => Promise<boolean>;
};

export default function InputsHistoryModal({
  isOpen,
  onClose,
  onLoadInput,
  formType,
}: Props) {
  const router = useRouter();
  const { user } = useAuthContext();
  const userId = user?._id || user?.id || null;
  const currentUserIdRef = useRef(userId);
  currentUserIdRef.current = userId;
  const reportDeleteFlightRef = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [localDrafts, setLocalDrafts] = useState<ScopedDraftSummary[]>([]);
  const [reportDrafts, setReportDrafts] = useState<ReportDraftRecord[]>([]);
  const [savedInputs, setSavedInputs] = useState<SavedInput[]>([]);
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [showStorageNotice, setShowStorageNotice] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [page, setPage] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (isOpen && !dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    } else if (!isOpen && dialog.open) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
  }, [isOpen]);

  const fetchSavedInputs = useCallback(async () => {
    try {
      setLoading(true);
      const reportKind = formType === "asset" ? "asset" : undefined;
      const [localResult, reportResult, serverResult] = await Promise.allSettled([
        userId
          ? listScopedDrafts(userId, { includeScoped: true })
          : Promise.resolve([]),
        formType === "realEstate"
          ? Promise.resolve([])
          : ReportDraftService.list(reportKind),
        SavedInputService.getAll(formType),
      ]);

      const local = localResult.status === "fulfilled" ? localResult.value : [];
      const filteredLocal =
        formType === "asset"
          ? local.filter((draft) => draft.kind === "asset")
          : formType === "realEstate"
            ? []
            : local;
      const cloud =
        reportResult.status === "fulfilled" ? reportResult.value : [];
      const cloudKeys = new Set(
        cloud.map((draft) => `${draftKindForRecord(draft)}:${draft.clientDraftId}`)
      );
      setReportDrafts(cloud);
      setLocalDrafts(
        filteredLocal.filter(
          (draft) =>
            !cloudKeys.has(`${draft.kind}:${draft.scopeId || ""}`)
        )
      );
      setSavedInputs(
        serverResult.status === "fulfilled" ? serverResult.value : []
      );

      if (localResult.status === "rejected") {
        toast.error("Local drafts are unavailable in this browser.");
      } else if (
        reportResult.status === "rejected" &&
        serverResult.status === "rejected" &&
        local.length === 0
      ) {
        const error = serverResult.reason as any;
        toast.error(error?.response?.data?.message || "Failed to load drafts");
      }
    } finally {
      setLoading(false);
    }
  }, [formType, userId]);

  useEffect(() => {
    if (isOpen) void fetchSavedInputs();
  }, [fetchSavedInputs, isOpen]);

  /*
     Owner, 2026-11-28 ("do 5-9"): "Draft recovery - How your drafts are
     saved" covered the list every time Drafts was opened, because it was
     only remembered once dismissed with its own buttons. It now opens by
     itself only the first time on this browser (remembered as soon as it is
     shown); afterwards Drafts opens straight to the list, and "How drafts are
     saved" in the header shows it again. Blocked storage cannot remember,
     so the explanation is shown each time, as before.
  */
  useEffect(() => {
    if (!isOpen) return;
    let seen = false;
    try {
      seen = window.localStorage.getItem(DRAFT_STORAGE_NOTICE_KEY) === "seen";
    } catch {
      // Privacy modes may disable storage; the explanation remains available.
    }
    if (seen) return;
    setShowStorageNotice(true);
    try {
      window.localStorage.setItem(DRAFT_STORAGE_NOTICE_KEY, "seen");
    } catch {
      // Not remembered: it opens by itself next time too.
    }
  }, [isOpen]);

  const closeStorageNotice = () => setShowStorageNotice(false);

  // Each remover deletes one entry without asking. The single-row buttons and
  // "Delete selected" share them so both paths keep the same safeguards.
  const removeSavedInput = async (id: string) => {
    await SavedInputService.delete(id);
    setSavedInputs((prev) => prev.filter((item) => item._id !== id));
  };

  /** Throws on failure; false when the account changed before the server answered. */
  const discardReportDraft = async (draft: ReportDraftRecord): Promise<boolean> => {
    const kind = draftKindForRecord(draft);
    await ReportDraftService.delete(draft._id, draft.discardRevision);
    // A late receipt for another account must not clear this browser's copies.
    if (currentUserIdRef.current !== userId) return false;
    if (userId) {
      await Promise.allSettled([
        deleteScopedDraft(userId, kind, draft.clientDraftId),
        deleteSmartUploadDraft(userId, kind, draft.clientDraftId),
      ]);
    }
    setReportDrafts((current) =>
      current.filter((item) => item._id !== draft._id)
    );
    return true;
  };

  const removeLocalDraft = async (draft: ScopedDraftSummary) => {
    await deleteScopedDraft(draft.userId, draft.kind, draft.scopeId);
    setLocalDrafts((current) =>
      current.filter(
        (item) => item.kind !== draft.kind || item.scopeId !== draft.scopeId
      )
    );
  };

  const handleDelete = async (item: SavedInput) => {
    if (!confirm(`Delete "${item.name}"?`)) return;
    try {
      setDeleting(savedInputKey(item));
      await removeSavedInput(item._id);
      toast.success("Deleted successfully");
    } catch (error: any) {
      toast.error(error?.response?.data?.message || "Failed to delete");
    } finally {
      setDeleting(null);
    }
  };

  const handleLoad = (savedInput: SavedInput) => {
    onLoadInput(savedInput);
    onClose();
    if (savedInput.formType === "asset") {
      navigateToReportForm(router, {
        kind: "asset",
        savedInput,
        returnTo: "/dashboard",
      });
      return;
    }
    router.push("/dashboard");
    window.setTimeout(() => {
      window.dispatchEvent(
        new CustomEvent("load-realestate-input", { detail: savedInput })
      );
    }, 300);
  };

  const handleResumeLocal = (draft: ScopedDraftSummary) => {
    onClose();
    navigateToReportForm(router, {
      kind: draft.kind,
      resumeLocalDraftScopeId: draft.scopeId,
      returnTo: "/dashboard",
    });
  };

  const handleResumeReportDraft = (draft: ReportDraftRecord) => {
    onClose();
    navigateToReportForm(router, {
      kind: draftKindForRecord(draft),
      resumeDraft: draft,
      returnTo: "/dashboard",
    });
  };

  const handleDeleteReportDraft = async (draft: ReportDraftRecord) => {
    if (reportDeleteFlightRef.current || !userId || draft.user !== userId) return;
    const label = draft.contractNo || draft.title || "Untitled draft";
    if (!confirm(`Delete "${label}"?`)) return;
    reportDeleteFlightRef.current = true;
    try {
      setDeleting(reportDraftKey(draft));
      if (!(await discardReportDraft(draft))) return;
      toast.success("Draft deleted");
    } catch (error: any) {
      if (currentUserIdRef.current === userId) {
        toast.error(error?.response?.data?.message || error?.message || "Failed to delete draft");
      }
    } finally {
      reportDeleteFlightRef.current = false;
      setDeleting(null);
    }
  };

  const handleDeleteLocal = async (draft: ScopedDraftSummary) => {
    const label = draft.contractNo || (draft.kind === "asset" ? "Asset draft" : "Lot Listing draft");
    if (!confirm(`Delete "${label}"?`)) return;
    try {
      setDeleting(localDraftKey(draft));
      await removeLocalDraft(draft);
      toast.success("Draft deleted");
    } catch {
      toast.error("Failed to delete the local draft");
    } finally {
      setDeleting(null);
    }
  };

  // Only the signed-in owner's server drafts can be discarded from here.
  const selectableKeys = useMemo(
    () => [
      ...reportDrafts
        .filter((draft) => userId && draft.user === userId)
        .map(reportDraftKey),
      ...localDrafts.map(localDraftKey),
      ...savedInputs.map(savedInputKey),
    ],
    [localDrafts, reportDrafts, savedInputs, userId]
  );

  // Drop selections for rows that disappeared (deleted, reloaded, account switch).
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const present = new Set(selectableKeys);
      const next = new Set([...current].filter((key) => present.has(key)));
      return next.size === current.size ? current : next;
    });
  }, [selectableKeys]);

  useEffect(() => {
    if (isOpen) return;
    setSelecting(false);
    setSelected(new Set());
    setPage(0);
    setShowStorageNotice(false);
  }, [isOpen]);

  // Pages run through the sections in display order. Deleting rows can shrink
  // the page count, so the shown page is clamped instead of trusting `page`.
  const orderedKeys = useMemo(
    () => [
      ...reportDrafts.map(reportDraftKey),
      ...localDrafts.map(localDraftKey),
      ...savedInputs.map(savedInputKey),
    ],
    [localDrafts, reportDrafts, savedInputs]
  );
  const pageCount = Math.max(1, Math.ceil(orderedKeys.length / DRAFTS_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * DRAFTS_PAGE_SIZE;
  const pageKeys = useMemo(
    () => new Set(orderedKeys.slice(pageStart, pageStart + DRAFTS_PAGE_SIZE)),
    [orderedKeys, pageStart]
  );
  const visibleReportDrafts = reportDrafts.filter((draft) => pageKeys.has(reportDraftKey(draft)));
  const visibleLocalDrafts = localDrafts.filter((draft) => pageKeys.has(localDraftKey(draft)));
  const visibleSavedInputs = savedInputs.filter((item) => pageKeys.has(savedInputKey(item)));
  const pageSelectableKeys = selectableKeys.filter((key) => pageKeys.has(key));

  const goToPage = (next: number) => {
    setPage(Math.max(0, Math.min(next, pageCount - 1)));
    bodyRef.current?.scrollTo?.({ top: 0 });
  };

  const toggleSelected = (key: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // "Select all" acts on the page in view; picks on other pages are kept.
  const pageAllSelected =
    pageSelectableKeys.length > 0 && pageSelectableKeys.every((key) => selected.has(key));
  const pageSomeSelected = pageSelectableKeys.some((key) => selected.has(key));

  const toggleAll = () => {
    setSelected((current) => {
      const next = new Set(current);
      for (const key of pageSelectableKeys) {
        if (pageAllSelected) next.delete(key);
        else next.add(key);
      }
      return next;
    });
  };

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };

  const handleDeleteSelected = async () => {
    if (reportDeleteFlightRef.current || !userId) return;
    const owner = userId;
    const targets: DeleteTarget[] = [
      ...reportDrafts
        .filter((draft) => draft.user === owner && selected.has(reportDraftKey(draft)))
        .map((draft) => ({
          key: reportDraftKey(draft),
          label: reportDraftLabel(draft),
          run: () => discardReportDraft(draft),
        })),
      ...localDrafts
        .filter((draft) => selected.has(localDraftKey(draft)))
        .map((draft) => ({
          key: localDraftKey(draft),
          label: localDraftLabel(draft),
          run: async () => {
            await removeLocalDraft(draft);
            return true;
          },
        })),
      ...savedInputs
        .filter((item) => selected.has(savedInputKey(item)))
        .map((item) => ({
          key: savedInputKey(item),
          label: item.name,
          run: async () => {
            await removeSavedInput(item._id);
            return true;
          },
        })),
    ];
    if (targets.length === 0) return;
    const noun = targets.length === 1 ? "draft" : "drafts";
    if (!confirm(`Delete ${targets.length} selected ${noun}? This cannot be undone.`)) return;

    reportDeleteFlightRef.current = true;
    setBulkDeleting(true);
    let deleted = 0;
    const failed: string[] = [];
    try {
      // One at a time: each server discard is checked against the exact
      // revision shown here, and a failure leaves only that row in place.
      for (const target of targets) {
        if (currentUserIdRef.current !== owner) return;
        setDeleting(target.key);
        try {
          if (!(await target.run())) return;
          deleted += 1;
        } catch {
          if (currentUserIdRef.current !== owner) return;
          failed.push(target.label);
        }
      }
      if (deleted > 0) {
        toast.success(`Deleted ${deleted} ${deleted === 1 ? "draft" : "drafts"}`);
      }
      if (failed.length > 0) {
        const names = failed.slice(0, 3).join(", ") + (failed.length > 3 ? ", ..." : "");
        toast.error(
          `${failed.length} ${failed.length === 1 ? "draft" : "drafts"} could not be deleted (${names}). They are still selected; reopen Drafts and try again.`
        );
      } else {
        stopSelecting();
      }
    } finally {
      reportDeleteFlightRef.current = false;
      setBulkDeleting(false);
      setDeleting(null);
    }
  };

  const renderSelectBox = (key: string, label: string) => (
    <label className={styles.rowCheck}>
      {deleting === key ? (
        <span className="app-spinner" aria-hidden />
      ) : (
        <input
          type="checkbox"
          checked={selected.has(key)}
          onChange={() => toggleSelected(key)}
          disabled={bulkDeleting}
          aria-label={`Select ${label}`}
        />
      )}
    </label>
  );

  const rowStyle = (key: string) => ({
    display: "grid",
    gridTemplateColumns: selecting ? "auto minmax(0, 1fr)" : "minmax(0, 1fr) auto",
    alignItems: "stretch",
    border: `1px solid ${selecting && selected.has(key) ? "var(--app-accent)" : "var(--app-border)"}`,
    borderRadius: 8,
    background: selecting && selected.has(key) ? "var(--app-accent-soft)" : "var(--app-panel)",
    overflow: "hidden",
  });

  const hasEntries =
    reportDrafts.length + localDrafts.length + savedInputs.length > 0;

  const totalLabel = useMemo(
    () =>
      `${reportDrafts.length + localDrafts.length + savedInputs.length} saved ${
        reportDrafts.length + localDrafts.length + savedInputs.length === 1 ? "entry" : "entries"
      }`,
    [localDrafts.length, reportDrafts.length, savedInputs.length]
  );

  const formatDateTime = (value: string) => {
    try {
      return new Date(value).toLocaleString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return value;
    }
  };

  const renderSummary = (item: SavedInput) => {
    const asset = item.formData as AssetFormData;
    const realEstate = item.formData as RealEstateFormData;
    return (
      <div style={{ display: "grid", gap: 3 }}>
        {asset.clientName ? (
          <span className="app-muted">Client: {asset.clientName}</span>
        ) : null}
        {asset.contractNo ? (
          <span className="app-muted">Contract: {asset.contractNo}</span>
        ) : null}
        {realEstate.property_details?.address ? (
          <span className="app-muted">
            Address: {realEstate.property_details.address}
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <dialog
      ref={dialogRef}
      className={`app-dialog ${styles.dialog}`}
      aria-labelledby="drafts-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{
        padding: 0,
        color: "var(--app-text)",
      }}
    >
      <header
        className="app-dialog__header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 16,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <span
            aria-hidden
            style={{
              width: 44,
              height: 44,
              display: "grid",
              placeItems: "center",
              borderRadius: 8,
              background: "var(--app-accent-soft)",
              color: "var(--app-accent)",
            }}
          >
            <History size={21} />
          </span>
          <div>
            <h2
              id="drafts-dialog-title"
              style={{ margin: 0, fontSize: "1.05rem", fontWeight: 750 }}
            >
              Drafts
            </h2>
            <p className="app-muted" style={{ margin: "3px 0 0", fontSize: 13 }}>
              {totalLabel}
            </p>
          </div>
        </div>
        <div className={styles.headerActions}>
          {/* Reopens the draft recovery explanation on demand (owner,
              2026-11-28, "do 5-9"). The name matches the visible text and
              stays when phones show the icon alone. */}
          <button
            type="button"
            className={styles.helpLink}
            onClick={() => setShowStorageNotice(true)}
            aria-label="How drafts are saved"
            aria-haspopup="dialog"
          >
            <Info size={16} aria-hidden />
            <span>How drafts are saved</span>
          </button>
          <button
            type="button"
            className="app-button app-button--icon"
            onClick={onClose}
            aria-label="Close drafts"
          >
            <X size={18} aria-hidden />
          </button>
        </div>
      </header>

      {!loading && hasEntries ? (
        <div className={styles.toolbar} role="toolbar" aria-label="Select drafts">
          {selecting ? (
            <>
              <label className={styles.selectAll}>
                <input
                  type="checkbox"
                  checked={pageAllSelected}
                  ref={(input) => {
                    if (input) input.indeterminate = pageSomeSelected && !pageAllSelected;
                  }}
                  onChange={toggleAll}
                  disabled={bulkDeleting || pageSelectableKeys.length === 0}
                />
                <span>{pageCount > 1 ? "Select page" : "Select all"}</span>
              </label>
              <span className={styles.selectionCount} aria-live="polite">
                {selected.size} selected
              </span>
              <div className={styles.toolbarActions}>
                <button
                  type="button"
                  className="app-button app-button--secondary"
                  onClick={stopSelecting}
                  disabled={bulkDeleting}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="app-button app-button--danger"
                  onClick={() => void handleDeleteSelected()}
                  disabled={bulkDeleting || selected.size === 0}
                >
                  {bulkDeleting ? (
                    <span className="app-spinner" aria-hidden />
                  ) : (
                    <Trash2 size={16} aria-hidden />
                  )}
                  <span>
                    {bulkDeleting
                      ? "Deleting..."
                      : selected.size > 0
                        ? `Delete ${selected.size} selected`
                        : "Delete selected"}
                  </span>
                </button>
              </div>
            </>
          ) : (
            <button
              type="button"
              className="app-button app-button--secondary"
              onClick={() => setSelecting(true)}
              disabled={deleting !== null}
            >
              <ListChecks size={16} aria-hidden />
              <span>Select drafts</span>
            </button>
          )}
        </div>
      ) : null}

      <div ref={bodyRef} className={`app-dialog__body ${styles.body}`} style={{ padding: 16 }}>
        {loading ? (
          <div
            className="app-muted"
            role="status"
            style={{ minHeight: 180, display: "grid", placeItems: "center" }}
          >
            <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
              <span className="app-spinner" aria-hidden />
              Loading saved drafts...
            </span>
          </div>
        ) : reportDrafts.length === 0 &&
          localDrafts.length === 0 &&
          savedInputs.length === 0 ? (
          <div
            style={{
              minHeight: 260,
              display: "grid",
              placeItems: "center",
              textAlign: "center",
            }}
          >
            <div>
              <span
                aria-hidden
                style={{
                  width: 56,
                  height: 56,
                  display: "grid",
                  placeItems: "center",
                  margin: "0 auto 14px",
                  borderRadius: 8,
                  background: "var(--app-panel-alt)",
                  color: "var(--app-text-muted)",
                }}
              >
                <FileText size={25} />
              </span>
              <h3 style={{ margin: 0, fontSize: "1rem" }}>No saved drafts yet</h3>
              <p className="app-muted" style={{ margin: "7px 0 0" }}>
                Drafts will appear here so you can resume work quickly.
              </p>
            </div>
          </div>
        ) : (
          <div style={{ display: "grid", gap: 18 }}>
            {visibleReportDrafts.length ? (
              <section aria-labelledby="report-drafts-heading">
                <h3
                  id="report-drafts-heading"
                  style={{ margin: "0 0 9px", fontSize: 13, fontWeight: 750 }}
                >
                  Report drafts
                </h3>
                <ul
                  aria-label="Report drafts"
                  style={{
                    margin: 0,
                    padding: 0,
                    listStyle: "none",
                    display: "grid",
                    gap: 10,
                  }}
                >
                  {visibleReportDrafts.map((draft) => {
                    const deleteKey = reportDraftKey(draft);
                    const kind = draftKindForRecord(draft);
                    const label = reportDraftLabel(draft);
                    const canSelect = Boolean(userId) && draft.user === userId;
                    const lotCount =
                      draft.smartUploadSummary?.groups?.length || draft.lots.length;
                    const mediaCount =
                      draft.smartUploadSummary?.groups?.reduce(
                        (total, group) => total + group.imageCount,
                        0
                      ) || draft.media.length;

                    return (
                      <li key={draft._id} style={rowStyle(deleteKey)}>
                        {selecting ? (
                          canSelect ? renderSelectBox(deleteKey, label) : <span className={styles.rowCheck} />
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            selecting
                              ? canSelect && !bulkDeleting && toggleSelected(deleteKey)
                              : handleResumeReportDraft(draft)
                          }
                          style={{
                            minWidth: 0,
                            padding: 14,
                            border: 0,
                            background: "transparent",
                            color: "inherit",
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          <span
                            style={{
                              display: "flex",
                              alignItems: "center",
                              flexWrap: "wrap",
                              gap: 8,
                            }}
                          >
                            <strong>{label}</strong>
                            <span className="app-chip app-chip--info">
                              {kind === "asset" ? "Asset" : "Lot Listing"}
                            </span>
                            <span className="app-chip">
                              {draft.storageMode === "smart_upload"
                                ? "Smart Upload"
                                : "Manual media"}
                            </span>
                          </span>
                          <span
                            style={{
                              display: "grid",
                              gap: 5,
                              marginTop: 9,
                              fontSize: 13,
                            }}
                          >
                            <span className="app-muted">
                              {lotCount} {lotCount === 1 ? "lot" : "lots"}
                              {mediaCount > 0
                                ? ` - ${mediaCount} media ${mediaCount === 1 ? "file" : "files"}`
                                : ""}
                            </span>
                            <span className="app-muted">
                              Saved {formatDateTime(draft.updatedAt)}
                            </span>
                            {draft.storageMode === "local_media" && mediaCount > 0 ? (
                              <span className="app-muted">
                                Original media restores on the browser where it was saved.
                              </span>
                            ) : null}
                            {draft.submission?.status === "failed" ? (
                              // A draft is kept until its report's preview is ready
                              // (2026-11-05); it shows here again only when that
                              // report stopped without a preview.
                              <span
                                data-testid="draft-submission-failed"
                                style={{
                                  display: "block",
                                  padding: "6px 9px",
                                  borderRadius: 6,
                                  background: "var(--app-danger-soft)",
                                  color: "var(--app-danger)",
                                  fontSize: 12,
                                  lineHeight: 1.4,
                                }}
                              >
                                Sent{draft.submission.sentAt ? ` ${formatDateTime(draft.submission.sentAt)}` : ""}; processing stopped: {draft.submission.message} Use Retry on the report in Previews, or open this draft to check it.
                              </span>
                            ) : null}
                          </span>
                        </button>
                        {selecting ? null : (
                          <button
                            type="button"
                            className="app-button app-button--icon app-button--danger"
                            onClick={() => void handleDeleteReportDraft(draft)}
                            disabled={deleting === deleteKey}
                            aria-label={`Delete ${label}`}
                            style={{
                              alignSelf: "center",
                              marginRight: 12,
                              borderColor: "transparent",
                            }}
                          >
                            {deleting === deleteKey ? (
                              <span className="app-spinner" aria-hidden />
                            ) : (
                              <Trash2 size={17} aria-hidden />
                            )}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            {visibleLocalDrafts.length ? (
              <section aria-labelledby="local-drafts-heading">
                <h3
                  id="local-drafts-heading"
                  style={{ margin: "0 0 9px", fontSize: 13, fontWeight: 750 }}
                >
                  Local drafts
                </h3>
                <ul
                  aria-label="Local drafts"
                  style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 10 }}
                >
                  {visibleLocalDrafts.map((draft) => {
                    const deleteKey = localDraftKey(draft);
                    const label = localDraftLabel(draft);
                    return (
                      <li
                        key={`${draft.kind}:${draft.scopeId || "default"}`}
                        style={rowStyle(deleteKey)}
                      >
                        {selecting ? renderSelectBox(deleteKey, label) : null}
                        <button
                          type="button"
                          onClick={() =>
                            selecting
                              ? !bulkDeleting && toggleSelected(deleteKey)
                              : handleResumeLocal(draft)
                          }
                          style={{
                            minWidth: 0,
                            padding: 14,
                            border: 0,
                            background: "transparent",
                            color: "inherit",
                            textAlign: "left",
                            cursor: "pointer",
                          }}
                        >
                          <span style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                            <strong>{label}</strong>
                            <span className="app-chip app-chip--info">
                              {draft.kind === "asset" ? "Asset" : "Lot Listing"}
                            </span>
                          </span>
                          <span style={{ display: "grid", gap: 5, marginTop: 9, fontSize: 13 }}>
                            <span className="app-muted">
                              {draft.lotCount} {draft.lotCount === 1 ? "lot" : "lots"}
                              {draft.mediaCount > 0 ? ` - ${draft.mediaCount} media files` : ""}
                            </span>
                            <span className="app-muted">
                              Saved {formatDateTime(draft.savedAt)}
                            </span>
                          </span>
                        </button>
                        {selecting ? null : (
                          <button
                            type="button"
                            className="app-button app-button--icon app-button--danger"
                            onClick={() => void handleDeleteLocal(draft)}
                            disabled={deleting === deleteKey}
                            aria-label={`Delete ${label}`}
                            style={{ alignSelf: "center", marginRight: 12, borderColor: "transparent" }}
                          >
                            {deleting === deleteKey ? (
                              <span className="app-spinner" aria-hidden />
                            ) : (
                              <Trash2 size={17} aria-hidden />
                            )}
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}

            {visibleSavedInputs.length ? (
              <section aria-labelledby="saved-inputs-heading">
                <h3
                  id="saved-inputs-heading"
                  style={{ margin: "0 0 9px", fontSize: 13, fontWeight: 750 }}
                >
                  Saved inputs
                </h3>
                <ul
                  aria-label="Saved inputs"
                  style={{ margin: 0, padding: 0, listStyle: "none", display: "grid", gap: 10 }}
                >
            {visibleSavedInputs.map((item) => (
              <li key={item._id} style={rowStyle(savedInputKey(item))}>
                {selecting ? renderSelectBox(savedInputKey(item), item.name) : null}
                <button
                  type="button"
                  onClick={() =>
                    selecting
                      ? !bulkDeleting && toggleSelected(savedInputKey(item))
                      : handleLoad(item)
                  }
                  style={{
                    minWidth: 0,
                    padding: 14,
                    border: 0,
                    background: "transparent",
                    color: "inherit",
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  <span
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    <strong>{item.name}</strong>
                    <span
                      className={`app-chip ${
                        item.formType === "realEstate"
                          ? "app-chip--success"
                          : "app-chip--info"
                      }`}
                    >
                      {item.formType === "realEstate" ? "Real Estate" : "Asset"}
                    </span>
                  </span>
                  <span
                    style={{
                      display: "grid",
                      gap: 7,
                      marginTop: 9,
                      fontSize: 13,
                    }}
                  >
                    {renderSummary(item)}
                    <span className="app-muted">
                      Saved {formatDateTime(item.createdAt)}
                    </span>
                  </span>
                </button>
                {selecting ? null : (
                  <button
                    type="button"
                    className="app-button app-button--icon app-button--danger"
                    onClick={() => void handleDelete(item)}
                    disabled={deleting === savedInputKey(item)}
                    aria-label={`Delete ${item.name}`}
                    style={{
                      alignSelf: "center",
                      marginRight: 12,
                      borderColor: "transparent",
                    }}
                  >
                    {deleting === savedInputKey(item) ? (
                      <span className="app-spinner" aria-hidden />
                    ) : (
                      <Trash2 size={17} aria-hidden />
                    )}
                  </button>
                )}
              </li>
            ))}
                </ul>
              </section>
            ) : null}
          </div>
        )}
      </div>

      {showStorageNotice ? (
        <div
          className={styles.noticeBackdrop}
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeStorageNotice();
          }}
        >
          <section
            className={styles.noticePanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="draft-storage-notice-title"
          >
            <header className={styles.noticeHeader}>
              <div>
                <span className={styles.noticeEyebrow}>Draft recovery</span>
                <h3 id="draft-storage-notice-title">How your drafts are saved</h3>
                <p>
                  Your work is protected in two places so large photo drafts stay fast
                  and reliable.
                </p>
              </div>
              <button
                type="button"
                className="app-button app-button--icon"
                onClick={closeStorageNotice}
                aria-label="Close draft storage information"
              >
                <X size={18} aria-hidden />
              </button>
            </header>

            <div className={styles.noticeItems}>
              <article className={styles.noticeItem}>
                <span className={styles.noticeIcon} aria-hidden>
                  <Cloud size={20} />
                </span>
                <div>
                  <h4>Report details sync to your account</h4>
                  <p>
                    Contract details, lots, selections, specifications, and other text
                    are saved to the server and appear in Drafts after you sign in.
                  </p>
                </div>
              </article>

              <article className={styles.noticeItem}>
                <span className={styles.noticeIcon} aria-hidden>
                  <HardDrive size={20} />
                </span>
                <div>
                  <h4>Manual photos stay on this device</h4>
                  <p>
                    Original manual-upload photos are stored securely in this browser.
                    Open the draft on this same device to restore every photo. On another
                    device, the report details return but those local originals do not.
                  </p>
                </div>
              </article>

              <article className={styles.noticeItem}>
                <span className={styles.noticeIcon} aria-hidden>
                  <FileText size={20} />
                </span>
                <div>
                  <h4>Smart Upload can resume from the server</h4>
                  <p>
                    Smart Upload images and grouping progress are server-backed, so that
                    workflow can continue from another signed-in device.
                  </p>
                </div>
              </article>
            </div>

            <div className={styles.noticeCallout}>
              Do not clear browser site data or remove the original files until a manual
              draft has been submitted successfully.
            </div>

            <footer className={styles.noticeFooter}>
              <button
                type="button"
                className="app-button app-button--primary"
                onClick={closeStorageNotice}
                autoFocus
              >
                Got it
              </button>
            </footer>
          </section>
        </div>
      ) : null}

      <footer className="app-dialog__footer">
        {!loading && pageCount > 1 ? (
          <nav className={styles.pager} aria-label="Draft pages">
            <button
              type="button"
              className="app-button app-button--secondary app-button--icon"
              onClick={() => goToPage(currentPage - 1)}
              disabled={currentPage === 0}
              aria-label="Previous page"
            >
              <ChevronLeft size={18} aria-hidden />
            </button>
            <span className={styles.pageStatus} aria-live="polite">
              Page {currentPage + 1} of {pageCount}
              <small>
                {" "}
                {pageStart + 1}-{Math.min(pageStart + DRAFTS_PAGE_SIZE, orderedKeys.length)} of{" "}
                {orderedKeys.length}
              </small>
            </span>
            <button
              type="button"
              className="app-button app-button--secondary app-button--icon"
              onClick={() => goToPage(currentPage + 1)}
              disabled={currentPage >= pageCount - 1}
              aria-label="Next page"
            >
              <ChevronRight size={18} aria-hidden />
            </button>
          </nav>
        ) : null}
        <button
          type="button"
          className="app-button app-button--secondary"
          onClick={onClose}
        >
          Close
        </button>
      </footer>
    </dialog>
  );
}
