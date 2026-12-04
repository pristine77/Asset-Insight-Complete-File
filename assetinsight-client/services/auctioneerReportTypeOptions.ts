/*
   THE INCOMING REPORT TYPE CHOICE (owner 2026-12-03).

   "If its sent to asset insight, it will always default the option report in
   asset insight to Salvage. A new option there." A Salvage Appraisal from
   Auctioneer 2.0 is never signed and never becomes lots, so it is only ever
   worked as a Salvage report: Salvage is chosen for it and the other two are
   shown but cannot be chosen. Every other contract keeps exactly the two
   options it always had, with Asset report first and chosen by default.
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

type ReportTypeSubject = Pick<AuctioneerIncomingItem, "kind">;

export function isSalvageAppraisal(item: ReportTypeSubject | null | undefined): boolean {
  return item?.kind === "salvageAppraisal";
}

/** The radios the claim panel shows for this item, in order. */
export function incomingReportTypeOptions(item: ReportTypeSubject): IncomingReportTypeOption[] {
  if (isSalvageAppraisal(item)) {
    return [
      { ...ASSET, disabled: true },
      { ...LOT_LISTING, disabled: true },
      { ...SALVAGE, disabled: false },
    ];
  }
  return [
    { ...ASSET, disabled: false },
    { ...LOT_LISTING, disabled: false },
  ];
}

/** The report type chosen when the item is opened: its locked type, else the default. */
export function defaultIncomingReportType(
  item: ReportTypeSubject & Pick<AuctioneerIncomingItem, "selectedReportType">
): AuctioneerReportType {
  if (isSalvageAppraisal(item)) return "salvage";
  if (item.selectedReportType && item.selectedReportType !== "salvage") return item.selectedReportType;
  return "asset";
}

/**
 * The "Assigned scope" line of the claim panel, e.g.
 * "3 Schedule A items · Salvage Appraisal" (owner 2026-12-03).
 */
export function salvageAppraisalScope(lotCount: number): string {
  return `${lotCount} Schedule A item${lotCount === 1 ? "" : "s"} · Salvage Appraisal`;
}
