"use client";

/*
   THE SALVAGE FORM FOR A SALVAGE APPRAISAL FROM AUCTIONEER 2.0 (owner 2026-12-03).

   Staff push a Salvage Appraisal to one Asset Insight user, who claims it in
   Incoming; "it will always default the option report in asset insight to
   Salvage". Incoming hands the claimed work item here, and the existing Salvage
   form opens filled from the contract. Its approved PDF "comes back to the
   contract as others": the server sends it once the report is approved.

   The handoff is single-use, as for the asset and lot listing workspaces. Opened
   without one (a reload, a bookmark), this page says to open the contract from
   Incoming rather than show a Salvage form that would never reach Auctioneer.
*/
import dynamic from "next/dynamic";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Loading from "@/components/common/Loading";
import { useAuthContext } from "@/context/AuthContext";
import { captureAuthSession } from "@/lib/auth-storage";
import { consumeReportFormHandoff, type ReportFormHandoff } from "@/services/reportFormNavigation";
import { salvageStatusPath } from "@/services/salvage";
import { primaryButtonClass } from "./ui/FormUI";
import styles from "./ReportFormPage.module.css";

const SalvageForm = dynamic(() => import("@/components/forms/SalvageForm"), {
  ssr: false,
  loading: () => <Loading message="Loading salvage workspace…" />,
});

export default function SalvageFormPage() {
  const router = useRouter();
  const { user, loading } = useAuthContext();
  const ownerId = user?._id || user?.id;
  const sessionRevision = captureAuthSession().revision;
  const [handoff, setHandoff] = useState<ReportFormHandoff | null | undefined>();
  const [submitting, setSubmitting] = useState(false);
  const [dirty, setDirty] = useState(false);
  const consumedRef = useRef(false);

  useEffect(() => {
    // Consuming removes the handoff; Strict Mode replays effects in development.
    if (consumedRef.current || loading) return;
    consumedRef.current = true;
    setHandoff(consumeReportFormHandoff("salvage"));
  }, [loading]);

  const setup = ownerId && handoff?.ownerId === ownerId && handoff.sessionRevision === sessionRevision
    ? handoff.auctioneer : null;
  const salvageAppraisal = setup?.kind === "salvageAppraisal" && setup.reportType === "salvage" &&
    setup.workItemId && setup.clientSubmissionId && setup.salvageAppraisal ? setup : null;
  const contractNo = salvageAppraisal?.salvageAppraisal?.contractNumber || salvageAppraisal?.contract.contractNo;
  const leaveForm = () => {
    if (salvageAppraisal && submitting) return;
    if (salvageAppraisal && dirty && !window.confirm("Leave this report and discard your unsaved changes and photos?")) return;
    router.push("/incoming");
  };

  if (handoff === undefined) {
    return (
      <div className={styles.loading}>
        <Loading message="Opening salvage report…" />
      </div>
    );
  }

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <div className={styles.headingGroup}>
          <p className={styles.eyebrow}>Report workspace</p>
          <h1 className={styles.title}>Salvage Report</h1>
          <p className={styles.description}>
            {contractNo
              ? `Salvage Appraisal ${contractNo} from Auctioneer 2.0. Add the claim details and photos, then create the report.`
              : "Complete details, add photos, and create the report when ready."}
          </p>
        </div>
        <div className={styles.actions}>
          <button
            type="button"
            className={styles.backButton}
            onClick={leaveForm}
            disabled={Boolean(salvageAppraisal) && submitting}
            aria-label="Back to Incoming"
          >
            <ArrowLeft size={17} aria-hidden />
            <span className={styles.backLabel}>Back to Incoming</span>
          </button>
        </div>
      </header>

      <section className={styles.body} aria-label="Salvage Report form">
        {!salvageAppraisal ? (
          <div className={styles.continuation}>
            <h2>Open this Salvage Appraisal from Incoming</h2>
            <p role="alert">
              This page opens a Salvage Appraisal claimed in Incoming, so its report goes back to the contract in Auctioneer 2.0.
            </p>
            <div className={styles.continuationActions}>
              <Link className={primaryButtonClass} href="/incoming">Open Incoming</Link>
            </div>
          </div>
        ) : salvageAppraisal.reportId ? (
          <div className={styles.continuation}>
            <h2>This Salvage Appraisal already has a report</h2>
            <p role="status">Follow its progress there. It goes back to Auctioneer 2.0 once it is approved.</p>
            <div className={styles.continuationActions}>
              <Link className={primaryButtonClass} href={salvageStatusPath(salvageAppraisal.reportId)}>Open the Salvage report</Link>
            </div>
          </div>
        ) : (
          <SalvageForm
            key={salvageAppraisal.workItemId}
            auctioneer={salvageAppraisal}
            onCancel={leaveForm}
            onDirtyChange={setDirty}
            onSubmittingChange={setSubmitting}
            onReportAccepted={(reportId) => router.push(salvageStatusPath(reportId))}
          />
        )}
      </section>
    </main>
  );
}
