"use client";

import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowRight,
  Building2,
  CalendarDays,
  Camera,
  FileCheck2,
  FileText,
  Inbox,
  ListTree,
  LockKeyhole,
  MapPin,
  PackageOpen,
  RefreshCw,
  RotateCcw,
  Send,
  TriangleAlert,
  UserRound,
  X,
} from "lucide-react";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";
import Loading from "@/components/common/Loading";
import { ListNumberCell, ListNumberHeader } from "@/components/ui/ListNumber";
import { useAuthContext } from "@/context/AuthContext";
import AuctioneerService, {
  type AuctioneerContractReopen,
  type AuctioneerIncomingItem,
  type AuctioneerReportType,
  type AuctioneerWorkItemSetup,
} from "@/services/auctioneer";
import { navigateToReportForm, type ReportFormHandoffKind } from "@/services/reportFormNavigation";
import {
  defaultIncomingReportType,
  incomingClaimReportType,
  incomingReportTypeOptions,
  isSalvageAppraisal,
  salvageAppraisalScope,
} from "@/services/auctioneerReportTypeOptions";
import { salvageStatusPath } from "@/services/salvage";
import AuctioneerReopenAction from "@/components/reports/AuctioneerReopenAction";
import ArrivalPhotoRequests, { CompletedArrivalPhotos } from "./ArrivalPhotoRequests";
import SharedProposalActions, { assetPreviewPath, sendsThroughOriginator } from "./SharedProposalActions";
import { assertAuthSessionCurrent, captureAuthSession, isAuthSessionCurrent } from "@/lib/auth-storage";
import { arrivalPhotoListKey } from "@/services/arrivalPhotoCache";
import { formatCalendarDate } from "@/lib/calendarDate";
import styles from "./Incoming.module.css";

type IncomingData = {
  items: AuctioneerIncomingItem[];
  warning: string | null;
  integrationAvailable: boolean;
};

function messageFor(error: unknown, fallback: string) {
  const candidate = error as {
    response?: { status?: number; data?: { message?: string; error?: string } };
    message?: string;
  };
  if (candidate.response?.status === 409) {
    // The server's own reason when it gave one (2026-12-19): "Salvage is done
    // by one person…", "You already opened this Appraisal as Salvage…" are not
    // a claim race. The race wording stays for a bare 409.
    return (
      candidate.response.data?.message ||
      candidate.response.data?.error ||
      "Another user claimed this contract first. The queue has been refreshed."
    );
  }
  return (
    candidate.response?.data?.message ||
    candidate.response?.data?.error ||
    candidate.message ||
    fallback
  );
}

/**
 * The server's own reason, as it wrote it, for a shared Proposal's steps
 * (owner 2026-12-11). Not messageFor: a refusal there is not a claim race.
 */
