import User from "../models/user.model.js";
import { resolveReportGenerationStateForProfile } from "../utils/reportFileState.js";
import { canProcessAssignedApproval, getUserIdFromReportUser } from "./approvalAssignmentService.js";

export type AssetWorkflowReminderStage = "approval" | "release";

export type AdminAssetWorkflowAssignment = {
  approval_manager_id: string | null;
  approval_manager_name: string | null;
  approval_manager_assignment: "assigned" | "configured" | null;
  release_manager_id: string | null;
  release_manager_name: string | null;
  release_manager_assignment: "assigned" | "configured" | null;
  workflow_reminder_stage: AssetWorkflowReminderStage | null;
};

export function assetWorkflowReminderStage(report: any): AssetWorkflowReminderStage | null {
  if (
    report.adminArchivedAt || report.is_draft_preview ||
    report.report_type_change?.replaced_by_report_id ||
    report.files_generating || report.files_regenerating ||
    report.files_regeneration_pending || report.excel_regenerating ||
    report.proposal_valuation_regeneration_claim_token
  ) return null;

  const { workflow_stage } = resolveReportGenerationStateForProfile(
    "asset", report, report.preview_files, report.files,
  );
  if (workflow_stage === "awaiting_approval") return "approval";
  if (workflow_stage === "awaiting_release") return "release";
  return null;
}

export function hasAssetWorkflowReminderEmail(value: unknown): value is string {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function idString(value: unknown): string | null {
  return getUserIdFromReportUser(value)?.toString() ?? null;
}

function managerName(manager: { username?: string | null; companyName?: string | null } | undefined) {
  return manager?.username?.trim() || manager?.companyName?.trim() || null;
}

export async function loadAdminAssetWorkflowAssignments(
  reports: any[], admin: any, { includePreviewConfiguration = false } = {},
): Promise<Map<string, AdminAssetWorkflowAssignment>> {
  if (admin?.role !== "admin" && admin?.role !== "superadmin") return new Map();

  const ownerIds = new Set(reports.map(report => idString(report.user)).filter(Boolean));
  const owners = ownerIds.size
    ? await User.find({ _id: { $in: [...ownerIds] } }).select("reportApprover releaseManager isReviewAccount").lean()
    : [];
  const ownersById = new Map(owners.map(owner => [String(owner._id), owner]));

  const assignments = reports.map(report => {
    const owner = ownersById.get(idString(report.user) || "");
    const approvalId = idString(report.approval_assigned_to);
    const releaseId = idString(report.release_assigned_to);
    const previewConfiguration = includePreviewConfiguration &&
      ["processing", "preview", "declined", "error"].includes(report.status) && owner?.isReviewAccount !== true;
    const configuredApprovalId = !approvalId && previewConfiguration ? idString(owner?.reportApprover) : null;
    const configuredReleaseId = !releaseId && (previewConfiguration || report.status === "pending_approval") && owner?.isReviewAccount !== true
      ? idString(owner?.releaseManager)
      : null;
    return { report, owner, approvalId, releaseId, configuredApprovalId, configuredReleaseId };
  });
  const managerIds = new Set(assignments.flatMap(row => [row.approvalId, row.releaseId, row.configuredApprovalId, row.configuredReleaseId]).filter(Boolean));
  const managers = managerIds.size
    ? await User.find({ _id: { $in: [...managerIds] }, isBlocked: { $ne: true }, isReviewAccount: { $ne: true } })
        .select("username companyName email").lean()
    : [];
  const managersById = new Map(managers.map(manager => [String(manager._id), manager]));

  return new Map(assignments.map(({ report, owner, approvalId, releaseId, configuredApprovalId, configuredReleaseId }) => {
    const approvalManager = managersById.get(approvalId || configuredApprovalId || "");
    const releaseManager = managersById.get(releaseId || configuredReleaseId || "");
    const stage = assetWorkflowReminderStage(report);
    const recipient = stage === "approval" && approvalId && canProcessAssignedApproval(report, admin)
      ? approvalManager
      : stage === "release" && releaseId ? releaseManager : undefined;
    const canRemind = owner && owner.isReviewAccount !== true && admin?.isReviewAccount !== true
      && hasAssetWorkflowReminderEmail(recipient?.email);

    return [String(report._id), {
      approval_manager_id: approvalId,
      approval_manager_name: managerName(approvalManager),
      approval_manager_assignment: approvalId ? "assigned" as const : approvalManager ? "configured" as const : null,
      release_manager_id: releaseId,
      release_manager_name: managerName(releaseManager),
      release_manager_assignment: releaseId ? "assigned" as const : releaseManager ? "configured" as const : null,
      workflow_reminder_stage: canRemind ? stage : null,
    }] as const;
  }));
}
