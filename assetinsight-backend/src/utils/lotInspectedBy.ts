/**
 * The inspector's name that a merge of two or more people's Asset reports
 * saved on each lot (assetReportMergeService.ts, A MERGED REPORT KEEPS EACH
 * INSPECTOR'S LOTS TOGETHER, owner 2026-12-18). Empty on every other report,
 * so the website shows "Inspected by" only on such merges.
 */
export function lotInspectedBy(lot: any): string {
  return String(lot?.merge_inspected_by ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
}
