import sharp from "sharp";

const DOCUMENT_IMAGE_BUDGET = 256 * 1024 * 1024;
const MAX_EMBEDDED_IMAGE_BYTES = 48 * 1024;
const MAX_INPUT_PIXELS = 80_000_000;

export type ReportDocumentImageBudget = {
  maxEdge: number;
  maxImageBytes: number;
};

export function isLargeMergedReport(report: any): boolean {
  return report?.is_merged_report === true &&
    (report.imageUrls?.length >= 10_000 || report.lots?.length >= 1_000);
}

export function reportDocumentImageBudget(
  occurrences: number,
  maxEdge = 640,
  maxBytes = DOCUMENT_IMAGE_BUDGET
): ReportDocumentImageBudget {
  return {
    maxEdge,
    maxImageBytes: Math.min(MAX_EMBEDDED_IMAGE_BYTES, Math.floor(maxBytes / Math.max(1, occurrences))),
  };
}

/** Prepare only the embedded rendition. Original archive bytes are independent. */
export async function prepareBoundedReportJpeg(
  input: Buffer,
  budget: ReportDocumentImageBudget,
  quality = 76
): Promise<Buffer> {
  const bounded = await sharp(input, { failOn: "none", limitInputPixels: MAX_INPUT_PIXELS })
    .rotate()
    .flatten({ background: "#ffffff" })
    .resize({ width: budget.maxEdge, height: budget.maxEdge, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true })
    .toBuffer();
  if (bounded.length <= budget.maxImageBytes) return bounded;

  let edge = budget.maxEdge;
  let smaller = bounded;
  while (edge > 1 && smaller.length > budget.maxImageBytes) {
    // Reduce linear dimensions by the square-root of the required area cut.
    // Apply a margin and make progress even on a dense or very small image.
    const scale = Math.min(0.8, Math.sqrt(budget.maxImageBytes / smaller.length) * 0.9);
    edge = Math.max(1, Math.floor(edge * scale));
    smaller = await sharp(bounded)
      .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: Math.min(quality, 65), mozjpeg: true })
      .toBuffer();
  }
  if (smaller.length > budget.maxImageBytes) throw new Error("Report document image budget exceeded.");
  return smaller;
}
