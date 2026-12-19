/*
   THE APPRAISAL REPORT PDF LIMIT (owner 2026-12-19: "raise it to 50mb").

   Auctioneer 2.0 files a returned Appraisal report PDF only up to its own
   limit, 25 MB on 2026-12-19: its POST /salvage-appraisals/:contractId/report-pdf
   uses MAX_CONDITION_REPORT_PDF_BYTES (server/assetInsightConditionReportPdf.ts).
   A bigger PDF is refused there, so this side follows the setting
   AUCTIONEER_REPORT_PDF_MAX_MB: 25 when unset, at most 50. Set it to 50 once
   Auctioneer 2.0 takes 50 MB; Send then takes PDFs up to 50 MB and Salvage
   PDFs keep more photo detail (salvageImagePreparation.ts).

   Read when used, not when the file loads, so the server's settings are in.
*/
const DEFAULT_MB = 25;
const MOST_MB = 50;
const LEAST_MB = 10;

/** The limit in MB: the setting when it is a number from 10 to 50, else 25. */
export function auctioneerReportPdfMaxMb(value: unknown = process.env.AUCTIONEER_REPORT_PDF_MAX_MB): number {
  const text = typeof value === "string" ? value.trim() : value;
  const mb = text === "" || text === undefined || text === null ? Number.NaN : Number(text);
  return Number.isFinite(mb) && mb >= LEAST_MB && mb <= MOST_MB ? Math.floor(mb) : DEFAULT_MB;
}

/** The limit in bytes. */
export function auctioneerReportPdfMaxBytes(value?: unknown): number {
  return (value === undefined ? auctioneerReportPdfMaxMb() : auctioneerReportPdfMaxMb(value)) * 1024 * 1024;
}
