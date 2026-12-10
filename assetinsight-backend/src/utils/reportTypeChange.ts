/*
   CHANGE REPORT TYPE (owner, 2026-12-09).

   "If a user accept a job and did asset instead of lot listing … if it varies,
   and only the person can tell": a claimed Auctioneer 2.0 job whose report was
   made as the wrong type can be moved to the other type until its user presses
   Send to Auctioneer (service/auctioneerReportTypeChangeService.ts).

   The new report records the one it replaced; the old one records what
   replaced it, is archived, and leaves the user's report lists and the
   contract's duplicate lot number check. An admin can still find it.
*/

export type ChangeableReportType = "asset" | "lotListing";

/** Set on the report that was set aside. */
export const REPLACED_BY_TYPE_CHANGE_PATH = "report_type_change.replaced_by_report_id";

/** A query condition that leaves out reports a type change set aside. */
export function notReplacedByTypeChange(): Record<string, unknown> {
  return { [REPLACED_BY_TYPE_CHANGE_PATH]: { $exists: false } };
}

export function reportModelForType(type: ChangeableReportType): "AssetReport" | "LotListing" {
  return type === "asset" ? "AssetReport" : "LotListing";
}

export function reportTypeLabel(type: ChangeableReportType): string {
  return type === "asset" ? "Asset report" : "Lot Listing";
}
