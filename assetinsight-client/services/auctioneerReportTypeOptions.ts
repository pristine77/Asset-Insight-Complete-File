/*
   THE INCOMING REPORT TYPE CHOICE (owner 2026-12-03, changed 2026-12-04).

   2026-12-03: "If its sent to asset insight, it will always default the
   option report in asset insight to Salvage. A new option there."

   2026-12-04: "Just Appraisal, remove salvage." An Appraisal from Auctioneer
   2.0 (the stored kind is still "salvageAppraisal") is now worked as an Asset
   report, so several people's reports can be merged into one: Asset report is
   chosen for it and Lot listing is shown but cannot be chosen (an Appraisal
   never becomes lots). Appraisals using the legacy Auctioneer flow retain
   the Salvage report type supplied by the server.

   2026-12-19: "can the add Salvage option so user can do salvage report?",
   "Remove the Lot Listing", "Since this report came through Appraisal in
   A2", and "A Salvage report can't merge with Asset reports and Salvage is
   only done by one person. No need for merging." An Appraisal pushed to one
   person offers Asset report and Salvage; one pushed to several people offers
   Asset report only, so their reports can merge. The server names the
   choices (reportTypes). Lot listing is no longer shown for an Appraisal.

   Every other contract keeps exactly the two options it always had, with
   Asset report first and chosen by default.
*/
import type {
  AuctioneerIncomingItem,
  AuctioneerReportType,
} from "@/services/auctioneer";

export type IncomingReportTypeOption = {
  value: AuctioneerReportType;
  title: string;
  hint: string;
  disabled: boolean;
};

const ASSET = { value: "asset", title: "Asset report", hint: "Structured valuation report and media." } as const;
const LOT_LISTING = { value: "lotListing", title: "Lot listing", hint: "Auction-ready lots and descriptions." } as const;
const SALVAGE = { value: "salvage", title: "Salvage", hint: "Salvage appraisal report for the insurer." } as const;

type ReportTypeSubject = Pick<AuctioneerIncomingItem, "kind"> &
  Partial<Pick<AuctioneerIncomingItem, "selectedReportType" | "reportTypes">>;

/** An Appraisal from Auctioneer 2.0 (first named Salvage Appraisal). */
export function isSalvageAppraisal(item: Pick<AuctioneerIncomingItem, "kind"> | null | undefined): boolean {
  return item?.kind === "salvageAppraisal";
}

/** The radios the claim panel shows for this item, in order. */
export function incomingReportTypeOptions(item: ReportTypeSubject): IncomingReportTypeOption[] {
  if (isSalvageAppraisal(item)) {
    // Appraisals on the legacy flow keep the Salvage report type.
    if (item.selectedReportType === "salvage") return [{ ...SALVAGE, disabled: false }];
    return [
      { ...ASSET, disabled: false },
      ...(item.reportTypes?.includes("salvage") ? [{ ...SALVAGE, disabled: false }] : []),
    ];
  }
  return [
    { ...ASSET, disabled: false },
    { ...LOT_LISTING, disabled: false },
  ];
}

/** The report type chosen when the item is opened: its locked type, else the default. */
export function defaultIncomingReportType(item: ReportTypeSubject): AuctioneerReportType {
  if (isSalvageAppraisal(item)) return item.selectedReportType === "salvage" ? "salvage" : "asset";
  if (item.selectedReportType && item.selectedReportType !== "salvage") return item.selectedReportType;
  return "asset";
}

/** The type a claim asks for: the one chosen when the panel offers it, else the item's default. */
export function incomingClaimReportType(item: ReportTypeSubject, chosen: AuctioneerReportType): AuctioneerReportType {
  return incomingReportTypeOptions(item).some((option) => option.value === chosen && !option.disabled)
    ? chosen
    : defaultIncomingReportType(item);
}

/**
 * The "Assigned scope" line of the claim panel, e.g.
 * "3 Schedule A items · Appraisal" (owner 2026-12-03; "Appraisal" 2026-12-04).
 */
export function salvageAppraisalScope(lotCount: number): string {
  return `${lotCount} Schedule A item${lotCount === 1 ? "" : "s"} · Appraisal`;
}
