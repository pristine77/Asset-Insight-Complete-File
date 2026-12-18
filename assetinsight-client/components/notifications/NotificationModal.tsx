"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Bell, CheckCheck, ChevronRight, ListChecks, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import useSWR, { mutate } from "swr";
import { toast } from "@/components/ui/toast";
import { serverReason } from "@/lib/serverReason";
import {
  notificationCacheKey,
  NotificationsService,
  type WorkspaceNotification,
} from "@/services/notifications";
import styles from "./NotificationModal.module.css";
import { previewReminderDetails } from "@/lib/previewReminderNotification";
import { crmNotificationHref } from "@/lib/crmNotification";
import PreviewReminderContent from "./PreviewReminderContent";
import { useAuthContext } from "@/context/AuthContext";
import { captureAuthSession, isAuthSessionCurrent, type AuthSessionSnapshot } from "@/lib/auth-storage";

function notificationHref(item: WorkspaceNotification) {
  const crmHref = crmNotificationHref(item);
  if (crmHref) return crmHref;
  const data = item.data || {};
  for (const key of ["href", "url", "path", "route"] as const) {
    const value = data[key];
    if (typeof value === "string" && value.startsWith("/") && !value.startsWith("//")) {
      return value;
    }
  }
  return "/reports";
}

function relativeDate(value: string) {
  const date = new Date(value);
  const seconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return date.toLocaleDateString();
}

export default function NotificationModal({ onClose }: { onClose: () => void }) {
  const { user } = useAuthContext();
  const ownerId = user?._id || user?.id;
  const session = captureAuthSession();
  return <NotificationInbox key={JSON.stringify([ownerId, session.revision])} ownerId={ownerId} session={session} onClose={onClose} />;
}

