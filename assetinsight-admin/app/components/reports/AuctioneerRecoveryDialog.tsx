"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Box, Button, Checkbox, CircularProgress, Dialog, DialogActions, DialogContent,
  DialogTitle, FormControlLabel, MenuItem, Stack, TextField, Typography,
} from "@mui/material";
import {
  destinationNames, isAuctioneerMatch, type AuctioneerMatch, type AuctioneerTarget,
} from "@/lib/auctioneerRecovery";

type Destination = keyof typeof destinationNames;
type RequestBody =
  | { action: "check" }
  | { action: "reconnect"; revision: string }
  | { action: "send"; revision: string; destination: Destination; opTaskDescription?: string };

const loading = { check: "Checking the assignment…", reconnect: "Reconnecting…", send: "Requesting transfer…" };
const stateLabel = {
  available: "Matching assignment found", connected: "Connected to Auctioneer",
  queued: "Transfer queued", sending: "Transfer in progress", sent: "Sent to Auctioneer", blocked: "Review required",
};

export function AuctioneerRecoveryDialog({ target, onClose }: { target: AuctioneerTarget; onClose: () => void }) {
  const [match, setMatch] = useState<AuctioneerMatch | null>(null);
  const [busy, setBusy] = useState<RequestBody["action"] | null>("check");
  const [error, setError] = useState("");
  const [destination, setDestination] = useState<Destination>("LottingBoard");
  const [note, setNote] = useState("");
  const [review, setReview] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef<AbortController | null>(null);

  const run = useCallback(async (body: RequestBody) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 45_000);
    setBusy(body.action);
    setReview(false);
    if (body.action === "check") {
      setDestination("LottingBoard");
      setNote("");
    }
    setError("");
    setMatch(null);
    try {
      const response = await fetch(`/api/admin/reports/${target.id}/auctioneer-recovery`, {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reportType: target.reportType, ...body }), signal: controller.signal,
      });
      const payload = await response.json();
      if (active.current !== controller) return;
      if (response.status === 401) {
        setError("Your session expired. Sign in again and check the assignment before continuing.");
      } else if (!response.ok || payload?.success !== true || !isAuctioneerMatch(payload.data, target)) {
        setError(typeof payload?.message === "string" && payload.message
          ? payload.message : "Could not confirm the assignment. Check its current status before continuing.");
      } else {
        setMatch(payload.data);
      }
    } catch {
      if (active.current === controller) setError("The response was interrupted. Check the current status before continuing.");
    } finally {
      window.clearTimeout(timeout);
      if (active.current === controller) {
        active.current = null;
        setBusy(null);
      }
    }
  }, [target]);

  useEffect(() => {
    void run({ action: "check" });
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [run]);

  const close = () => {
    if (busy !== "send" && busy !== "reconnect") onClose();
  };
  const needsNote = destination === "OpToDoBoard";
  const connected = match?.state === "connected";
  const available = match?.state === "available";
  const blocked = match?.state === "blocked";

  return (
    <Dialog open fullWidth maxWidth="xs" onClose={close} aria-labelledby="auctioneer-match-title"
      slotProps={{ paper: { sx: { m: { xs: 1.5, sm: 4 }, width: { xs: "calc(100% - 24px)", sm: "100%" } } } }}>
      <DialogTitle id="auctioneer-match-title">
        {review ? "Confirm transfer" : "Auctioneer"} · Contract {target.contractNo}
      </DialogTitle>
      <DialogContent dividers sx={{ overflowWrap: "anywhere" }}>
        <Stack spacing={2}>
          {busy ? (
            <Stack direction="row" alignItems="center" gap={1} role="status">
              <CircularProgress size={16} />{loading[busy]}
            </Stack>
          ) : null}
          {error && <Alert severity="error">{error}</Alert>}
          {match && (
            <>
              <Alert severity={blocked ? "warning" : connected || match.state === "sent" ? "success" : "info"}>
                <strong>{stateLabel[match.state]}</strong>
                {match.message && <div>{match.message}</div>}
              </Alert>
              {!blocked && (
                <Box>
                  <Typography variant="subtitle2" fontWeight={700}>{match.title}</Typography>
                  <Typography variant="body2" color="text.secondary">VIN or serial · {match.serial} · {match.photoCount} photos</Typography>
                  <Box sx={{ mt: 1.5, border: 1, borderColor: "divider", borderRadius: 1, display: "grid", gridTemplateColumns: "1fr 1fr" }}>
                    {["Report lot", "Auctioneer lot"].map((label, i) => (
                      <Box key={label} sx={{ px: 1.5, py: 1, borderLeft: i, borderColor: "divider" }}>
                        <Typography variant="caption" color="text.secondary">{label}</Typography>
                        <Typography fontWeight={700}>{(i ? match.auctioneerLot : match.reportLot) || "—"}</Typography>
                      </Box>
                    ))}
                  </Box>
                </Box>
              )}
              {available && (
                <Typography variant="body2">
                  Reconnect this report to the existing assignment? Both lot numbers stay the same. You can review and send separately.
                </Typography>
              )}
              {connected && !review && (
                <>
                  <TextField select label="Destination" size="small" value={destination}
                    onChange={event => setDestination(event.target.value as Destination)}>
                    {Object.entries(destinationNames).map(([value, label]) => <MenuItem key={value} value={value}>{label}</MenuItem>)}
                  </TextField>
                  {needsNote && (
                    <TextField label="Operations note" required multiline minRows={2} maxRows={5}
                      value={note} onChange={event => setNote(event.target.value)} slotProps={{ htmlInput: { maxLength: 2000 } }} />
                  )}
                </>
              )}
              {connected && review && (
                <Box>
                  <Typography variant="body2">
                    Send this condition report and photos to the <strong>{destinationNames[destination]}</strong> in Auctioneer?
                    Lot {match.auctioneerLot} will keep its number and the contract will stay open.
                  </Typography>
                  {needsNote && <Typography variant="body2" sx={{ mt: 1, whiteSpace: "pre-wrap" }}><strong>Operations note</strong><br />{note.trim()}</Typography>}
                  <FormControlLabel sx={{ mt: 1, mr: 0 }} control={<Checkbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />}
                    label="I checked the lot and destination." />
                </Box>
              )}
            </>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ flexWrap: "wrap", gap: 1 }} disableSpacing>
        <Button disabled={busy === "reconnect" || busy === "send"} onClick={review ? () => setReview(false) : close}>
          {review ? "Back" : "Close"}
        </Button>
        {available && <Button variant="contained" onClick={() => void run({ action: "reconnect", revision: match.revision })}>Reconnect</Button>}
        {connected && !review && (
          <Button variant="contained" disabled={needsNote && !note.trim()} onClick={() => { setConfirmed(false); setReview(true); }}>Review transfer</Button>
        )}
        {connected && review && (
          <Button variant="contained" disabled={!confirmed} onClick={() => void run({
            action: "send", revision: match.revision, destination, ...(needsNote ? { opTaskDescription: note.trim() } : {}),
          })}>Send to Auctioneer</Button>
        )}
        {!busy && !available && !connected && match?.state !== "sent" && (
          <Button variant="outlined" onClick={() => void run({ action: "check" })}>Check status</Button>
        )}
      </DialogActions>
    </Dialog>
  );
}