function serverMessageFor(error: unknown, fallback: string) {
  const candidate = error as {
    response?: { data?: { message?: unknown } };
    isAxiosError?: boolean;
  } | null;
  const message = candidate?.response?.data?.message;
  if (typeof message === "string" && message.trim()) return message.trim();
  if (error instanceof Error && !candidate?.response && !candidate?.isAxiosError && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

/** Report states whose preview can open straight away (others are still being prepared). */
const OPENABLE_REPORT_STATES = new Set(["preview", "declined", "pending_approval", "approved"]);

// A sale's day as the day it names, not shifted by the viewer's time zone
// (owner, 2026-10-29: the 30 Oct Winnipeg sale showed as 29 Oct; lib/calendarDate.ts).
function displayDate(value?: string) {
  return formatCalendarDate(value);
}

/*
   An empty field in the queue: a quiet dash on screen, "Not supplied" to a
   screen reader. Five columns of the words "Not supplied" buried the values
   that were there (owner, 2026-10-31: "Clean up this UI"). The selected
   contract's panel still spells it out.
*/
function Missing() {
  return (
    <span className={styles.missing} title="Not supplied">
      <span aria-hidden="true">—</span>
      <span className="sr-only">Not supplied</span>
    </span>
  );
}

function ownerLabel(item: AuctioneerIncomingItem) {
  // Someone else's work names only them (owner 2026-12-08).
  if (item.heldBy?.name) return item.heldBy.name;
  if (!item.claimedBy) return "another user";
  if (typeof item.claimedBy === "string") return "another user";
  return (
    item.claimedBy.name ||
    item.claimedBy.username ||
    item.claimedBy.email ||
    "another user"
  );
}

/**
 * The form a claimed work item opens. An Appraisal opens the Asset form
 * (owner 2026-12-04, "Just Appraisal, remove salvage"), or the Salvage form
 * when it was claimed as Salvage (2026-12-03, and by one person since
 * 2026-12-19).
 */
function formKindFor(reportType: AuctioneerReportType): ReportFormHandoffKind {
  if (reportType === "salvage") return "salvage";
  return reportType === "lotListing" ? "lot-listing" : "asset";
}

/** An Appraisal's report on its way back to Auctioneer, in words. */
function salvageReturnText(item: AuctioneerIncomingItem): string | null {
  switch (item.salvageReturn?.state) {
    case "awaiting_approval":
      // A Salvage report is one person's (owner 2026-12-19): nothing to merge.
      return item.selectedReportType === "salvage"
        ? "You can send the report to Auctioneer 2.0 once it is approved and released."
        : "You can send the report to Auctioneer 2.0 once it is approved and released. If several people work this Appraisal, merge their reports first.";
    // Owner 2026-12-05: sent by the user, like Lot Listing and Asset reports.
    case "ready":
      return "The report is approved and released. Send it to Auctioneer 2.0 when you are ready; it finishes the Appraisal for everyone it was pushed to.";
    case "pending":
    case "sending":
      return "Sending the approved report to Auctioneer 2.0…";
    case "sent":
      return item.salvageReturn.withAnotherReport
        ? "Done: this Appraisal went back to Auctioneer 2.0 with another report (the merged one, or the first one returned)."
        : "The approved report is filed on the contract in Auctioneer 2.0.";
    case "failed":
      return item.salvageReturn.error || "The approved report could not be sent to Auctioneer 2.0.";
    default:
      return null;
  }
}

/** "Also with: …" for an Appraisal pushed to several people (owner 2026-12-04). */
function alsoWithText(item: AuctioneerIncomingItem): string | null {
  const names = (item.alsoWith ?? []).map((person) => person.name || "another user");
  return names.length ? `Also with: ${names.join(", ")}` : null;
}

function statusLabel(item: AuctioneerIncomingItem, mine: boolean) {
  if (item.status === "sent") return { label: "Sent", tone: "sent" };
  if (item.lotRemoved) return { label: "Removed in Auctioneer", tone: "claimed" };
  if (item.lotPushedAgain) return { label: "Ready to send", tone: "available" };
  if (item.status === "report_created") {
    return { label: mine ? "Your report" : "Report created", tone: "created" };
  }
  if (item.status === "claimed") {
    return {
      label: mine ? "Claimed by you" : "Claimed",
      tone: mine ? "mine" : "claimed",
    };
  }
  return { label: "Available", tone: "available" };
}

async function incomingFetcher(): Promise<IncomingData> {
  const [incomingResult, statusResult] = await Promise.allSettled([
    AuctioneerService.getIncoming(),
    AuctioneerService.getStatus(),
  ]);
  const items =
    incomingResult.status === "fulfilled" ? incomingResult.value : [];

  if (statusResult.status === "fulfilled") {
    const status = statusResult.value;
    if (!status.enabled || !status.configured) {
      return {
        items: [],
        integrationAvailable: false,
        warning: !status.enabled
          ? "Incoming is currently disabled by your administrator."
          : "Incoming needs an Auctioneer connection before contracts can be loaded.",
      };
    }
    if (status.reachable === false && incomingResult.status === "rejected") {
      throw new Error(status.message || "Auctioneer is temporarily unavailable.");
    }
  }

  if (incomingResult.status === "rejected") throw incomingResult.reason;
  return { items, integrationAvailable: true, warning: null };
}

function visibleRefreshInterval() {
  if (typeof document === "undefined") return 60_000;
  return document.visibilityState === "visible" && navigator.onLine
    ? 60_000
    : 0;
}

function IncomingContent() {
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const { user, sessionPresent } = useAuthContext();
  const userId = user?._id || user?.id;
  const requestOwner = userId || (sessionPresent ? "pending-session" : null);
  const router = useRouter();
  const { mutate: mutateGlobal } = useSWRConfig();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [reportType, setReportType] =
    useState<AuctioneerReportType>("asset");
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  // A shared Proposal's merged report still being prepared, for the row that made it.
  const [preparingMerge, setPreparingMerge] = useState<{ cycleKey: string; reportId: string } | null>(null);
  const reopenBusy = useRef<symbol | null>(null);
  const selectedAction = useRef<symbol | null>(null);
  const actionScope = useRef<{ userId: string; selectedKey: string | null; sessionRevision: number } | null>(null);
  const sessionRevision = captureAuthSession().revision;

  useLayoutEffect(() => {
    actionScope.current = userId ? { userId, selectedKey, sessionRevision } : null;
    return () => { actionScope.current = null; };
  }, [userId, selectedKey, sessionRevision]);

  const beginSelectedAction = useCallback((item: AuctioneerIncomingItem, label: string) => {
    const scope = actionScope.current;
    if (!scope || scope.selectedKey !== item.cycleKey || selectedAction.current || reopenBusy.current) return null;
    const operation = Symbol(label);
    selectedAction.current = operation;
    setBusyAction(label);
    setActionError(null);
    const session = { revision: scope.sessionRevision };
    return {
      scope,
      isCurrent: () => actionScope.current === scope && isAuthSessionCurrent(session),
      finish: () => {
        if (selectedAction.current !== operation) return;
        selectedAction.current = null;
        if (actionScope.current && !reopenBusy.current) setBusyAction(null);
      },
    };
  }, []);
  const onReopenBusyChange = useCallback((busy: boolean, operation: symbol) => {
    if (busy) {
      reopenBusy.current = operation;
      setBusyAction("reopen");
    } else if (reopenBusy.current === operation) {
      reopenBusy.current = null;
      setBusyAction(null);
    }
  }, []);

  const {
    data,
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<IncomingData>(
    requestOwner ? ["auctioneer/incoming", requestOwner, sessionRevision] : null,
    incomingFetcher,
    {
      keepPreviousData: false,
      refreshInterval: visibleRefreshInterval,
      refreshWhenHidden: false,
      refreshWhenOffline: false,
      revalidateOnFocus: true,
    }
  );
  const items = data?.items ?? [];
  // Arrival Photo Requests is the third tab (owner, 2026-11-03), opened
  // straight from a link such as /incoming?tab=arrival after photos are sent.
  const [queueTab, setQueueTab] = useState<"outstanding" | "completed" | "arrival">("outstanding");
  // On a narrow screen the tab strip scrolls sideways; keep the open tab in
  // view (a tab opened by link or by Send can otherwise sit off the right edge).
  const queueTabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setQueueTab(requestedTab === "arrival" || requestedTab === "completed" ? requestedTab : "outstanding");
    setSelectedKey(null);
  }, [requestedTab]);
  const selectTab = (tab: "outstanding" | "completed" | "arrival") => {
    setQueueTab(tab);
    setSelectedKey(null);
    router.replace(`/incoming?tab=${tab}`, { scroll: false });
  };
  /*
    Arrival photo requests (owner, 2026-11-03; ArrivalPhotoRequests.tsx): read
    from Auctioneer on the same schedule as the queue above.
  */
  const {
    data: arrivalRequestsData,
    error: arrivalRequestsError,
    isValidating: arrivalRequestsLoading,
    mutate: refreshArrivalRequests,
  } = useSWR(
    requestOwner ? arrivalPhotoListKey(requestOwner, sessionRevision, "waiting") : null,
    async () => {
      const session = { revision: sessionRevision };
      assertAuthSessionCurrent(session);
      const requests = await AuctioneerService.getArrivalPhotoRequests();
      assertAuthSessionCurrent(session);
      return requests;
    },
    { keepPreviousData: false, refreshInterval: visibleRefreshInterval, refreshWhenHidden: false, refreshWhenOffline: false, revalidateOnFocus: true }
  );
  const arrivalRequests = arrivalRequestsData ?? [];
  /*
    Waiting / Completed inside the Arrival Photo Requests tab (owner,
    2026-11-04, chosen over adding them to the contracts' Completed tab).
    ?view=completed opens it on Completed, which is where Lot Listing lands
    after sending. The finished list is read only while this tab is open.
  */
  const requestedArrivalView = searchParams.get("view");
  const [arrivalView, setArrivalView] = useState<"waiting" | "completed">("waiting");
  useEffect(() => {
    setArrivalView(requestedArrivalView === "completed" ? "completed" : "waiting");
  }, [requestedArrivalView]);
  const selectArrivalView = (view: "waiting" | "completed") => {
    setArrivalView(view);
    router.replace(`/incoming?tab=arrival${view === "completed" ? "&view=completed" : ""}`, { scroll: false });
  };
  const {
    data: completedArrivalData,
    error: completedArrivalError,
    isValidating: completedArrivalLoading,
    mutate: refreshCompletedArrival,
  } = useSWR(
    requestOwner && queueTab === "arrival" ? arrivalPhotoListKey(requestOwner, sessionRevision, "completed") : null,
    async () => {
      const session = { revision: sessionRevision };
      assertAuthSessionCurrent(session);
      const requests = await AuctioneerService.getCompletedArrivalPhotoRequests();
      assertAuthSessionCurrent(session);
      return requests;
    },
    { keepPreviousData: false, refreshInterval: visibleRefreshInterval, refreshWhenHidden: false, refreshWhenOffline: false, revalidateOnFocus: true }
  );
  const completedArrival = completedArrivalData ?? [];
  const currentListRefreshing = queueTab === "arrival"
    ? arrivalView === "completed" ? completedArrivalLoading : arrivalRequestsLoading
    : isValidating;

  const isMine = useCallback(
    (item: AuctioneerIncomingItem) => {
      if (item.claimedByMe) return true;
      if (!userId || !item.claimedBy) return false;
      if (typeof item.claimedBy === "string") return item.claimedBy === userId;
      return (item.claimedBy._id || item.claimedBy.id) === userId;
    },
    [userId]
  );

  const selected = useMemo(
    () => items.find((item) => item.cycleKey === selectedKey) ?? null,
    [items, selectedKey]
  );
  const offeredTypes = selected?.reportTypes?.join(",") ?? "";
  const availableCount = items.filter(
    (item) => item.status === "available"
  ).length;
  const mineCount = items.filter(isMine).length;

  /*
     WORK STILL TO DO, AND WORK ALREADY SENT BACK.

     Everything assigned to an account stayed in one list, so a contract whose
     report had gone back to Auctioneer sat among the ones still waiting and had
     to be recognised by its status badge. On a queue of nine that is merely
     untidy; the queue is what somebody works down each morning, and the two
     kinds of row want different things from them.

     "sent" is the only finished state — the report has gone back to Auctioneer
     and there is nothing further to do here. Everything else is outstanding,
     including "abandoned": work given up on is not work completed, and leaving
     it in front of somebody is the point.
  */
  const completedItems = items.filter((item) => item.status === "sent");
  const outstandingItems = items.filter((item) => item.status !== "sent");
  const visibleItems = queueTab === "completed" ? completedItems : outstandingItems;
  useEffect(() => {
    const keepSelectedTabVisible = () => {
      const strip = queueTabsRef.current;
      const tab = strip?.querySelector<HTMLElement>(`[data-tab="${queueTab}"]`);
      if (!strip || !tab) return;
      const left = tab.offsetLeft - 8;
      const right = tab.offsetLeft + tab.offsetWidth + 8;
      if (left < strip.scrollLeft) strip.scrollLeft = left;
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth;
    };
    keepSelectedTabVisible();
    window.addEventListener("resize", keepSelectedTabVisible);
    return () => window.removeEventListener("resize", keepSelectedTabVisible);
  }, [queueTab, isLoading, outstandingItems.length, completedItems.length, arrivalRequests.length]);


  useEffect(() => {
    if (selectedKey && !selected) setSelectedKey(null);
  }, [selected, selectedKey]);

  useEffect(() => {
    // An Appraisal opens on Asset report (owner 2026-12-04; Salvage is the
    // other choice for one person since 2026-12-19); every other item on its
    // locked type, else Asset report, as before.
    setReportType(selected ? defaultIncomingReportType(selected) : "asset");
    setActionError(null);
  }, [selected?.cycleKey, selected?.selectedReportType, selected?.kind]);

  useEffect(() => {
    // The server's choices changed under an open panel (2026-12-19), e.g. an
    // Appraisal pushed to more people stops offering Salvage: the dropped
    // choice is replaced and the person is told, never claimed quietly.
    if (!selected || selected.status !== "available") return;
    const offered = incomingClaimReportType(selected, reportType);
    if (offered === reportType) return;
    setReportType(offered);
    setActionError(`${reportType === "salvage" ? "Salvage" : "That report type"} is no longer offered for this contract, so ${offered === "salvage" ? "Salvage" : offered === "lotListing" ? "Lot listing" : "Asset report"} is chosen instead. Check the choice before you claim.`);
    // Only a change in the server's choices runs this; the person's own choice does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offeredTypes]);

  const refresh = useCallback(
    async (force = false) => {
      setActionError(null);
      if (force) {
        await mutate(async () => {
          const [items, status] = await Promise.all([
            AuctioneerService.getIncoming(true),
            AuctioneerService.getStatus(),
          ]);
          if (!status.enabled || !status.configured) {
            return {
              items: [],
              integrationAvailable: false,
              warning: !status.enabled
                ? "Incoming is currently disabled by your administrator."
                : "Incoming needs an Auctioneer connection before contracts can be loaded.",
            };
          }
          return { items, integrationAvailable: true, warning: null };
        }, { revalidate: false });
      } else {
        await mutate();
      }
      if (userId) {
        void mutateGlobal(["auctioneer/navigation-summary", userId]);
      }
    },
    [mutate, mutateGlobal, userId]
  );

  const onReopened = useCallback(async (receipt: AuctioneerContractReopen, isCurrent: () => boolean) => {
    // Retain the confirmed revision even if the following queue read fails.
    if (!isCurrent()) return false;
    await mutate((previous) => previous ? {
      ...previous,
      items: previous.items.map((item) => item.contractId === receipt.contractId
        ? { ...item, accessRevision: receipt.accessRevision } : item),
    } : previous, { revalidate: false });
    if (!isCurrent()) return false;
    const refreshed = await AuctioneerService.getIncoming(true);
    if (!isCurrent()) return false;
    const next = refreshed.find((item) => item.contractId === receipt.contractId && item.status !== "sent" &&
      item.accessRevision === receipt.accessRevision);
    if (!next) return false;
    // Adopt the row and its selection together. Publishing the queue first can
    // unmount the completed row and revoke this very handoff before selection.
    setSelectedKey(next.cycleKey);
    setQueueTab("outstanding");
    await mutate({ items: refreshed, integrationAvailable: true, warning: null }, { revalidate: false });
    if (userId) void mutateGlobal(["auctioneer/navigation-summary", userId]);
    return true;
  }, [mutate, mutateGlobal, userId]);

  const openReportForm = useCallback((
    item: AuctioneerIncomingItem,
    setup: AuctioneerWorkItemSetup,
    scope: { userId: string; sessionRevision: number },
    claimedAs?: AuctioneerReportType
  ) => {
    const appraisal = isSalvageAppraisal(item);
    // An Appraisal opens the Asset form (owner 2026-12-04), or the Salvage
    // form when claimed as Salvage. A new claim names the type it asked for;
    // claimed work, the type it was claimed as.
    const expectedType = claimedAs ?? item.selectedReportType;
    if (appraisal && (setup.kind !== "salvageAppraisal" || (setup.reportType !== "asset" && setup.reportType !== "salvage") ||
        (expectedType && setup.reportType !== expectedType) ||
        setup.cycleKey !== item.cycleKey || setup.contract.id !== item.contractId ||
        !setup.workItemId || (item.workItemId && setup.workItemId !== item.workItemId) ||
        !setup.clientSubmissionId || !setup.salvageAppraisal)) {
      throw new Error("This Appraisal could not be confirmed. Refresh Incoming to try again.");
    }
    if (!appraisal && (setup.kind === "salvageAppraisal" || setup.reportType === "salvage")) {
      throw new Error("This contract could not be confirmed. Refresh Incoming to try again.");
    }
    navigateToReportForm(router, {
      kind: formKindFor(setup.reportType),
      auctioneer: setup,
      returnTo: "/incoming",
      ...(appraisal ? { ownerId: scope.userId, sessionRevision: scope.sessionRevision } : {}),
    });
  }, [router]);

  const openSetup = useCallback(
    async (item: AuctioneerIncomingItem) => {
      if (!item.workItemId) return;
      const action = beginSelectedAction(item, `open:${item.workItemId}`);
      if (!action) return;
      try {
        const nextSetup = await AuctioneerService.getSetup(item.workItemId);
        if (action.isCurrent()) openReportForm(item, nextSetup, action.scope);
      } catch (error) {
        if (action.isCurrent()) setActionError(messageFor(error, "Unable to resume this contract."));
      } finally {
        action.finish();
      }
    },
    [beginSelectedAction, openReportForm]
  );

  const claim = useCallback(async () => {
    if (!selected || selected.status !== "available") return;
    const action = beginSelectedAction(selected, `claim:${selected.cycleKey}`);
    if (!action) return;
    try {
      // The chosen type when the panel offers it (an Appraisal: Asset, or
      // Salvage for one person, owner 2026-12-19), else the item's default.
      const claimedAs = incomingClaimReportType(selected, reportType);
      if (claimedAs !== reportType) {
        // Never claim a different type than the one chosen (2026-12-19).
        setReportType(claimedAs);
        setActionError("That report type is no longer offered for this contract. Check the choice, then claim again.");
        return;
      }
      const nextSetup = await AuctioneerService.claim(selected.cycleKey, claimedAs);
      if (!action.isCurrent()) return;
      openReportForm(selected, nextSetup, action.scope, claimedAs);
      setSelectedKey(null);
      void refresh().catch(() => undefined);
    } catch (error) {
      const claimError = messageFor(
        error,
        "This contract could not be claimed. Try again."
      );
      if (!action.isCurrent()) return;
      await refresh().catch(() => undefined);
      if (action.isCurrent()) setActionError(claimError);
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, openReportForm, refresh, reportType, selected]);

  const release = useCallback(async () => {
    if (!selected?.workItemId) return;
    const action = beginSelectedAction(selected, `release:${selected.workItemId}`);
    if (!action) return;
    try {
      await AuctioneerService.releaseClaim(selected.workItemId);
      if (!action.isCurrent()) return;
      setSelectedKey(null);
      await refresh();
    } catch (error) {
      if (action.isCurrent()) setActionError(
        messageFor(
          error,
          "The claim could not be released. It may already have a report."
        )
      );
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, refresh, selected]);

  /** A report whose lot the office deleted (owner 2026-12-26). Nothing is taken out unless the user asks. */
  const removeFromIncoming = useCallback(async () => {
    if (!selected?.workItemId || !selected.lotRemoved) return;
    const action = beginSelectedAction(selected, `remove:${selected.workItemId}`);
    if (!action) return;
    try {
      await AuctioneerService.removeFromIncoming(selected.workItemId);
      if (!action.isCurrent()) return;
      setSelectedKey(null);
      await refresh();
    } catch (error) {
      if (action.isCurrent()) setActionError(
        messageFor(error, "This lot could not be removed from Incoming. Please try again.")
      );
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, refresh, selected]);

  /*
     Owner 2026-12-03: the approved report "comes back to the contract as
     others". Owner 2026-12-05: the user sends it, like Lot Listing and Asset
     reports, once it is approved and released (Send); a send that failed is
     kept and shown with Retry. Auctioneer files the same PDF once, so either
     is always safe. A report merged into another goes as the merged report
     (2026-12-04).
  */
  const sendSalvageReturn = useCallback(async () => {
    const state = selected?.salvageReturn?.state;
    if (!selected?.workItemId || !isSalvageAppraisal(selected) || (state !== "ready" && state !== "failed") || !isMine(selected)) return;
    if (sendsThroughOriginator(selected)) return;
    const action = beginSelectedAction(selected, `salvage-send:${selected.workItemId}`);
    if (!action) return;
    try {
      const result = await AuctioneerService.sendSalvageReturn(selected.workItemId);
      if (!action.isCurrent()) return;
      await mutate((previous) => previous ? {
        ...previous,
        items: previous.items.map((item) => item.workItemId === result.workItemId && item.cycleKey === selected.cycleKey
          ? { ...item, status: result.status, salvageReturn: result.salvageReturn }
          : item),
      } : previous, { revalidate: false });
      if (!action.isCurrent()) return;
      if (result.salvageReturn?.state === "failed") {
        setActionError(result.salvageReturn.error || "The report could not be sent to Auctioneer 2.0. Try again.");
      }
    } catch (error) {
      const candidate = error as { response?: { data?: { message?: string } }; message?: string };
      if (action.isCurrent()) setActionError(candidate.response?.data?.message || candidate.message || "The report could not be sent to Auctioneer 2.0. Try again.");
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, isMine, mutate, selected]);

  /*
     A whole-contract Proposal shared by several people (owner 2026-12-11): a
     person sends their Asset report to the Originator (only when the server
     says it applies) and may take it back; the Originator merges what was
     sent into the one report that goes back to Auctioneer 2.0.
  */
  const sendToOriginator = useCallback(async () => {
    if (!selected?.workItemId || selected.sharedProposal?.canSendToOriginator !== true || selected.sharedProposal.originator.isMe) return;
    const action = beginSelectedAction(selected, `originator-send:${selected.workItemId}`);
    if (!action) return;
    try {
      await AuctioneerService.sendToOriginator(selected.workItemId);
      if (!action.isCurrent()) return;
      await refresh().catch(() => undefined);
    } catch (error) {
      if (action.isCurrent()) setActionError(serverMessageFor(error, "Your report could not be sent. Refresh Incoming and try again."));
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, refresh, selected]);

  const takeBackFromOriginator = useCallback(async () => {
    if (!selected?.workItemId || !selected.sharedProposal?.sentToOriginator || selected.sharedProposal.originator.isMe) return;
    if (selected.sharedProposal.sentToOriginator.merged === true) return;
    const action = beginSelectedAction(selected, `originator-take-back:${selected.workItemId}`);
    if (!action) return;
    try {
      await AuctioneerService.takeBackFromOriginator(selected.workItemId);
      if (!action.isCurrent()) return;
      await refresh().catch(() => undefined);
    } catch (error) {
      if (action.isCurrent()) setActionError(serverMessageFor(error, "Your report could not be taken back. Refresh Incoming and try again."));
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, refresh, selected]);

  const mergeReceived = useCallback(async () => {
    const shared = selected?.sharedProposal;
    if (!selected || !shared?.originator.isMe || !shared.received?.some((entry) => !entry.merged)) return;
    if (!selected.workItemId && selected.status !== "available") return;
    const action = beginSelectedAction(selected, `originator-merge:${selected.cycleKey}`);
    if (!action) return;
    setPreparingMerge(null);
    try {
      let workItemId = selected.workItemId;
      if (!workItemId) {
        // Not claimed yet: claim it as an Asset report, without opening the form.
        const setup = await AuctioneerService.claim(selected.cycleKey, "asset");
        if (!action.isCurrent()) return;
        if (!setup.workItemId || (setup.cycleKey && setup.cycleKey !== selected.cycleKey)) {
          throw new Error("This contract could not be confirmed. Refresh Incoming to try again.");
        }
        workItemId = setup.workItemId;
      }
      const result = await AuctioneerService.mergeReceived(workItemId);
      if (!action.isCurrent()) return;
      if (OPENABLE_REPORT_STATES.has(result.status)) {
        router.push(assetPreviewPath(result.reportId));
      } else {
        setPreparingMerge({ cycleKey: selected.cycleKey, reportId: result.reportId });
      }
      await refresh().catch(() => undefined);
    } catch (error) {
      const mergeError = serverMessageFor(error, "The reports could not be merged. Refresh Incoming and try again.");
      if (!action.isCurrent()) return;
      await refresh().catch(() => undefined);
      if (action.isCurrent()) setActionError(mergeError);
    } finally {
      action.finish();
    }
  }, [beginSelectedAction, refresh, router, selected]);

  const primaryAction = useCallback(() => {
    if (!selected || reopenBusy.current) return;
    const mine = isMine(selected);
    // An Appraisal claimed as Salvage opens its Salvage report's
    // status page; one worked as an Asset report opens My Reports below.
    if (
      mine &&
      isSalvageAppraisal(selected) &&
      selected.selectedReportType === "salvage" &&
      selected.reportId &&
      (selected.status === "report_created" || selected.status === "sent")
    ) {
      router.push(salvageStatusPath(selected.reportId));
      return;
    }
    if (
      mine &&
      (selected.status === "report_created" || selected.status === "sent")
    ) {
      /*
         Name the contract, so My Reports can narrow to it. This used to push
         the bare list and leave the reader to find one row among dozens, which
         is indistinguishable from the button doing nothing at all.

         Falling back to the bare list when the number is missing: a queue row
         can render as "Number unavailable", and a link to ?contract= with
         nothing after it would narrow the list to no rows, which is worse than
         showing all of them.
      */
      const contractNo = (selected.contractNo ?? "").trim();
      router.push(
        contractNo ? `/reports?search=${encodeURIComponent(contractNo)}` : "/reports"
      );
      return;
    }
    if (mine && selected.workItemId) {
      void openSetup(selected);
      return;
    }
    if (selected.status === "available") void claim();
  }, [claim, isMine, openSetup, router, selected]);

  if (isLoading) {
    return (
      <div className="app-page">
        <div className="app-surface">
          <Loading message="Loading incoming contracts…" className="min-h-[60vh]" />
        </div>
      </div>
    );
  }

  const visibleError = actionError || (loadError
    ? messageFor(loadError, "Unable to load incoming contracts.")
    : null);
  const selectedMine = selected ? isMine(selected) : false;
  const selectedBlocked =
    Boolean(selected) && selected?.status !== "available" && !selectedMine;
  const canRelease =
    selectedMine &&
    selected?.status === "claimed" &&
    Boolean(selected.workItemId);

  /*
     Layout (owner, 2026-10-31: "allow the table to occupy more space. Use dead
     space"): the title and the queue counts share one compact header instead of
     two cards, the page uses the full width beside the menu, and the contract
     panel opens beside the table only when a contract is selected rather than
     holding a third of the width for a "select a contract" placeholder.
  */
  return (
    <div className={`app-page app-page-stack ${styles.page}`}>
      <header className={styles.header}>
        <div className={styles.headingBlock}>
          <span className="app-kicker">Auctioneer workspace</span>
          <h1 className="app-title" style={{ marginTop: 3 }}>
            Incoming
          </h1>
          <p className={styles.headerNote}>
            Contracts assigned to you in Auctioneer. Claim one to start its
            report, or continue one you already have.
          </p>
        </div>
        <div className={styles.headerSide}>
          <dl className={styles.stats} aria-label="Queue summary">
            <div className={styles.stat}>
              <dt>Available</dt>
              <dd>{availableCount}</dd>
            </div>
            <div className={styles.stat}>
              <dt>Claimed by you</dt>
              <dd>{mineCount}</dd>
            </div>
            <div className={styles.stat}>
              <dt>Assigned</dt>
              <dd>{items.length}</dd>
            </div>
          </dl>
          <span className={styles.live} title="Updates every minute while this page is visible">
            <span className={styles.liveDot} aria-hidden />
            Live
          </span>
          <button
            className="app-button app-button--secondary"
            disabled={currentListRefreshing}
            onClick={() => {
              if (queueTab === "arrival") {
                void (arrivalView === "completed" ? refreshCompletedArrival() : refreshArrivalRequests());
              } else {
                void refresh(true);
              }
            }}
          >
            <RefreshCw
              size={16}
              className={currentListRefreshing ? "animate-spin" : undefined}
              aria-hidden
            />
            {currentListRefreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      {visibleError ? (
        <div className="app-alert app-alert--error" role="alert">
          <LockKeyhole size={18} aria-hidden />
          <span style={{ flex: 1 }}>{visibleError}</span>
          <button className="app-button" onClick={() => setActionError(null)}>
            Dismiss
          </button>
        </div>
      ) : null}
      {data?.warning ? (
        <div className="app-alert app-alert--warning" role="status">
          <PackageOpen size={18} aria-hidden />
          <span>{data.warning}</span>
        </div>
      ) : null}

      <section className={styles.workspace} data-panel={Boolean(selected)}>
        <div className={`app-surface ${styles.tableSurface}`}>
          {/*
            The queue's three views as a real tab strip across the top of the
            card (owner, 2026-11-05: "Improve the Tab UI so its obvious its a
            Tab"). It used to be a small grey pill switch at the right of the
            header, which read as a filter. Counts stay on the tabs, so the
            number of rows on screen is always explained by the tab you are on.
          */}
          <div ref={queueTabsRef} className={styles.queueTabs} role="tablist" aria-label="Queue">
            {([
              { key: "outstanding", label: "Outstanding", Icon: Inbox, count: outstandingItems.length },
              { key: "completed", label: "Completed", Icon: FileCheck2, count: completedItems.length },
              { key: "arrival", label: "Arrival Photo Requests", short: "Arrival", Icon: Camera, count: arrivalRequests.length },
            ] as const).map(({ key, label, Icon, count, ...rest }) => {
              const short = "short" in rest ? rest.short : label;
              const active = queueTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-tab={key}
                  // One name for the tab, whichever label fits the screen.
                  aria-label={`${label} ${count}`}
                  onClick={() => selectTab(key)}
                  className={`${styles.queueTab} ${active ? styles.queueTabActive : ""}`}
                >
                  <Icon size={15} aria-hidden />
                  <span className={styles.queueTabLabelLong}>{label}</span>
                  <span className={styles.queueTabLabelShort}>{short}</span>{" "}
                  <span
                    className={`${styles.queueTabCount} ${key === "arrival" && count > 0 ? styles.queueTabCountAttention : ""}`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
          <div className={styles.tableHeader}>
            <div>
              <h2 className={styles.tableTitle}>Assigned contract queue</h2>
              <p className={styles.tableSubtitle}>
                {queueTab === "arrival" && arrivalView === "completed"
                  ? "Arrival photos you have sent to Auctioneer, most recent first. They are in each lot's Office Only section."
                  : queueTab === "arrival"
                  ? "Lots the office asked you to photograph on arrival. The photos are watermarked, not processed, and kept in the lot's Office Only section."
                  : queueTab === "completed"
                  ? "Reports already sent back to Auctioneer. Select a contract to check whether more lots can be added."
                  : "Only the lots assigned to you. Select a contract to claim or continue it."}
              </p>
            </div>
          </div>

          {queueTab === "arrival" ? (
            <>
              <div className={styles.arrivalBar}>
                <span className={styles.arrivalBarLabel}>
                  <Camera size={14} aria-hidden />
                  Arrival photos
                </span>
                <div className={styles.tabs} role="tablist" aria-label="Arrival photo requests">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={arrivalView === "waiting"}
                    onClick={() => selectArrivalView("waiting")}
                    className={`${styles.tab} ${arrivalView === "waiting" ? styles.tabActive : ""}`}
                  >
                    Waiting <span className={styles.countWaiting}>{arrivalRequests.length}</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={arrivalView === "completed"}
                    onClick={() => selectArrivalView("completed")}
                    className={`${styles.tab} ${arrivalView === "completed" ? styles.tabActive : ""}`}
                  >
                    Completed <span className={styles.countDone}>{completedArrivalData ? completedArrival.length : "…"}</span>
                  </button>
                </div>
              </div>
              {arrivalView === "completed" ? (
                <CompletedArrivalPhotos
                  requests={completedArrival}
                  loading={completedArrivalLoading}
                  error={completedArrivalError ? "Completed arrival photos could not be loaded. Check the connection and try again." : null}
                  onRefresh={() => void refreshCompletedArrival()}
                />
              ) : (
                <ArrivalPhotoRequests
                  requests={arrivalRequests}
                  loading={arrivalRequestsLoading}
                  error={arrivalRequestsError ? "Arrival photo requests could not be loaded. Check the connection and try again." : null}
                  onRefresh={() => void refreshArrivalRequests()}
                />
              )}
            </>
          ) : !visibleItems.length ? (
            <div className={styles.emptyTable}>
              <div>
                <span className={styles.emptyIcon}>
                  <Inbox size={22} aria-hidden />
                </span>
                <h2 className={styles.emptyTitle}>
                  {data?.integrationAvailable === false
                    ? "Incoming is not configured"
                    : queueTab === "completed"
                      ? "Nothing sent back yet"
                      : items.length
                        ? "Everything assigned is done"
                        : "No assigned lots"}
                </h2>
                <p className={styles.emptyCopy}>
                  {data?.integrationAvailable === false
                    ? "Connect or enable Auctioneer in the server configuration to load this queue."
                    : queueTab === "completed"
                      ? "Reports you send back to Auctioneer will be listed here."
                      : items.length
                        ? "Every contract assigned to you has been sent back to Auctioneer. They are on the Completed tab."
                        : "No Auctioneer lots are currently assigned to your account."}
                </p>
                <button
                  className="app-button app-button--secondary"
                  onClick={() => void refresh(true)}
                >
                  <RefreshCw size={15} aria-hidden />
                  Check again
                </button>
              </div>
            </div>
          ) : (
            <div className="app-table-wrap">
              <table className={`app-table app-table--responsive ${styles.incomingTable}`}>
                <thead>
                  <tr>
                    <ListNumberHeader />
                    <th>Contract</th>
                    <th>Description</th>
                    <th>Customer</th>
                    <th>Consignor</th>
                    <th>Salesperson</th>
                    <th>Event</th>
                    <th className={styles.lotsCell}>Assigned lots</th>
                    <th>Status</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((item, index) => {
                    const mine = isMine(item);
                    const status = statusLabel(item, mine);
                    const blocked = item.status !== "available" && !mine;
                    return (
                      <tr
                        className={styles.row}
                        data-selected={selectedKey === item.cycleKey}
                        key={item.cycleKey}
                        onClick={() => setSelectedKey(item.cycleKey)}
                      >
                        {/* 1..n in the tab shown (owner, 2026-12-05); a phone shows it as a badge before the contract number. */}
                        <ListNumberCell value={index + 1} total={visibleItems.length} />
                        <td className={styles.primaryCell} data-label="Contract">
                          <div className={styles.contractNo}>
                            {item.contractNo || "Number unavailable"}
                          </div>
                          {item.location ? (
                            <div className={styles.contractMeta}>{item.location}</div>
                          ) : null}
                        </td>
                        {/*
                          data-empty: a phone hides the cell instead of showing a
                          dash, so each contract is a short card (owner,
                          2026-11-01: "make it well align and shorter").
                        */}
                        <td
                          className={styles.descriptionCell}
                          data-label="Description"
                          data-empty={item.description ? undefined : "true"}
                          title={item.description || undefined}
                        >
                          {item.description || <Missing />}
                        </td>
                        <td className={styles.contactCell} data-label="Customer" data-empty={item.customerName ? undefined : "true"}>
                          {item.customerName || <Missing />}
                        </td>
                        <td className={styles.contactCell} data-label="Consignor" data-empty={item.consignorName ? undefined : "true"}>
                          {item.consignorName || <Missing />}
                        </td>
                        <td className={styles.contactCell} data-label="Salesperson" data-empty={item.salespersonName ? undefined : "true"}>
                          {item.salespersonName || <Missing />}
                        </td>
                        <td className={styles.eventCell} data-label="Event" data-empty={item.eventTitle || item.eventDate ? undefined : "true"}>
                          {item.eventTitle || item.eventDate ? (
                            <>
                              <div>{item.eventTitle || <Missing />}</div>
                              {item.eventDate ? (
                                <div className={styles.contractMeta}>{displayDate(item.eventDate)}</div>
                              ) : null}
                            </>
                          ) : (
                            <Missing />
                          )}
                        </td>
                        <td className={styles.lotsCell} data-label="Assigned lots">
                          {item.lotCount}{" "}
                          <span className={styles.contractMeta}>
                            {item.proposalList
                              ? "Proposal list"
                              : isSalvageAppraisal(item)
                                ? "Appraisal"
                                : item.kind === "scheduleA" ? "Schedule A" : "Unknown"}
                          </span>
                          {alsoWithText(item) ? (
                            <div className={styles.contractMeta}>{alsoWithText(item)}</div>
                          ) : null}
                        </td>
                        <td className={styles.statusCell} data-label="Status">
                          <span className={styles.status} data-tone={status.tone}>
                            {blocked ? <LockKeyhole size={12} aria-hidden /> : null}
                            {status.label}
                          </span>
                        </td>
                        <td className={styles.actionCell} data-label="">
                          <button
                            className={`app-button app-button--icon ${styles.rowAction}`}
                            aria-label={`Review ${item.contractNo || "contract"}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedKey(item.cycleKey);
                            }}
                          >
                            <ArrowRight size={16} aria-hidden />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <button
          className={styles.mobilePanelBackdrop}
          data-open={Boolean(selected)}
          aria-label="Close contract details"
          onClick={() => setSelectedKey(null)}
        />
        <aside
          className={`app-surface ${styles.detailPanel}`}
          data-open={Boolean(selected)}
          aria-label="Selected contract"
        >
          {selected ? (
            <>
              <div className={styles.detailHeader}>
                <div>
                  <h2 className={styles.detailTitle}>
                    {selected.contractNo || "Selected contract"}
                  </h2>
                  <p className={styles.detailSubtitle}>
                    {selectedMine
                      ? "This work item is assigned to you."
                      : selected.status === "available"
                        ? "Choose the report workflow to claim."
                        : `Claimed by ${ownerLabel(selected)}.`}
                  </p>
                </div>
                <button
                  className={`app-button app-button--icon ${styles.closeDetail}`}
                  onClick={() => setSelectedKey(null)}
                  aria-label="Close contract details"
                >
                  <X size={18} aria-hidden />
                </button>
              </div>
              <div className={styles.detailBody}>
                {/* First in the panel, so its button is on screen without scrolling. */}
                {selected.lotRemoved ? (
                  <div className={`app-alert app-alert--warning ${styles.lotNotice}`} role="status">
                    <TriangleAlert size={17} aria-hidden />
                    <div>
                      <strong>{selected.lotRemoved.message}</strong>
                      <p>Not needed anymore? Remove it. Your report and photos stay in My Reports.</p>
                      <button
                        className="app-button app-button--secondary"
                        disabled={Boolean(busyAction)}
                        onClick={() => void removeFromIncoming()}
                      >
                        <X size={15} aria-hidden />
                        Remove from Incoming
                      </button>
                    </div>
                  </div>
                ) : selected.lotPushedAgain ? (
                  <div className={`app-alert ${styles.lotNotice}`} role="status">
                    <Send size={17} aria-hidden />
                    <strong>The office pushed this lot again. Send your report from My Reports.</strong>
                  </div>
                ) : null}

                <dl className={styles.detailList}>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <UserRound className={styles.detailIcon} size={17} aria-hidden />
                      <span>Customer</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.customerName || "Not supplied"}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <UserRound className={styles.detailIcon} size={17} aria-hidden />
                      <span>Consignor</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.consignorName || "Not supplied"}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <UserRound className={styles.detailIcon} size={17} aria-hidden />
                      <span>Salesperson</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.salespersonName || "Not supplied"}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <FileText className={styles.detailIcon} size={17} aria-hidden />
                      <span>Description</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.description || "Not supplied"}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <CalendarDays className={styles.detailIcon} size={17} aria-hidden />
                      <span>Event</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.eventTitle || "Not supplied"} ·{" "}
                      {displayDate(selected.eventDate)}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <MapPin className={styles.detailIcon} size={17} aria-hidden />
                      <span>Location</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {selected.location || "Not supplied"}
                    </dd>
                  </div>
                  <div className={styles.detailItem}>
                    <dt className={styles.detailLabel}>
                      <ListTree className={styles.detailIcon} size={17} aria-hidden />
                      <span>Assigned scope</span>
                    </dt>
                    <dd className={styles.detailValue}>
                      {/* Owner 2026-10-28: a Proposal list counts the user's own items still to capture. */}
                      {selected.proposalList
                        ? `${selected.lotCount} listed item${selected.lotCount === 1 ? "" : "s"} to capture · Proposal list`
                        : isSalvageAppraisal(selected)
                          ? <>
                            <span>{salvageAppraisalScope(selected.lotCount)}</span>
                            {/* Owner 2026-12-04: pushed to several people, whose reports merge into one. */}
                            {alsoWithText(selected) ? <div className={styles.contractMeta}>{alsoWithText(selected)}</div> : null}
                          </>
                          : <>
                            {selected.lotCount} assigned lots ·{" "}
                            {selected.kind === "scheduleA"
                              ? "Schedule A"
                              : "Unknown lots"}
                          </>}
                    </dd>
                  </div>
                </dl>

                {selected.status === "available" ? (
                  <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
                    <legend className={styles.detailLabel} style={{ marginBottom: 8 }}>
                      Report type
                    </legend>
                    {/*
                      An Appraisal offers Asset report, and Salvage when it was
                      pushed to one person (owner 2026-12-19), never Lot
                      listing. Every other contract shows the same two
                      options as before (services/auctioneerReportTypeOptions.ts).
                    */}
                    <div className={styles.reportTypes}>
                      {incomingReportTypeOptions(selected).map((option) => (
                        <button
                          key={option.value}
                          className={styles.reportType}
                          data-selected={reportType === option.value}
                          onClick={() => setReportType(option.value)}
                          role="radio"
                          aria-checked={reportType === option.value}
                          disabled={option.disabled}
                          aria-disabled={option.disabled || undefined}
                        >
                          <span className={styles.radio} aria-hidden />
                          <span>
                            <span className={styles.reportTypeTitle}>{option.title}</span>
                            <span className={styles.reportTypeHint}>{option.hint}</span>
                          </span>
                        </button>
                      ))}
                    </div>
                  </fieldset>
                ) : selectedBlocked ? (
                  <div className="app-alert">
                    <LockKeyhole size={17} aria-hidden />
                    Claimed by {ownerLabel(selected)}. It will remain visible so
                    you can track its status.
                  </div>
                ) : null}

                {selectedMine && isSalvageAppraisal(selected) && salvageReturnText(selected) ? (
                  <div
                    className={styles.salvageReturn}
                    data-state={selected.salvageReturn?.state}
                    role={selected.salvageReturn?.state === "failed" ? "alert" : "status"}
                  >
                    <span>{salvageReturnText(selected)}</span>
                    {sendsThroughOriginator(selected) ? null : selected.salvageReturn?.state === "ready" ? (
                      <button
                        className="app-button app-button--primary"
                        disabled={Boolean(busyAction)}
                        onClick={() => void sendSalvageReturn()}
                      >
                        <Send size={15} aria-hidden />
                        Send to Auctioneer 2.0
                      </button>
                    ) : selected.salvageReturn?.state === "failed" ? (
                      <button
                        className="app-button app-button--secondary"
                        disabled={Boolean(busyAction)}
                        onClick={() => void sendSalvageReturn()}
                      >
                        <RefreshCw size={15} aria-hidden />
                        Retry sending to Auctioneer
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {selected.sharedProposal ? (
                  <SharedProposalActions
                    key={`${userId}:${sessionRevision}:${selected.cycleKey}`}
                    item={selected}
                    busy={Boolean(busyAction)}
                    preparingReportId={preparingMerge?.cycleKey === selected.cycleKey ? preparingMerge.reportId : null}
                    onSend={() => void sendToOriginator()}
                    onTakeBack={() => void takeBackFromOriginator()}
                    onMerge={() => void mergeReceived()}
                  />
                ) : null}

                <div className={styles.detailActions}>
                  {/* Re-Open is for lot capture; an Appraisal has no lots. */}
                  {selected.contractId && !isSalvageAppraisal(selected) && !selected.lotRemoved ? (
                    <AuctioneerReopenAction
                      key={`${userId}:${sessionRevision}:${selected.cycleKey}`}
                      item={selected}
                      busy={Boolean(busyAction)}
                      onBusyChange={onReopenBusyChange}
                      onReopened={onReopened}
                    />
                  ) : null}
                  <button
                    className="app-button app-button--primary"
                    disabled={selectedBlocked || Boolean(busyAction)}
                    onClick={primaryAction}
                  >
                    {busyAction ? (
                      <span className="app-spinner" style={{ width: 16, height: 16 }} />
                    ) : selectedMine &&
                      (selected.status === "report_created" ||
                        selected.status === "sent") ? (
                      <FileCheck2 size={16} aria-hidden />
                    ) : selectedMine ? (
                      <ArrowRight size={16} aria-hidden />
                    ) : (
                      <Building2 size={16} aria-hidden />
                    )}
                    {busyAction
                      ? "Working…"
                      : selectedMine &&
                          (selected.status === "report_created" ||
                            selected.status === "sent")
                        ? "Open report"
                        : selectedMine
                          ? "Resume report"
                          : selected.status === "available"
                            ? "Claim and create report"
                            : "Unavailable"}
                  </button>
                  {canRelease ? (
                    <button
                      className="app-button app-button--secondary"
                      disabled={Boolean(busyAction)}
                      onClick={() => void release()}
                    >
                      <RotateCcw size={15} aria-hidden />
                      Release claim
                    </button>
                  ) : null}
                </div>
              </div>
            </>
          ) : null}
        </aside>
      </section>

    </div>
  );
}

export default function IncomingPage() {
  return <Suspense fallback={<Loading />}><IncomingContent /></Suspense>;
}
