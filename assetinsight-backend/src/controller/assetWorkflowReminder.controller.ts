import { createHash, randomUUID } from "node:crypto";
import type { Response } from "express";
import { Types } from "mongoose";
import type { AdminAuthRequest } from "../middleware/admin.middleware.js";
import AssetReport from "../models/asset.model.js";
import User from "../models/user.model.js";
import { assetWorkflowReminderStage, hasAssetWorkflowReminderEmail } from "../service/adminAssetWorkflowAssignments.js";
import { canInspectAdminReport } from "../utils/adminReportAccessPolicy.js";
import { notReplacedByTypeChange } from "../utils/reportTypeChange.js";
import { sendTransactionalEmail } from "../utils/sendVerificationEmail.js";

const REMINDER_INTERVAL_MS = 15 * 60 * 1000;
const SEND_LEASE_MS = 60 * 1000;
const REPORT_FIELDS = [
  "user", "status", "release_status", "approval_assigned_to", "release_assigned_to",
  "adminArchivedAt", "is_draft_preview", "report_type_change", "updatedAt", "contract_no",
  "preview_data.contract_no", "preview_files", "files", "job_status", "job_error", "files_generating",
  "files_regenerating", "files_regeneration_pending", "excel_regenerating", "artifact_repair_required",
  "+proposal_valuation_regeneration_claim_token",
  "generation_target_status", "preview_submitted_at", "approval_requested_at", "generation_progress",
  "+workflow_reminders",
].join(" ");

function escapeHtml(value: string) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function retryLater(res: Response, availableAt: number, message: string) {
  const retryAfterSeconds = Math.max(1, Math.ceil((availableAt - Date.now()) / 1000));
  return res.setHeader("Retry-After", String(retryAfterSeconds)).status(429).json({
    code: "WORKFLOW_REMINDER_COOLDOWN", message, retryAfterSeconds,
  });
}

