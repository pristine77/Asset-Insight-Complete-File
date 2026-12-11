"use client";

/*
   A whole-contract Proposal pushed to several people (owner 2026-12-11).
   Everyone claims their own copy; when they finish they send their report to
   the Originator, the salesperson named on the Proposal, who merges everyone's
   reports into one, gets it approved and sends that one report to Auctioneer
   2.0. "The 'Send to Originator' button will only show when it is
   applicable": the server says when (sharedProposal.canSendToOriginator).
*/

import Link from "next/link";
import { Check, Merge, RotateCcw, Send } from "lucide-react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { ConfirmDialog } from "@/components/forms/ui/FormUI";
import type { AuctioneerIncomingItem } from "@/services/auctioneer";
import styles from "./Incoming.module.css";

const SHORT_DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

function shortDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : SHORT_DATE.format(date);
}

/** The Asset report preview, opened by id (as Reports opens it). */
export function assetPreviewPath(reportId: string) {
  return `/previews?reportId=${encodeURIComponent(reportId)}&reportType=asset`;
}

/** A person's Asset report on a shared Proposal goes through the Originator, never straight to Auctioneer 2.0. */
export function sendsThroughOriginator(item: AuctioneerIncomingItem) {
  return Boolean(
    item.sharedProposal &&
      !item.sharedProposal.originator.isMe &&
      (item.selectedReportType ?? "asset") === "asset"
  );
}

type Props = {
  item: AuctioneerIncomingItem;
  busy: boolean;
  /** A merge just made a report that is still being prepared. */
  preparingReportId?: string | null;
  onSend: () => void;
  onTakeBack: () => void;
  onMerge: () => void;
};

export default function SharedProposalActions({
  item,
  busy,
  preparingReportId,
  onSend,
  onTakeBack,
  onMerge,
}: Props) {
  const [confirming, setConfirming] = useState(false);
  const shared = item.sharedProposal;
  if (!shared) return null;
  const name = shared.originator.name;

  if (!shared.originator.isMe) {
    if (shared.sentToOriginator?.merged === true) {
      // Merged by the Originator: it can no longer be taken back.
      return (
        <div className={styles.sharedProposal} role="status">
          <span>Sent to {name} · merged</span>
        </div>
      );
    }
    if (shared.sentToOriginator) {
      return (
        <div className={styles.sharedProposal} role="status">
          <span>
            Sent to {name} to merge · {shortDate(shared.sentToOriginator.at)}
          </span>
          <button
            className="app-button app-button--secondary"
            disabled={busy}
            onClick={onTakeBack}
          >
            <RotateCcw size={15} aria-hidden />
            Take back
          </button>
        </div>
      );
    }
    if (shared.canSendToOriginator !== true || !item.workItemId) return null;
    const contract = item.contractNo ? `contract ${item.contractNo}` : "this contract";
    return (
      <div className={styles.sharedProposal}>
        <span>
          {name} merges everyone&apos;s reports for this Proposal and sends one
          report to Auctioneer 2.0.
        </span>
        <button
          className="app-button app-button--primary"
          disabled={busy}
          onClick={() => setConfirming(true)}
        >
          <Send size={15} aria-hidden />
          Send to {name}
        </button>
        {confirming && typeof document !== "undefined"
          ? createPortal(
              // Above the contract panel, which covers the page on a narrow screen.
              <div className={styles.dialogLayer}>
                <ConfirmDialog
                  open
                  title={`Send to ${name}?`}
                  description={`${name} merges everyone's reports for ${contract} and sends one report to Auctioneer 2.0. You can take yours back until then.`}
                  confirmLabel="Send"
                  cancelLabel="Cancel"
                  confirmDisabled={busy}
                  onConfirm={() => {
                    setConfirming(false);
                    onSend();
                  }}
                  onCancel={() => setConfirming(false)}
                />
              </div>,
              document.body
            )
          : null}
      </div>
    );
  }

  // The Originator's own row.
  const received = shared.received ?? [];
  const waiting = received.some((entry) => !entry.merged);
  // Merging needs their own work item; one not claimed yet is claimed first.
  const canMerge = Boolean(item.workItemId) || item.status === "available";
  if (!received.length && !preparingReportId) return null;
  const openLink = (reportId: string) => (
    <Link
      href={assetPreviewPath(reportId)}
      className={styles.sharedProposalLink}
      aria-label="Open the merged report"
    >
      Open
    </Link>
  );

  return (
    <div className={styles.sharedProposal}>
      {received.length ? (
        <>
          <span className={styles.sharedProposalTitle}>Sent to you to merge</span>
          <ul className={styles.sharedProposalList} aria-label="Sent to you to merge">
            {received.map((entry) => (
              <li key={entry.workItemId}>
                <span>
                  {entry.fromName} · {shortDate(entry.at)}
                </span>
                {entry.merged ? (
                  <span className={styles.sharedProposalMerged}>
                    <Check size={12} aria-hidden />
                    merged
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {waiting && canMerge ? (
        <button
          className="app-button app-button--primary"
          disabled={busy}
          onClick={onMerge}
        >
          <Merge size={15} aria-hidden />
          {shared.merged ? "Merge again" : "Merge into one report"}
        </button>
      ) : preparingReportId ? (
        <span role="status">
          Merged report is being prepared. {openLink(preparingReportId)}
        </span>
      ) : shared.merged && !waiting ? (
        <span>
          Merged report ready. {openLink(shared.merged.reportId)}
        </span>
      ) : null}
    </div>
  );
}
