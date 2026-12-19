import { createHash } from "node:crypto";

/**
 * A Salvage report's id, made from its user and the submission id the form
 * sent: the same submission always names the same report, so a retried upload
 * is never a second report. An Incoming Appraisal's report uses the work
 * item's clientSubmissionId, so a lost link can be found again from the work
 * item alone (auctioneerSalvageAppraisalService.ts, repairSalvageLink).
 */
export function salvageReportIdFor(userId: string, clientSubmissionId: string): string {
  return createHash("sha256").update(`salvage:${userId}:${clientSubmissionId}`).digest("hex").slice(0, 24);
}