export async function sendAssetWorkflowReminder(req: AdminAuthRequest, res: Response) {
  const { id } = req.params;
  const { stage, expectedManagerId }: { stage?: unknown; expectedManagerId?: unknown } = req.body || {};
  const actorId = req.userId;
  if (typeof id !== "string" || !Types.ObjectId.isValid(id) ||
      (stage !== "approval" && stage !== "release") ||
      typeof expectedManagerId !== "string" || !Types.ObjectId.isValid(expectedManagerId)) {
    return res.status(400).json({ message: "A report, reminder step, and assigned manager are required." });
  }
  if (req.user?.isReviewAccount === true) {
    return res.status(403).json({ message: "This account cannot send workflow reminders." });
  }
  if (!actorId || !Types.ObjectId.isValid(actorId)) {
    return res.status(401).json({ message: "Administrator sign-in is required." });
  }

  const activeReport = { _id: id, adminArchivedAt: null, is_draft_preview: { $ne: true }, ...notReplacedByTypeChange() };
  const assignment = stage === "approval" ? "approval_assigned_to" : "release_assigned_to";
  const reminderPath = `workflow_reminders.${stage}`;
  const expectedManager = new Types.ObjectId(expectedManagerId);
  try {
    const report = await AssetReport.findOne(activeReport).select(REPORT_FIELDS).lean();
    if (!report) return res.status(404).json({ message: "Asset report not found." });
    if (req.user?.role !== "superadmin" && !canInspectAdminReport(report, actorId)) {
      return res.status(403).json({ message: "You do not have access to this report." });
    }
    if (assetWorkflowReminderStage(report) !== stage || String(report[assignment]) !== String(expectedManager)) {
      return res.status(409).json({ message: "The report’s status or manager changed. Refresh the list before sending a reminder." });
    }

    const [manager, owner] = await Promise.all([
      User.findOne({ _id: expectedManager, isBlocked: { $ne: true }, isReviewAccount: { $ne: true } })
        .select("username email").lean(),
      User.exists({ _id: report.user, isReviewAccount: { $ne: true } }),
    ]);
    if (!owner || !hasAssetWorkflowReminderEmail(manager?.email)) {
      return res.status(409).json({ message: "The assigned manager cannot receive an email reminder." });
    }
    const email = manager.email.trim();
    const queue = stage === "approval" ? "approvals" : "releases";
    const webUrl = (process.env.WEB_APP_URL || process.env.CLIENT_URL || "https://app.assetinsightvaluator.com").replace(/\/+$/, "");
    const contract = String(report.preview_data?.contract_no || report.contract_no || "").trim();
    const reportLabel = contract ? `Asset report for contract ${escapeHtml(contract)}` : "An Asset report";
    const emailPayload = {
      to: email,
      subject: `Asset Insight ${stage} reminder`,
      htmlContent: `<p>${reportLabel} is waiting for your ${stage}.</p><p><a href="${escapeHtml(`${webUrl}/${queue}`)}">Open ${queue} in Asset Insight</a></p>`,
    };
    const payloadHash = createHash("sha256").update(JSON.stringify(emailPayload)).digest("hex");

    const now = new Date();
    const last = report.workflow_reminders?.[stage];
    const sameRecipient = last && String(last.recipient) === String(expectedManager);
    const lastSent = sameRecipient && last.sentAt?.getTime();
    if (lastSent && lastSent + REMINDER_INTERVAL_MS > now.getTime()) {
      return retryLater(res, lastSent + REMINDER_INTERVAL_MS, "A reminder was already sent in the last 15 minutes.");
    }
    const lastAttempt = sameRecipient && last.attemptedAt?.getTime();
    if (lastAttempt && !last.sentAt && lastAttempt + SEND_LEASE_MS > now.getTime()) {
      return retryLater(res, lastAttempt + SEND_LEASE_MS, "A reminder was requested recently. Please try again shortly.");
    }

    // Reuse the provider key when retrying an unconfirmed delivery. The CAS
    // also protects an existing receipt from simultaneous clicks by two admins.
    const requestedAt = last?.requestedAt?.getTime() ?? 0;
    const reuseClaim = sameRecipient && last.token && !last.sentAt && requestedAt + REMINDER_INTERVAL_MS > now.getTime();
    if (reuseClaim && last.payloadHash !== payloadHash) {
      return retryLater(res, requestedAt + REMINDER_INTERVAL_MS, "A previous email could not be confirmed and its details changed. Please try again later.");
    }
    const token = reuseClaim ? last.token : randomUUID();
    const receipt = { recipient: expectedManager, token, payloadHash, requestedAt: reuseClaim ? last.requestedAt : now, attemptedAt: now };
    const reserved = await AssetReport.updateOne({
      ...activeReport,
      user: report.user,
      status: report.status,
      ...(stage === "release" ? { release_status: "pending_release" } : {}),
      [assignment]: expectedManager,
      updatedAt: report.updatedAt ?? null,
      [`${reminderPath}.token`]: last?.token ?? null,
      [`${reminderPath}.attemptedAt`]: last?.attemptedAt ?? null,
      [`${reminderPath}.sentAt`]: last?.sentAt ?? null,
    }, { $set: { [reminderPath]: receipt } }, { timestamps: false });
    if (!reserved.matchedCount) {
      return res.status(409).json({ message: "The report changed or another administrator requested a reminder. Refresh the list to check its status." });
    }

    const providerId = await sendTransactionalEmail({
      ...emailPayload,
      idempotencyKey: `asset-workflow-reminder/${token}`,
    });
    if (!providerId) {
      return res.status(502).json({ message: "The email provider did not confirm delivery. Try again in a minute." });
    }
    await AssetReport.updateOne({ _id: report._id, [`${reminderPath}.token`]: token }, {
      $set: { [`${reminderPath}.sentAt`]: new Date(), [`${reminderPath}.sentBy`]: new Types.ObjectId(actorId) },
    }, { timestamps: false }).catch(() => {
      console.error("Asset workflow reminder receipt could not be recorded", { reportId: id, stage });
    });
    return res.json({ sent: true, message: `Reminder emailed to ${manager?.username?.trim() || email}.` });
  } catch (error) {
    console.error("Asset workflow reminder request failed", { reportId: id, stage, error: error instanceof Error ? error.name : "UnknownError" });
    return res.status(503).json({ message: "The email reminder could not be confirmed. Try again in a minute." });
  }
}
