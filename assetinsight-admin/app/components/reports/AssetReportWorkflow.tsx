"use client";

import { useRef, useState } from "react";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from "@mui/material";
import { assetWorkflowManagerLabel, type AssetReportWorkflow, type AssetWorkflowReminderTarget } from "@/lib/assetReportWorkflow";

export function AssetReportManagers({ report }: { report: AssetReportWorkflow }) {
  if (report.approval_manager_name === undefined && report.release_manager_name === undefined) return null;

  return (
    <Box component="dl" sx={{ m: 0, display: "grid", gap: 0.35, textAlign: "left", fontSize: "0.75rem", lineHeight: 1.35 }}>
      <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 0.5 }}>
        <Box component="dt" sx={{ color: "text.secondary", fontWeight: 600 }}>Approval manager</Box>
        <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: "anywhere" }}>
          {assetWorkflowManagerLabel(report, "approval")}
          {report.approval_manager_assignment === "configured" ? <Box component="span" sx={{ color: "text.secondary" }}> (configured)</Box> : null}
        </Box>
      </Box>
      <Box sx={{ display: "flex", flexWrap: "wrap", columnGap: 0.5 }}>
        <Box component="dt" sx={{ color: "text.secondary", fontWeight: 600 }}>Release manager</Box>
        <Box component="dd" sx={{ m: 0, minWidth: 0, overflowWrap: "anywhere" }}>
          {assetWorkflowManagerLabel(report, "release")}
          {report.release_manager_assignment === "configured" ? <Box component="span" sx={{ color: "text.secondary" }}> (configured)</Box> : null}
        </Box>
      </Box>
    </Box>
  );
}

export function AssetWorkflowReminderDialog({ target, onClose, onSent }: {
  target: AssetWorkflowReminderTarget;
  onClose: () => void;
  onSent: (message: string) => void;
}) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const sendingRef = useRef(false);

  function close() {
    if (!sendingRef.current) onClose();
  }

  async function send() {
    if (sendingRef.current || error) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const response = await fetch(`/api/admin/reports/${encodeURIComponent(target.reportId)}/workflow-reminder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage: target.stage, expectedManagerId: target.managerId }),
      });
      const payload = await response.json().catch(() => null) as { sent?: boolean; message?: string } | null;
      if (!response.ok || payload?.sent !== true) {
        setError(payload?.message || "Reminder delivery could not be confirmed. Refresh the report before trying again.");
        return;
      }
      onSent(payload.message || "Reminder sent.");
    } catch {
      setError("Reminder delivery could not be confirmed. Refresh the report before trying again.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  return (
    <Dialog open onClose={close} fullWidth maxWidth="xs" aria-labelledby="asset-workflow-reminder-title">
      <DialogTitle id="asset-workflow-reminder-title">Send {target.stage} reminder</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
          Send an email reminder to <strong>{target.managerName}</strong> for <strong>{target.reportTitle}</strong>.
        </Typography>
        {error ? <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} autoFocus disabled={sending}>{error ? "Close" : "Cancel"}</Button>
        <Button variant="contained" onClick={() => void send()} disabled={sending || Boolean(error)}>
          {sending ? "Sending…" : "Send reminder"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
