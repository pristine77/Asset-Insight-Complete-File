export type AssetWorkflowReminderStage = "approval" | "release";

type ManagerAssignment = { _id?: string; username?: string; companyName?: string; email?: string } | string | null;

export type AssetReportWorkflow = {
  approval_assigned_to?: ManagerAssignment;
  release_assigned_to?: ManagerAssignment;
  approval_manager_id?: string | null;
  release_manager_id?: string | null;
  approval_manager_name?: string | null;
  release_manager_name?: string | null;
  approval_manager_assignment?: "assigned" | "configured" | null;
  release_manager_assignment?: "assigned" | "configured" | null;
  workflow_reminder_stage?: AssetWorkflowReminderStage | null;
};

export type AssetWorkflowReminderTarget = {
  reportId: string;
  reportTitle: string;
  stage: AssetWorkflowReminderStage;
  managerId: string;
  managerName: string;
};

function manager(report: AssetReportWorkflow, stage: AssetWorkflowReminderStage) {
  const assignment = stage === "approval" ? report.approval_assigned_to : report.release_assigned_to;
  const name = stage === "approval" ? report.approval_manager_name : report.release_manager_name;
  const managerId = stage === "approval" ? report.approval_manager_id : report.release_manager_id;
  const id = managerId === undefined ? (typeof assignment === "string" ? assignment : assignment?._id) : managerId;
  const populatedName = typeof assignment === "object" && (assignment?.username || assignment?.companyName || assignment?.email);
  return { id, name: name?.trim() || (populatedName ? populatedName.trim() : "") };
}

export function assetWorkflowManagerLabel(report: AssetReportWorkflow, stage: AssetWorkflowReminderStage) {
  const { id, name } = manager(report, stage);
  return name || (id ? "Name unavailable" : "Unassigned");
}

export function assetWorkflowReminderTarget(report: AssetReportWorkflow, stage: AssetWorkflowReminderStage, reportId: string, reportTitle: string): AssetWorkflowReminderTarget | null {
  if (report.workflow_reminder_stage !== stage) return null;
  const { id, name } = manager(report, stage);
  if (!id || !/^[a-f\d]{24}$/i.test(id) || !name) return null;
  return { reportId, reportTitle, stage, managerId: id, managerName: name };
}