function NotificationInbox({ onClose, ownerId, session }: {
  onClose: () => void;
  ownerId?: string;
  session: AuthSessionSnapshot;
}) {
  const router = useRouter();
  const mounted = useRef(false);
  const deletingRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<WorkspaceNotification | null>(null);
  const returnFocusRef = useRef<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const cacheKey = ownerId ? notificationCacheKey(1, 10, ownerId) : null;
  const { data, isLoading, error } = useSWR(cacheKey, () => NotificationsService.list(1, 10), {
    revalidateOnFocus: true,
  });
  const [deletedIds, setDeletedIds] = useState<Set<string>>(() => new Set());

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const previous = document.body.style.overflow;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key === "Tab" && panelRef.current) {
        const controls = Array.from(panelRef.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), a[href], [tabindex='0']"));
        const first = controls[0], last = controls[controls.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === panelRef.current)) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    panelRef.current?.focus();
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener("keydown", onKeyDown);
      previousFocus?.focus();
    };
  }, [onClose]);

  const items = useMemo(() => (data?.items || []).filter((item) => !deletedIds.has(item.id)), [data?.items, deletedIds]);
  const deletedUnread = (data?.items || []).filter((item) => !item.read && deletedIds.has(item.id)).length;
  const unreadCount = Math.max(0, (data?.unreadCount || 0) - deletedUnread);
  const isCurrent = () => Boolean(ownerId && mounted.current && isAuthSessionCurrent(session));

  useEffect(() => {
    if (selected) detailRef.current?.focus();
    else if (returnFocusRef.current) {
      Array.from(panelRef.current?.querySelectorAll<HTMLElement>("[data-notification-id]") || [])
        .find((element) => element.dataset.notificationId === returnFocusRef.current)?.focus();
    }
  }, [selected]);

  const refreshNotificationCaches = async () => {
    if (ownerId && isAuthSessionCurrent(session)) {
      await mutate((key) => typeof key === "string" && key.startsWith("/notifications?") && key.endsWith(`&cacheOwner=${encodeURIComponent(ownerId)}`));
    }
  };

  const markRead = async (item: WorkspaceNotification) => {
    if (!item.read && isCurrent()) {
      try {
        await NotificationsService.markRead(item.id);
        await refreshNotificationCaches();
      } catch { /* Keep the full message readable during an offline read receipt. */ }
    }
  };

  const markAllRead = async () => {
    if (!isCurrent() || deletingRef.current) return;
    try {
      await NotificationsService.markAllRead();
      await refreshNotificationCaches();
    } catch (error) {
      if (isCurrent()) toast.error(serverReason(error) || "Notifications could not be marked as read.");
    }
  };

  // Delete several at once (owner, 2026-11-26: "multi notification
  // deletion"), as the Drafts window does: Select shows a box on each
  // notification, then Select all, the count, Cancel and Delete N selected,
  // after one confirmation. Each one goes through the same ownership-checked
  // DELETE /notifications/:id as the row's own trash button; one the server
  // refuses stays listed and selected.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [deleting, setDeleting] = useState(false);
  // Only notifications still in the list count; a refresh can drop some.
  const pickedItems = items.filter((item) => picked.has(item.id));
  const allPicked = items.length > 0 && pickedItems.length === items.length;

  const togglePicked = (id: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllPicked = () => {
    setPicked(allPicked ? new Set() : new Set(items.map((item) => item.id)));
  };

  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };

  const deleteItems = async (targets: WorkspaceNotification[], bulk: boolean) => {
    if (!isCurrent() || deletingRef.current || targets.length === 0) return;
    const noun = targets.length === 1 ? "notification" : "notifications";
    deletingRef.current = true;
    try {
      if (bulk && !window.confirm(`Delete ${targets.length} selected ${noun}?`)) return;
      if (!isCurrent()) return;
      setDeleting(true);
      const results = await Promise.allSettled(targets.map((item) => NotificationsService.remove(item.id, session)));
      const confirmed = targets.filter((_, index) => results[index].status === "fulfilled");
      const failed = targets.filter((_, index) => results[index].status === "rejected");
      void refreshNotificationCaches().catch(() => undefined);
      if (!isCurrent()) return;
      if (confirmed.length > 0) {
        setDeletedIds((current) => new Set([...current, ...confirmed.map((item) => item.id)]));
        if (bulk) toast.success(`Deleted ${confirmed.length} ${confirmed.length === 1 ? "notification" : "notifications"}`);
      }
      if (failed.length > 0) {
        if (bulk) {
          setPicked(new Set(failed.map((item) => item.id)));
          toast.error(`${failed.length} ${failed.length === 1 ? "notification" : "notifications"} could not be deleted. Try again.`);
        } else {
          toast.error("Notification could not be deleted. Try again.");
        }
      } else if (bulk) {
        stopSelecting();
      }
    } finally {
      deletingRef.current = false;
      if (isCurrent()) setDeleting(false);
    }
  };

  return (
    <div className={styles.backdrop} role="presentation" onMouseDown={onClose}>
      <div
        ref={panelRef}
        className={styles.panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="notification-modal-title"
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className={styles.header}>
          <div className={styles.heading}>
            <span className={styles.iconFrame} aria-hidden><Bell size={19} /></span>
            <div>
              <h2 id="notification-modal-title">Notifications</h2>
              <p>{unreadCount} unread</p>
            </div>
          </div>
          <div className={styles.headerActions}>
            {unreadCount > 0 ? (
              <button type="button" className={styles.textButton} disabled={deleting} onClick={() => void markAllRead()}>
                <CheckCheck size={16} /> Mark all read
              </button>
            ) : null}
            {!selected && !selecting && items.length > 0 ? (
              <button type="button" className={styles.textButton} disabled={deleting} onClick={() => setSelecting(true)}>
                <ListChecks size={16} /> Select
              </button>
            ) : null}
            <button type="button" className={styles.iconButton} onClick={onClose} aria-label="Close notifications">
              <X size={18} />
            </button>
          </div>
        </header>

        <div className={styles.list}>
          {selected ? <div ref={detailRef} tabIndex={-1} className={styles.messagePane}>
            <button type="button" className={styles.backButton} onClick={() => setSelected(null)}><ArrowLeft size={16} /> Back to notifications</button>
            <PreviewReminderContent item={selected} onOpenPreview={onClose} />
          </div> : isLoading ? (
            Array.from({ length: 4 }).map((_, index) => <div className={styles.skeleton} key={index} />)
          ) : error && !data ? (
            <div className={styles.state}>Notifications could not be loaded. Try again shortly.</div>
          ) : items.length === 0 ? (
            <div className={styles.state}><Bell size={28} /><strong>You are all caught up</strong><span>New report and CRM updates will appear here.</span></div>
          ) : (
            <>
            {selecting ? (
              <div className={styles.toolbar} role="group" aria-label="Select notifications">
                <label className={styles.selectAll}>
                  <input
                    type="checkbox"
                    checked={allPicked}
                    ref={(input) => {
                      if (input) input.indeterminate = pickedItems.length > 0 && !allPicked;
                    }}
                    onChange={toggleAllPicked}
                    disabled={deleting}
                  />
                  <span>Select all</span>
                </label>
                <span className={styles.selectionCount} aria-live="polite">{pickedItems.length} selected</span>
                <div className={styles.toolbarActions}>
                  <button type="button" className={styles.cancelButton} onClick={stopSelecting} disabled={deleting}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className={styles.bulkDeleteButton}
                    onClick={() => void deleteItems(pickedItems, true)}
                    disabled={deleting || pickedItems.length === 0}
                  >
                    <Trash2 size={15} aria-hidden />
                    {deleting ? "Deleting..." : pickedItems.length > 0 ? `Delete ${pickedItems.length} selected` : "Delete selected"}
                  </button>
                </div>
              </div>
            ) : null}
            {items.map((item) => (
              <article className={styles.item} data-unread={!item.read} data-picked={selecting && picked.has(item.id)} key={item.id}>
                {selecting ? (
                  // While selecting, the whole row ticks its box instead of opening.
                  <label className={`${styles.itemLink} ${styles.itemSelect}`}>
                    <input
                      type="checkbox"
                      className={styles.itemCheck}
                      checked={picked.has(item.id)}
                      onChange={() => togglePicked(item.id)}
                      disabled={deleting}
                      aria-label={`Select ${item.title}`}
                    />
                    <span className={styles.unreadDot} aria-hidden />
                    <span className={styles.itemCopy}>
                      <strong>{item.title}</strong>
                      <span>{item.body}</span>
                      <small>{relativeDate(item.createdAt)}</small>
                    </span>
                  </label>
                ) : (
                <Link
                  className={styles.itemLink}
                  data-notification-id={item.id}
                  href={notificationHref(item)}
                  onClick={(event) => {
                    void markRead(item);
                    if (previewReminderDetails(item)) {
                      event.preventDefault();
                      returnFocusRef.current = item.id;
                      setSelected(item);
                    } else onClose();
                  }}
                >
                  <span className={styles.unreadDot} aria-hidden />
                  <span className={styles.itemCopy}>
                    <strong>{item.title}</strong>
                    <span>{item.body}</span>
                    <small>{relativeDate(item.createdAt)}</small>
                  </span>
                  <ChevronRight size={17} aria-hidden />
                </Link>
                )}
                {selecting ? null : (
                  <button type="button" className={styles.deleteButton} disabled={deleting} onClick={() => void deleteItems([item], false)} aria-label={`Delete ${item.title}`}>
                    <Trash2 size={15} />
                  </button>
                )}
              </article>
            ))}
            </>
          )}
        </div>

        <footer className={styles.footer}>
          <button
            type="button"
            onClick={() => {
              router.push("/notifications");
              onClose();
            }}
          >
            Open notification center <ChevronRight size={16} />
          </button>
        </footer>
      </div>
    </div>
  );
}
