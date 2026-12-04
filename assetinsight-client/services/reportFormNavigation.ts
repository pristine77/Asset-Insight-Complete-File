import type { AuctioneerWorkItemSetup } from "@/services/auctioneer";
import type { ReportDraftRecord } from "@/services/reportDrafts";
import type { SavedInput } from "@/services/savedInputs";

export type ReportFormKind = "asset" | "lot-listing";

/*
   The forms a handoff can open. A Salvage Appraisal pushed from Auctioneer 2.0
   (owner 2026-12-03) is worked on the Salvage form, so Incoming hands its work
   item to /create/salvage. It is kept apart from ReportFormKind because the
   asset/lot workspace (ReportFormPage) never renders the Salvage form.
*/
export type ReportFormHandoffKind = ReportFormKind | "salvage";

export type ReportFormHandoff = {
  version: 1;
  kind: ReportFormHandoffKind;
  returnTo?: string;
  savedInput?: SavedInput;
  resumeDraft?: ReportDraftRecord;
  resumeLocalDraftScopeId?: string;
  auctioneer?: AuctioneerWorkItemSetup;
  ownerId?: string;
  sessionRevision?: number;
};

type RouterLike = {
  push: (href: string) => void;
};

const HANDOFF_KEY = "cv:report-form-handoff:v1";

export function getReportFormPath(kind: ReportFormHandoffKind) {
  if (kind === "salvage") return "/create/salvage";
  return kind === "asset" ? "/create/asset" : "/create/lot-listing";
}

export function navigateToReportForm(
  router: RouterLike,
  handoff: Omit<ReportFormHandoff, "version">
) {
  const payload: ReportFormHandoff = { version: 1, ...handoff };
  try {
    window.sessionStorage.setItem(HANDOFF_KEY, JSON.stringify(payload));
  } catch {
    if (handoff.auctioneer?.kind === "salvageAppraisal") {
      throw new Error("The browser could not open this Appraisal. Return to Incoming and try again.");
    }
    // Route navigation remains available when browser storage is restricted.
  }
  router.push(getReportFormPath(handoff.kind));
}

export function consumeReportFormHandoff(
  kind: ReportFormHandoffKind
): ReportFormHandoff | null {
  try {
    const serialized = window.sessionStorage.getItem(HANDOFF_KEY);
    if (!serialized) return null;
    const payload = JSON.parse(serialized) as ReportFormHandoff;
    if (payload?.version !== 1 || payload.kind !== kind) return null;

    // A handoff is intentionally single-use so stale draft state cannot leak
    // into a later report opened from the dashboard.
    window.sessionStorage.removeItem(HANDOFF_KEY);
    return payload;
  } catch {
    window.sessionStorage.removeItem(HANDOFF_KEY);
    return null;
  }
}
