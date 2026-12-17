import assert from "node:assert/strict";
import test from "node:test";
import { assetWorkflowManagerLabel, assetWorkflowReminderTarget } from "../lib/assetReportWorkflow.ts";
import { readAssetWorkflowReminderRequest } from "../lib/previewResubmitRequest.ts";

const approverId = "a".repeat(24);
const releaseManagerId = "b".repeat(24);
const reportId = "c".repeat(24);
const report = {
  approval_manager_id: approverId,
  approval_manager_name: "Approval User",
  release_manager_id: releaseManagerId,
  release_manager_name: "Release User",
  workflow_reminder_stage: "approval",
};

test("shows both manager names and addresses a reminder only to the manager currently waiting", () => {
  assert.equal(assetWorkflowManagerLabel(report, "approval"), "Approval User");
  assert.equal(assetWorkflowManagerLabel(report, "release"), "Release User");
  assert.deepEqual(assetWorkflowReminderTarget(report, "approval", reportId, "Asset - 123"), {
    reportId, reportTitle: "Asset - 123", stage: "approval", managerId: approverId, managerName: "Approval User",
  });
  assert.equal(assetWorkflowReminderTarget(report, "release", reportId, "Asset - 123"), null);
  assert.equal(assetWorkflowReminderTarget({ ...report, workflow_reminder_stage: "release" }, "release", reportId, "Asset - 123")?.managerId, releaseManagerId);
});

test("never offers a reminder to an unassigned, configured-only or unnamed manager", () => {
  const configuredApprover = { ...report, approval_manager_id: null, approval_manager_assignment: "configured" };
  assert.equal(assetWorkflowManagerLabel(configuredApprover, "approval"), "Approval User");
  assert.equal(assetWorkflowReminderTarget(configuredApprover, "approval", reportId, "Asset - 123"), null);
  const configured = { ...report, release_manager_id: null, release_manager_assignment: "configured", workflow_reminder_stage: "release" };
  assert.equal(assetWorkflowManagerLabel(configured, "release"), "Release User");
  assert.equal(assetWorkflowReminderTarget(configured, "release", reportId, "Asset - 123"), null);
  assert.equal(assetWorkflowManagerLabel({}, "approval"), "Unassigned");
  const missingName = { ...report, approval_manager_name: null };
  assert.equal(assetWorkflowManagerLabel(missingName, "approval"), "Name unavailable");
  assert.equal(assetWorkflowReminderTarget(missingName, "approval", reportId, "Asset - 123"), null);
  assert.equal(assetWorkflowReminderTarget({ ...report, workflow_reminder_stage: null }, "approval", reportId, "Asset - 123"), null);
});

function request(body, headers = {}) {
  return new Request(`https://admin.example.test/api/admin/reports/${reportId}/workflow-reminder`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://admin.example.test", ...headers },
    body: JSON.stringify(body),
  });
}

test("accepts only the stage and the displayed manager's ID", async () => {
  for (const stage of ["approval", "release"]) {
    const body = { stage, expectedManagerId: approverId };
    assert.deepEqual(await readAssetWorkflowReminderRequest(request(body)), body);
  }
  for (const body of [
    { stage: "both", expectedManagerId: approverId },
    { stage: "release", expectedManagerId: "other" },
    { stage: "approval" },
    { stage: "approval", expectedManagerId: approverId, recipient: "custom@example.test" },
  ]) {
    await assert.rejects(readAssetWorkflowReminderRequest(request(body)), { status: 400 });
  }
});

test("keeps the same-origin and bounded JSON requirements for sending reminders", async () => {
  const body = { stage: "approval", expectedManagerId: approverId };
  await assert.rejects(readAssetWorkflowReminderRequest(request(body, { Origin: "https://different.example.test" })), { status: 403 });
  await assert.rejects(readAssetWorkflowReminderRequest(request(body, { "Content-Type": "text/plain" })), { status: 415 });
  await assert.rejects(readAssetWorkflowReminderRequest(request({ ...body, more: "x".repeat(2048) })), { status: 413 });
});
