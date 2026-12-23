"use client";

import { cloneElement, isValidElement, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuthContext } from "@/context/AuthContext";
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/auth-storage";
import { SalvageService, SALVAGE_INSPECTION_CHOICES, SALVAGE_MAX_IMAGES, SALVAGE_NOT_INSPECTED, SALVAGE_NOT_INSPECTED_NOTE, salvagePhotoError, type SalvageDetails, type SalvageAssessmentInputs } from "@/services/salvage";
import { X, Upload, Camera, Download, LoaderCircle, CheckCircle2, Check, FileText, MapPin, MessageSquare, Users } from "lucide-react";
import { toast } from "@/components/ui/toast";
import SalvageThumbnail from "./salvage/SalvageThumbnail";
import SalvageCamera from "./salvage/SalvageCamera";
import ImageAnnotatorModal, { type AnnotatorAction, type DamageLoop } from "./salvage/ImageAnnotatorModal";
import { salvageSystemText } from "@/lib/salvagePresentation";
import { SALVAGE_RECOMMENDED_NOTE, salvageBoxEmpty } from "@/lib/salvageRecommendedFields";
import CollapsibleSection from "./real-estate/CollapsibleSection";
import { FIELD_CLASS } from "./real-estate/Field";
import SalvageUnitsEditor, { newSalvageUnitDraft, salvageUnitPayload, type SalvageUnitDraft } from "./salvage/SalvageUnitsEditor";
import { ClipboardList, Layers } from "lucide-react";
import type { AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { auctioneerSalvagePrefill, SALVAGE_REPORT_MAX_UNITS } from "./salvage/auctioneerSalvagePrefill";
import { salvageLabelMark } from "./salvage/salvageFieldMarks";

type UnitOneField = readonly [keyof SalvageDetails, string, string];

/* Unit 1's details as the company's appraisal reports print them (owner, 2026-11-01). */
const UNIT_ONE_FIELDS = [
  ["unit_label", "Unit name", "Heavy Truck #807"], ["licence_plate", "Licence plate", ""], ["limit_of_insurance", "Limit of insurance", "$85,240.00"],
  ["coverage", "Coverage", "Collision"], ["deductible", "Deductible", "$1,000.00"], ["hours", "Hour / kilometre reading", ""],
] as const satisfies readonly UnitOneField[];

/*
   Unit 1's identity, shown only on a Salvage Appraisal from Auctioneer 2.0
   (owner 2026-12-03): its first Schedule A item names them, so they are
   filled in and can be corrected, and the analysis takes them as supplied
   facts. Every other Salvage report reads them from the photos, as before.
*/
const UNIT_ONE_IDENTITY_FIELDS = [
  ["item_type", "Type", ""], ["year", "Year", ""], ["make", "Make", ""], ["item_model", "Model", ""], ["vin", "VIN / serial number", ""],
] as const satisfies readonly UnitOneField[];

type Props = {
  onSuccess?: (message?: string) => void;
  onCancel?: () => void;
  onSubmittingChange?: (submitting: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onReportAccepted?: (reportId: string) => void;
  /**
   * The Incoming work item of a Salvage Appraisal pushed from Auctioneer 2.0
   * (owner 2026-12-03). The form starts from the contract, submits under the
   * work item's own submission id (one report per work item, so a retried
   * upload is the same report) and names the work item, so the approved PDF
   * goes back to the contract.
   */
  auctioneer?: AuctioneerWorkItemSetup;
};

const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"] as const;
const ASSESSMENT_CONTEXT_FIELDS = [
  { key: "market", label: "City / local market", type: "text" },
  { key: "effectiveDate", label: "Effective valuation date", type: "date" },
  { key: "lossType", label: "Type / cause of loss", type: "text" },
  { key: "documentedBrand", label: "Documented vehicle brand", type: "text" },
] as const;
const initialAssessment = (): Partial<SalvageAssessmentInputs> => ({ province: null, market: null,
  effectiveDate: isoDate(new Date()), lossType: null, documentedBrand: null, brandProvince: null,
  condition: null, damageDescription: null, currency: "CAD" });

/**
 * A photo drawn on in the editor: the clean photo, what was drawn (to reopen it
 * editable), its damage loops (sent with the report) and the marked copy shown
 * as its thumbnail. The upload itself carries no loops; the server draws them.
 */
type PhotoEdit = { original: File; actions: AnnotatorAction[]; damageLoops: DamageLoop[]; displayFile: File };

/*
   One labelled field: the label and its control are siblings in their own
   wrapper, the label naming the control (htmlFor), in the app's field style.
*/
/*
  The boxes the server needs to create the report (owner, 2026-12-05: "any
  text box needed to prepare a report with no error is mandatory"). They
  carry a red mark, and an empty one says "Required" after a Create Report
  that was stopped for it. Every other box can be left blank: the report
  prints N/A, "Not established" or leaves the line out.
*/
const REQUIRED_FIELDS: readonly (readonly [keyof SalvageDetails, string, string])[] = [
  ["file_number", "File Number", "salvage-file-number"],
  ["claim_number", "Claim Number", "salvage-claim-number"],
  ["policy_number", "Policy Number", "salvage-policy-number"],
  ["report_date", "Report Date", "salvage-report-date"],
  ["date_received", "Date Received", "salvage-date-received"],
  ["next_report_due", "Next Report Due", "salvage-next-report-due"],
  ["appraiser_name", "Appraiser Name", "salvage-appraiser-name"],
  ["appraiser_phone", "Appraiser Phone", "salvage-appraiser-phone"],
  ["appraiser_email", "Appraiser Email", "salvage-appraiser-email"],
  ["adjuster_name", "Adjuster Name", "salvage-adjuster-name"],
  ["insured_name", "Insured Name", "salvage-insured-name"],
  ["company_name", "Company Name", "salvage-company-name"],
  ["company_address", "Company Address", "salvage-company-address"],
  ["appraiser_comments", "Appraiser Comments", "salvage-appraiser-comments"],
];
const REQUIRED_IDS = new Set(REQUIRED_FIELDS.map(([, , id]) => id));

/*
  The boxes a good report needs (owner 2026-12-19, lib/salvageRecommendedFields.ts):
  unit 1's year, make, model and VIN (when the form shows them), the hour / km
  reading, the market province and city, the type of loss and the damage
  seen. Each is marked "Recommended" while empty and never stops Create Report.
*/
const RECOMMENDED_KEYS = new Set<string>(["year", "make", "item_model", "vin", "hours", "province", "market", "lossType", "damageDescription"]);

/** Every box carries a mark (owner 2026-12-19: "mark every box"): red *, Recommended or Optional (salvage/salvageFieldMarks.ts). */
function SalvageField({ id, label, span, children, missing = false, recommended: recommendedKind = false, empty = false, fixed = false }: {
  id: string; label: string; span?: "full"; children: React.ReactNode; missing?: boolean;
  /** A box a good report needs: amber with a note while `empty`, quiet once filled. */
  recommended?: boolean; empty?: boolean;
  /** A box the appraiser cannot type in (the CAD currency) carries no mark. */
  fixed?: boolean;
}) {
  const required = REQUIRED_IDS.has(id);
  const recommended = recommendedKind && empty;
  const describedBy = [missing ? `${id}-required` : "", recommended ? `${id}-recommended` : ""].filter(Boolean).join(" ") || undefined;
  const control = (required || recommended) && isValidElement<Record<string, unknown>>(children)
    ? cloneElement(children, { ...(required ? { "aria-required": true, "aria-invalid": missing || undefined } : {}), "aria-describedby": describedBy })
    : children;
  return (
    <div className={`grid min-w-0 content-start gap-1.5 ${span === "full" ? "col-span-full" : ""}`}>
      {/* The red mark and the tags are drawn by CSS; the box itself tells screen readers. */}
      <label htmlFor={id} className={`text-[13px] font-semibold text-[var(--app-text)] ${salvageLabelMark({ required, recommended: recommendedKind, empty, fixed })}`}>
        {label}
      </label>
      {control}
      {missing ? <p id={`${id}-required`} className="text-xs font-semibold text-[var(--app-danger)]">Required</p> : null}
      {recommended ? <p id={`${id}-recommended`} className="text-xs text-[var(--app-text-muted)]">{SALVAGE_RECOMMENDED_NOTE}</p> : null}
    </div>
  );
}

export default function SalvageForm({ onSuccess, onCancel, onSubmittingChange, onDirtyChange, onReportAccepted, auctioneer }: Props) {
  const { user } = useAuthContext();
  const ownerId = user?._id || user?.id;
  const [owner] = useState(() => ({ id: ownerId, session: captureAuthSession() }));
  const currentOwner = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    currentOwner.current = ownerId;
    return () => { currentOwner.current = undefined; };
  }, [ownerId]);
  const stillCurrent = () => !auctioneer || Boolean(owner.id && owner.id === currentOwner.current && isAuthSessionCurrent(owner.session));
  // Read once: the form owns its values after it opens.
  const [prefill] = useState(() => auctioneerSalvagePrefill(auctioneer));

  const [details, setDetails] = useState<SalvageDetails>(() => ({
    report_date: isoDate(new Date()),
    file_number: "",
    date_received: isoDate(new Date()),
    claim_number: "",
    policy_number: "",
    appraiser_name: (user as any)?.username || (user as any)?.name || "",
    appraiser_phone: (user as any)?.contactPhone || "",
    appraiser_email: (user as any)?.contactEmail || (user as any)?.email || "",
    adjuster_name: "",
    insured_name: "",
    company_name: (user as any)?.companyName || "",
    company_address: (user as any)?.companyAddress || "",
    appraiser_comments: "",
    next_report_due: isoDate(new Date()),
    language: "en",
    currency: "CAD",
    assessment_inputs: initialAssessment(),
    report_number: 1,
    follow_up: "",
    unit_label: "",
    licence_plate: "",
    limit_of_insurance: "",
    coverage: "",
    deductible: "",
    hours: "",
    pre_existing_damage: "",
    // A Salvage Appraisal's contract and first Schedule A item (owner 2026-12-03).
    ...(prefill?.details || {}),
  }));
  // Units 2 onward, each with its own photos (owner, 2026-11-01: several units per report).
  // A Salvage Appraisal starts with one per further Schedule A item (owner 2026-12-03).
  const [units, setUnits] = useState<SalvageUnitDraft[]>(() => (prefill?.units || []).map((fields) => {
    const draft = newSalvageUnitDraft();
    return { ...draft, fields: { ...draft.fields, ...fields } };
  }));
  const [initialValues] = useState(() => ({ details, units }));
  const unitOneFields: readonly UnitOneField[] = prefill ? [...UNIT_ONE_IDENTITY_FIELDS, ...UNIT_ONE_FIELDS] : UNIT_ONE_FIELDS;

  const [images, setImages] = useState<File[]>([]);
  const photoCount = images.length + units.reduce((sum, unit) => sum + unit.images.length, 0);
  const remaining = SALVAGE_MAX_IMAGES - photoCount;
  const [error, setError] = useState<string | null>(null);
  const [photoWarning, setPhotoWarning] = useState<string | null>(null);
  // After a Create Report stopped for empty required boxes, each says "Required" until filled.
  const [showMissing, setShowMissing] = useState(false);
  const isMissing = (key: keyof SalvageDetails) => showMissing && !String(details[key] || "").trim();
  const [submitting, setSubmitting] = useState(false);
  const submissionInFlightRef = useRef(false);
  const submissionIdRef = useRef<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [acceptedMessage, setAcceptedMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [annotOpen, setAnnotOpen] = useState(false);
  const [annotIndex, setAnnotIndex] = useState<number | null>(null);
  const [annotFile, setAnnotFile] = useState<File | null>(null);
  /*
    What was drawn on each photo, by position (owner, 2026-11-01: damage loops).
    The clean original is kept so reopening a photo shows its marks again,
    still editable, instead of drawing over marks already flattened into it.
  */
  const [photoEdits, setPhotoEdits] = useState<(PhotoEdit | undefined)[]>([]);
  const dirty = Boolean(auctioneer && !acceptedMessage &&
    (details !== initialValues.details || units !== initialValues.units || images.length));

  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  // Upload acceptance is not report completion. Generation continues in the
  // backend after HTTP 202, with the existing email/approval workflow.
  useEffect(() => {
    if (!submitting && !dirty) return;
    const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [dirty, submitting]);

  function handleChange<K extends keyof SalvageDetails>(key: K, value: string) {
    if (submissionInFlightRef.current) return;
    setDetails((prev) => ({ ...prev, [key]: value }));
  }

  function handleAssessmentChange(key: keyof SalvageAssessmentInputs, raw: string) {
    if (submissionInFlightRef.current) return;
    const value = raw === "" ? null : raw;
    setDetails((prev) => ({ ...prev, assessment_inputs: { ...prev.assessment_inputs, [key]: value } }));
  }

  function addPhotos(files: File[]) {
    if (!files.length || submissionInFlightRef.current) return;
    const incoming = files.slice(0, remaining);
    const invalid = salvagePhotoError(incoming);
    if (invalid) {
      setPhotoWarning(invalid);
      return;
    }
    setPhotoWarning(files.length > remaining
      ? `You can upload up to ${SALVAGE_MAX_IMAGES} photos across all units. Extra files were not added.`
      : null);
    setImages((prev) => [...prev, ...incoming]);
  }

  async function downloadAllImagesZip() {
    try {
      if (images.length === 0) return;
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      for (const f of images) zip.file(f.name, f);
      const safePrefix = (
        details.file_number ||
        details.claim_number ||
        "salvage"
      ).replace(/[^a-zA-Z0-9_-]/g, "-");
      const blob = await zip.generateAsync({ type: "blob" });
      const zipName = `${safePrefix}-images-${Date.now()}.zip`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = zipName;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        a.remove();
      }, 2000);
    } catch {}
  }

  function removeImage(index: number) {
    if (submissionInFlightRef.current) return;
    setPhotoWarning(null);
    setImages((prev) => prev.filter((_, i) => i !== index));
    setPhotoEdits((prev) => prev.filter((_, i) => i !== index));
  }

  function openAnnotator(index: number) {
    if (submissionInFlightRef.current) return;
    const f = photoEdits[index]?.original || images[index];
    if (!f) return;
    setAnnotIndex(index);
    setAnnotFile(f);
    setAnnotOpen(true);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    // React state updates are not synchronous; the ref also blocks a second
    // submit dispatched before the disabled/loading render commits.
    if (submissionInFlightRef.current) return;
    if (auctioneer && (!stillCurrent() || !prefill || !auctioneer.workItemId || !auctioneer.clientSubmissionId)) {
      setError("Reopen this Appraisal from Incoming to confirm your assignment.");
      return;
    }

    // The boxes the backend requires; stop here and name them in words.
    const missing = REQUIRED_FIELDS.filter(([key]) => !String(details[key] || "").trim());
    if (missing.length > 0) {
      const msg = `Please fill the required ${missing.length === 1 ? "box" : "boxes"}: ${missing.map(([, label]) => label).join(", ")}.`;
      setShowMissing(true);
      setError(msg);
      toast.error(msg);
      document.getElementById(missing[0][2])?.focus();
      return;
    }

    submissionInFlightRef.current = true;
    let accepted = false;
    try {
      setSubmitting(true);
      onSubmittingChange?.(true);
      setUploadProgress(0);
      setError(null);

      // A Salvage Appraisal's report is always its work item's one report
      // (owner 2026-12-03): the server checks this id against the work item.
      submissionIdRef.current ||= (prefill && auctioneer?.clientSubmissionId) || crypto.randomUUID();
      const damageMarks = images.flatMap((_, photoIndex) => {
        const loops = photoEdits[photoIndex]?.damageLoops || [];
        return loops.length ? [{ photoIndex, loops }] : [];
      });
      const payload: SalvageDetails = {
        ...details,
        currency: "CAD",
        client_submission_id: submissionIdRef.current,
        ...(prefill && auctioneer ? { auctioneer_work_item_id: auctioneer.workItemId } : {}),
        ...(damageMarks.length ? { damage_marks: damageMarks } : {}),
        report_date: details.report_date,
        date_received: details.date_received,
        next_report_due: details.next_report_due,
        report_number: Math.min(20, Math.max(1, Math.round(Number(details.report_number) || 1))),
        ...(units.length ? { additional_units: units.map(salvageUnitPayload) } : {}),
      };

      const res = await SalvageService.create(payload, images, {
        ...(auctioneer ? { authSession: owner.session } : {}),
        onUploadProgress: (fraction) => {
          if (stillCurrent()) setUploadProgress(Math.round(fraction * 100));
        },
      }, units.map((unit) => unit.images));
      if (!stillCurrent()) return;
      if (auctioneer && (res?.phase !== "processing" || typeof res.reportId !== "string" || !/^[a-f\d]{24}$/i.test(res.reportId))) {
        throw new Error("The upload receipt could not be confirmed. Your entries and photos are still here. Check Incoming before retrying.");
      }
      accepted = true;
      const msg = res.jobId
        ? "Upload accepted. Your salvage report is processing in the background. Review the preview when it is ready, then submit to generate the report files."
        : salvageSystemText(res.message) || "Your salvage report was submitted. Check Reports for its status.";
      setAcceptedMessage(msg);
      toast.info(res.reportId && onReportAccepted ? "Upload accepted. Follow your report’s progress." : msg);
      try {
        if (typeof window !== "undefined") {
          window.dispatchEvent(new Event("cv:report-created"));
        }
      } catch {}
      // Clear local form state and notify parent to close
      setImages([]);
      setPhotoEdits([]);
      setUnits([]);
      onSubmittingChange?.(false);
      try {
        if (res.reportId && onReportAccepted) onReportAccepted(res.reportId);
        else onSuccess?.(msg);
      } catch (callbackError) {
        console.warn("Salvage upload was accepted but the form could not close", callbackError);
      }
    } catch (err: any) {
      if (!stillCurrent()) return;
      const msg = salvageSystemText(
        err?.response?.data?.message ||
        err?.message ||
        "Failed to create report");
      setError(msg);
      toast.error(msg);
    } finally {
      // Accepted work remains locked until this form unmounts. Do not turn a
      // still-mounted success screen into another create of the same report.
      if (!accepted) submissionInFlightRef.current = false;
      if (stillCurrent()) {
        setSubmitting(false);
        onSubmittingChange?.(false);
      }
    }
  }

  if (submitting) {
    return (
      <section role="status" aria-live="polite" aria-label="Salvage upload status" className="app-surface mx-auto flex w-full max-w-lg flex-col items-center gap-4 p-6 text-center">
        <LoaderCircle className="h-8 w-8 animate-spin text-[var(--app-accent)] motion-reduce:animate-none" aria-hidden />
        <h2 className="text-lg font-semibold text-[var(--app-text)]">
          {uploadProgress < 100 ? "Uploading salvage report" : "Confirming your upload"}
        </h2>
        <progress aria-label="Report upload progress" value={uploadProgress} max={100} className="h-2 w-full accent-[var(--app-accent)]" />
        <p className="text-sm text-[var(--app-text)]">{uploadProgress}% uploaded · {photoCount} photo{photoCount === 1 ? "" : "s"}{units.length ? ` · ${units.length + 1} units` : ""}</p>
        <p className="text-sm text-[var(--app-text-muted)]">Keep this page open until the server accepts the upload. Closing now may lose this submission. Report generation and approval continue in the background afterward.</p>
      </section>
    );
  }

  if (acceptedMessage) {
    return (
      <section role="status" className="app-surface flex flex-col items-start gap-3 p-5">
        <CheckCircle2 className="h-7 w-7 text-[var(--app-success)]" aria-hidden />
        <h2 className="text-lg font-semibold text-[var(--app-text)]">Upload accepted</h2>
        <p className="text-sm text-[var(--app-text-muted)]">{acceptedMessage}</p>
        {onCancel ? <button type="button" className="app-button app-button--primary" onClick={onCancel}>Close</button> : null}
      </section>
    );
  }

  /*
    Layout (owner, 2026-11-01: "improve Salvage UI too", after the Real Estate
    form): numbered section cards in working order - 1 claim and report
    details, 2 photos (the vehicle details are read from them, so they come
    early), 3 market and loss details, 4 contacts, 5 comments - with the app's
    field and button styles. The fields drew an extra dark ring before; the
    drawer's header names the form, so the repeated title card is gone. Every
    field, label and value is as before.

    Full MCD Appraisals report (owner, 2026-11-01): 1 also takes the report
    number and follow-up; 3 "Unit details" (licence plate, limit of
    insurance, coverage, deductible, reading, pre-existing damage) and
    4 "More units" (each unit with its own photos and research) follow the
    photos; market, contacts and comments become 5 to 7.
  */
  return (
    <form className="flex min-h-full flex-col" onSubmit={onSubmit}>
      <div className="relative flex min-h-full flex-col gap-4 pb-[calc(env(safe-area-inset-bottom)+1rem)]">
        {!submitting && error && (
          <div role="alert" className="app-alert app-alert--error">
            {error}
          </div>
        )}

        {prefill ? (
          <section className="rounded-lg border border-[var(--app-info-border,var(--app-border))] bg-[var(--app-info-soft)] px-3 py-2.5" aria-labelledby="salvage-auctioneer-heading">
            <h2 id="salvage-auctioneer-heading" className="text-sm font-semibold text-[var(--app-text)]">
              {/* Owner 2026-12-04: staff read just "Appraisal". */}
              From Auctioneer 2.0{prefill.contractNo ? ` · Appraisal ${prefill.contractNo}` : " · Appraisal"}
            </h2>
            <p className="mt-1 text-sm text-[var(--app-text-muted)]">
              {prefill.customerLabel ? `Prepared for ${prefill.customerLabel}${prefill.customerContact ? ` (${prefill.customerContact})` : ""}. ` : ""}
              {prefill.itemCount
                ? `${Math.min(prefill.itemCount, SALVAGE_REPORT_MAX_UNITS)} Schedule A item${Math.min(prefill.itemCount, SALVAGE_REPORT_MAX_UNITS) === 1 ? " is" : "s are"} filled in as units. `
                : ""}
              Enter the claim number, policy number, adjuster and insured. Once the report is approved, its PDF goes back to this contract in Auctioneer 2.0.
            </p>
            {prefill.itemsNotAdded ? (
              <p className="mt-1 text-sm font-semibold text-[var(--app-text)]">
                A report holds {SALVAGE_REPORT_MAX_UNITS} units, so the last {prefill.itemsNotAdded} Schedule A item{prefill.itemsNotAdded === 1 ? " was" : "s were"} not added. Note {prefill.itemsNotAdded === 1 ? "it" : "them"} in the comments.
              </p>
            ) : null}
            {prefill.currency === "USD" ? (
              <p className="mt-1 text-sm text-[var(--app-text-muted)]">Auctioneer 2.0 lists this contract in US dollars; the Salvage assessment is in Canadian dollars.</p>
            ) : null}
          </section>
        ) : null}

        <CollapsibleSection step={1} title="Claim and report details" description="The file and claim this report is for, and its dates." icon={<FileText />}>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            <SalvageField id="salvage-file-number" missing={isMissing("file_number")} label="File Number">
              <input id="salvage-file-number" className={FIELD_CLASS} value={details.file_number} onChange={(e) => handleChange("file_number", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-claim-number" missing={isMissing("claim_number")} label="Claim Number">
              <input id="salvage-claim-number" className={FIELD_CLASS} value={details.claim_number} onChange={(e) => handleChange("claim_number", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-policy-number" missing={isMissing("policy_number")} label="Policy Number">
              <input id="salvage-policy-number" className={FIELD_CLASS} value={details.policy_number} onChange={(e) => handleChange("policy_number", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-report-date" missing={isMissing("report_date")} label="Report Date">
              <input id="salvage-report-date" type="date" className={FIELD_CLASS} value={details.report_date} onChange={(e) => handleChange("report_date", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-date-received" missing={isMissing("date_received")} label="Date Received">
              <input id="salvage-date-received" type="date" className={FIELD_CLASS} value={details.date_received} onChange={(e) => handleChange("date_received", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-next-report-due" missing={isMissing("next_report_due")} label="Next Report Due">
              <input id="salvage-next-report-due" type="date" className={FIELD_CLASS} value={details.next_report_due} onChange={(e) => handleChange("next_report_due", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-report-number" label="Report number">
              <select id="salvage-report-number" className={FIELD_CLASS} value={String(details.report_number || 1)} onChange={(e) => handleChange("report_number", e.target.value)}>
                {["One", "Two", "Three", "Four", "Five", "Six"].map((word, index) => <option key={word} value={index + 1}>Report {word}</option>)}
              </select>
            </SalvageField>
            <SalvageField id="salvage-follow-up" label="Follow-up">
              <input id="salvage-follow-up" className={FIELD_CLASS} value={details.follow_up || ""} maxLength={300} placeholder="Upon Request" onChange={(e) => handleChange("follow_up", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-language" label="Language">
              <select id="salvage-language" className={FIELD_CLASS} value={details.language || "en"} onChange={(e) => handleChange("language", e.target.value as any)}>
                <option value="en">English</option>
                <option value="fr">Français</option>
                <option value="es">Español</option>
              </select>
            </SalvageField>
            <SalvageField id="salvage-currency" label="Assessment currency" fixed>
              <input id="salvage-currency" type="text" className={`${FIELD_CLASS} bg-[var(--app-panel-alt)] text-[var(--app-text-muted)]`} value="CAD — Canadian dollars" readOnly aria-label="Assessment currency" />
            </SalvageField>
          </div>
        </CollapsibleSection>

        <CollapsibleSection step={2} title="Photos" description={`Up to ${SALVAGE_MAX_IMAGES} photos across all units, 25 MB per photo. Use Mark damage to draw a loop around each area for closer inspection.`} icon={<Camera />}>
          <div className="grid gap-3">
            <section className="rounded-lg border border-[var(--app-info-border,var(--app-border))] bg-[var(--app-info-soft)] px-3 py-2.5" aria-labelledby="salvage-photo-details-heading">
              <h3 id="salvage-photo-details-heading" className="text-sm font-semibold text-[var(--app-text)]">Vehicle details come from your photos</h3>
              <p className="mt-1 text-sm text-[var(--app-text-muted)]">Include a sharp VIN / serial plate photo, the dashboard odometer, engine labels and vehicle badges. We only show details readable in the uploaded images. Missing details show “Cannot find from image” in the preview, where you can enter or correct them.</p>
            </section>
            <input
              ref={fileInputRef}
              type="file"
              aria-label="Salvage images"
              accept="image/*"
              multiple
              onChange={(e) => {
                addPhotos(Array.from(e.target.files || []));
                e.currentTarget.value = "";
              }}
              className="sr-only"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => fileInputRef.current?.click()} disabled={remaining <= 0} className="app-button app-button--secondary">
                <Upload className="h-4 w-4" aria-hidden="true" />
                Select Images
              </button>
              <button type="button" onClick={() => setCameraOpen(true)} disabled={remaining <= 0} className="app-button app-button--secondary">
                <Camera className="h-4 w-4" aria-hidden="true" />
                Open Camera
              </button>
              <button type="button" onClick={downloadAllImagesZip} disabled={images.length === 0} className="app-button" title="Download images as ZIP">
                <Download className="h-4 w-4" aria-hidden="true" />
                Download ZIP
              </button>
              <p className="ml-auto text-xs font-semibold tabular-nums text-[var(--app-text-muted)]">Selected: {photoCount}/{SALVAGE_MAX_IMAGES} photos</p>
            </div>
            {photoWarning ? <p role="alert" className="text-sm text-[var(--app-danger)]">{photoWarning}</p> : null}
            {images.length > 0 ? (
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
                {images.map((file, idx) => (
                  <div key={idx} className="group relative overflow-hidden rounded-lg border border-[var(--app-border)]">
                    <SalvageThumbnail
                      file={photoEdits[idx]?.displayFile || file}
                      alt={file.name || `image-${idx + 1}`}
                      className="h-24 w-full cursor-crosshair object-cover"
                      onClick={() => openAnnotator(idx)}
                    />
                    {photoEdits[idx]?.damageLoops.length ? (
                      <span className="absolute left-1.5 top-1.5 rounded-full bg-[#dc2626] px-2 py-0.5 text-[11px] font-semibold text-white shadow-sm">
                        {photoEdits[idx]!.damageLoops.length} damage {photoEdits[idx]!.damageLoops.length === 1 ? "area" : "areas"}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        openAnnotator(idx);
                      }}
                      // Owner 2026-12-19: "make the mark damage button more obvious for users".
                      className="absolute bottom-1.5 left-1.5 cursor-pointer rounded-full bg-[var(--app-accent)] px-2.5 py-1 text-xs font-bold text-[var(--app-on-accent)] shadow-md transition hover:bg-[var(--app-accent-hover)]"
                      aria-label="Edit image"
                      title="Mark damage or add notes"
                    >
                      {photoEdits[idx] ? "Edit marks" : "Mark damage"}
                    </button>
                    <button
                      type="button"
                      aria-label="Remove image"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeImage(idx);
                      }}
                      className="absolute right-1.5 top-1.5 cursor-pointer rounded-full bg-black/65 p-1.5 text-white shadow-sm transition hover:bg-[var(--app-danger)]"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex items-center gap-3 rounded-lg border border-dashed border-[var(--app-border-strong)] bg-[var(--app-panel-alt)] p-4">
                <Camera className="size-6 shrink-0 text-[var(--app-text-muted)]" aria-hidden="true" />
                <p className="text-sm text-[var(--app-text-muted)]">No photos yet. Select images or open the camera.</p>
              </div>
            )}
          </div>
        </CollapsibleSection>

        <CollapsibleSection step={3} title="Unit details" description="As the appraisal report prints them for this unit. Leave anything that does not apply blank; it prints as N/A." icon={<ClipboardList />} optional>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {unitOneFields.map(([key, label, placeholder]) => (
              <SalvageField key={key} id={`salvage-${key}`} label={label}
                recommended={RECOMMENDED_KEYS.has(key)} empty={salvageBoxEmpty(details[key])}>
                <input id={`salvage-${key}`} className={FIELD_CLASS} value={String(details[key] ?? "")} placeholder={placeholder || undefined} onChange={(e) => handleChange(key, e.target.value)} />
              </SalvageField>
            ))}
            <SalvageField id="salvage-inspection-status" label="Inspection" span={details.inspection_status === SALVAGE_NOT_INSPECTED ? "full" : undefined}>
              <select id="salvage-inspection-status" className={FIELD_CLASS} value={details.inspection_status || ""} onChange={(e) => handleChange("inspection_status", e.target.value)}>
                <option value="">Inspected</option>{SALVAGE_INSPECTION_CHOICES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </SalvageField>
            {details.inspection_status === SALVAGE_NOT_INSPECTED ? <p className="col-span-full -mt-1 text-xs text-[var(--app-text-muted)]">{SALVAGE_NOT_INSPECTED_NOTE}</p> : null}
            <SalvageField id="salvage-pre-existing-damage" label="Pre-existing damage" span="full">
              <textarea id="salvage-pre-existing-damage" rows={2} className={`${FIELD_CLASS} resize-y`} value={details.pre_existing_damage || ""} placeholder="None" onChange={(e) => handleChange("pre_existing_damage", e.target.value)} />
            </SalvageField>
          </div>
        </CollapsibleSection>

        <CollapsibleSection step={4} title="More units" description="One report can cover several units, such as a truck and its trailers or a row of grain bins. Each unit gets its own pages, value and reserve, and a total on the summary." icon={<Layers />} optional>
          <SalvageUnitsEditor primaryPhotoCount={images.length} units={units} onChange={setUnits} disabled={submitting} />
        </CollapsibleSection>

        <CollapsibleSection step={5} title="Canadian market & loss details" description="Enter verified facts; leave anything unknown blank. Market and date identify the comparable search area. A documented brand must match the registration or inspection evidence—it must not be guessed from damage." icon={<MapPin />}>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            {ASSESSMENT_CONTEXT_FIELDS.map((field) => (
              <SalvageField key={field.key} id={`salvage-${field.key}`} label={field.label}
                recommended={RECOMMENDED_KEYS.has(field.key)} empty={salvageBoxEmpty(details.assessment_inputs?.[field.key])}>
                <input id={`salvage-${field.key}`} type={field.type}
                  className={FIELD_CLASS}
                  value={details.assessment_inputs?.[field.key] ?? ""}
                  maxLength={field.type === "text" ? 300 : undefined}
                  placeholder={field.type === "text" ? "Unknown / not provided" : undefined}
                  onChange={(event) => handleAssessmentChange(field.key, event.target.value)} />
              </SalvageField>
            ))}
            {([['province', 'Market province / territory'], ['brandProvince', 'Brand document province / territory']] as const).map(([key, label]) => (
              <SalvageField key={key} id={`salvage-${key}`} label={label}
                recommended={RECOMMENDED_KEYS.has(key)} empty={salvageBoxEmpty(details.assessment_inputs?.[key])}>
                <select id={`salvage-${key}`} className={FIELD_CLASS} value={details.assessment_inputs?.[key] ?? ""} onChange={(event) => handleAssessmentChange(key, event.target.value)}>
                  <option value="">Unknown</option>{PROVINCES.map((province) => <option key={province} value={province}>{province}</option>)}
                </select>
              </SalvageField>
            ))}
            {([['condition', 'Pre-loss condition (if known)'], ['damageDescription', 'Observed damage']] as const).map(([key, label]) => (
              <SalvageField key={key} id={`salvage-${key}`} label={label} span="full"
                recommended={RECOMMENDED_KEYS.has(key)} empty={salvageBoxEmpty(details.assessment_inputs?.[key])}>
                <textarea id={`salvage-${key}`} rows={2} maxLength={key === "condition" ? 4000 : 8000}
                  className={`${FIELD_CLASS} resize-y`}
                  value={details.assessment_inputs?.[key] ?? ""} onChange={(event) => handleAssessmentChange(key, event.target.value)} />
              </SalvageField>
            ))}
          </div>
        </CollapsibleSection>

        <CollapsibleSection step={6} title="Contacts" description="The appraiser, adjuster, insured and company named in the report." icon={<Users />}>
          <div className="grid gap-x-4 gap-y-3 sm:grid-cols-3">
            <SalvageField id="salvage-appraiser-name" missing={isMissing("appraiser_name")} label="Appraiser Name">
              <input id="salvage-appraiser-name" className={FIELD_CLASS} value={details.appraiser_name} onChange={(e) => handleChange("appraiser_name", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-appraiser-phone" missing={isMissing("appraiser_phone")} label="Appraiser Phone">
              <input id="salvage-appraiser-phone" type="tel" className={FIELD_CLASS} value={details.appraiser_phone} onChange={(e) => handleChange("appraiser_phone", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-appraiser-email" missing={isMissing("appraiser_email")} label="Appraiser Email">
              <input id="salvage-appraiser-email" type="email" className={FIELD_CLASS} value={details.appraiser_email} onChange={(e) => handleChange("appraiser_email", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-adjuster-name" missing={isMissing("adjuster_name")} label="Adjuster Name">
              <input id="salvage-adjuster-name" className={FIELD_CLASS} value={details.adjuster_name} onChange={(e) => handleChange("adjuster_name", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-insured-name" missing={isMissing("insured_name")} label="Insured Name">
              <input id="salvage-insured-name" className={FIELD_CLASS} value={details.insured_name} onChange={(e) => handleChange("insured_name", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-company-name" missing={isMissing("company_name")} label="Company Name">
              <input id="salvage-company-name" className={FIELD_CLASS} value={details.company_name} onChange={(e) => handleChange("company_name", e.target.value)} />
            </SalvageField>
            <SalvageField id="salvage-company-address" missing={isMissing("company_address")} label="Company Address" span="full">
              <input id="salvage-company-address" className={FIELD_CLASS} value={details.company_address} onChange={(e) => handleChange("company_address", e.target.value)} />
            </SalvageField>
          </div>
        </CollapsibleSection>

        <CollapsibleSection step={7} title="Comments" description="Anything the reader of the report should know. The report needs these comments." icon={<MessageSquare />} required>
          <SalvageField id="salvage-appraiser-comments" missing={isMissing("appraiser_comments")} label="Appraiser Comments">
            <textarea id="salvage-appraiser-comments" className={`${FIELD_CLASS} resize-y`} rows={3} value={details.appraiser_comments} onChange={(e) => handleChange("appraiser_comments", e.target.value)} />
          </SalvageField>
        </CollapsibleSection>

        <div className="sticky bottom-0 z-10 mt-auto flex flex-col-reverse gap-2 border-t border-[var(--app-border)] bg-[var(--app-panel)] pt-3 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] sm:flex-row sm:items-center">
          <button type="button" className="app-button" onClick={onCancel} disabled={submitting}>
            Cancel
          </button>
          <span className="hidden text-xs tabular-nums text-[var(--app-text-muted)] sm:ml-auto sm:inline">{photoCount} photo{photoCount === 1 ? "" : "s"} selected</span>
          <button type="submit" className="app-button app-button--primary min-w-36" disabled={submitting}>
            {!submitting && <Check className="size-4" aria-hidden="true" />}
            {submitting ? "Creating..." : "Create Report"}
          </button>
        </div>
      </div>
      {/* Camera overlay for capture */}
      <SalvageCamera
        open={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onAdd={addPhotos}
        downloadPrefix={(
          details.file_number ||
          details.claim_number ||
          "salvage"
        ).replace(/[^a-zA-Z0-9_-]/g, "-")}
        maxCount={remaining}
      />
      {/* Annotator modal for drawing/text */}
      <ImageAnnotatorModal
        open={annotOpen}
        file={annotFile}
        defaultMode="damage"
        initialActions={annotIndex != null ? photoEdits[annotIndex]?.actions : undefined}
        onClose={() => setAnnotOpen(false)}
        onSave={(uploadFile, edit) => {
          if (annotIndex == null || submissionInFlightRef.current || !annotFile || !uploadFile) return;
          const original = annotFile;
          // Nothing drawn: the clean photo goes up and the photo has no marks.
          const marked = edit.actions.length > 0;
          setImages((prev) => prev.map((f, i) => (i === annotIndex ? (marked ? uploadFile : original) : f)));
          setPhotoEdits((prev) => {
            const next = [...prev];
            next[annotIndex] = marked
              ? { original, actions: edit.actions, damageLoops: edit.damageLoops, displayFile: edit.displayFile || uploadFile }
              : undefined;
            return next;
          });
          setAnnotOpen(false);
        }}
      />
    </form>
  );
}
