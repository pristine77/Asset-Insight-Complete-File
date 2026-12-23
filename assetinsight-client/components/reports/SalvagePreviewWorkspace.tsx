"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Download, Lasso, LoaderCircle, RefreshCw, Save, Send, Undo2, X } from "lucide-react";
import { ReportsService } from "@/services/reports";
import { SalvageService, salvageHasPreview, salvageIsProcessing, salvageStatusPath, type SalvageDamageMark, type SalvagePreviewData, type SalvageReport, type SalvageUnit } from "@/services/salvage";
import { salvageSystemText } from "@/lib/salvagePresentation";
import { salvageResearchRequestId, salvageResearchRequestKey } from "@/lib/salvageResearchRequest";
import { isSalvageAssessmentV2 } from "@/lib/salvageAssessment";
import SalvageAssessmentEditor from "./SalvageAssessmentEditor";
import SalvageReportEnrichment from "./SalvageReportEnrichment";
import SalvageReportContextEditor from "./SalvageReportContextEditor";
import SalvageValueSources from "./SalvageValueSources";
import AppraiserSignaturePad from "./AppraiserSignaturePad";
import styles from "./SalvagePreviewWorkspace.module.css";
import ImageAnnotatorModal from "@/components/forms/salvage/ImageAnnotatorModal";
import { DamageLoopOverlay, marksWithLoops, photoLoops } from "./SalvageDamageLoops";
import { Choice, LOSS, REPAIRABLE, SalvageAppendicesPanel, SalvageUnitsPreview, UnitInspectionField, UnitRepairFields, UnitValueFields, appendixOptions } from "./SalvageAppraisalEditor";
import {
  AcvWorksheetEditor, BoxTag, FigureTiles, PhotoCaptionGrid, PreviewCard, PreviewTabs, RepairEstimateEditor, SectionNav,
  amount, formatMoney, money, object, percent, repairTotals, round, rows, scalar, unitFigures, type Json, type NavItem,
} from "./SalvagePreviewParts";
import { isSoftwareDraft, salvageHasSoftwareDrafts } from "@/lib/salvageSoftwareDrafts";
import { SALVAGE_RECOMMENDED_NOTE, SALVAGE_STAND_IN_NOTE, salvageBoxEmpty, salvageBoxMark, salvageStandIn } from "@/lib/salvageRecommendedFields";

/*
  The Salvage report preview (owner, 2026-12-05: "user can edit every section
  / money values of report in preview, regenerate and produce. make the
  preview page very clean and nice UI"). Numbered cards follow the report's
  own order; unit 1 has tabs for its details, damage, repair estimate,
  valuation and photos; the key figures and section list update as the
  appraiser edits; Save & regenerate saves and creates new report files in
  one step.
*/

type Field = readonly [key: string, label: string, type?: "date" | "textarea" | "number" | "email", readOnly?: boolean];
const CLAIM_FIELDS: Field[] = [
  ["report_date", "Report date", "date"], ["date_received", "Date received", "date"], ["inspection_date", "Date of inspection", "date"],
  ["next_report_due", "Next report due", "date"], ["file_number", "File number"], ["claim_number", "Claim number"], ["policy_number", "Policy number"],
  ["date_of_loss", "Date of loss", "date"], ["insured_name", "Insured name"], ["reported_loss_type", "Reported type of loss"],
];
const CAUSE_FIELDS: Field[] = [
  ["cause_of_loss_summary", "Our opinion – cause of loss", "textarea"], ["cause_of_loss_comments", "Cause of loss – comments", "textarea"],
  ["appraiser_comments", "Appraiser comments", "textarea"],
];
const ITEM_FIELDS: Field[] = [["item_type", "Type"], ["year", "Year"], ["make", "Make"], ["item_model", "Model"], ["vin", "VIN / serial number"]];
const IDENTITY_FIELDS: Field[] = [["licence_plate", "Licence plate"], ["limit_of_insurance", "Limit of insurance"], ["coverage", "Coverage"], ["deductible", "Deductible"], ["hours", "Hour / kilometre reading"]];
const CONTACT_FIELDS: Field[] = [
  ["appraiser_name", "Appraiser name"], ["appraiser_phone", "Appraiser phone"], ["appraiser_email", "Appraiser email", "email"],
  ["adjuster_name", "Adjuster name"], ["company_name", "Company name"], ["company_address", "Company address"],
];
const NOTES_FIELDS: Field[] = [["procurement_notes", "Procurement notes", "textarea"], ["assumptions", "Assumptions", "textarea"], ["safety_concerns", "Safety concerns", "textarea"]];
const PLACEHOLDERS: Record<string, string> = { cause_of_loss_comments: "None", follow_up: "Upon Request", unit_label: "Heavy Truck #807", salvage_value: "N/A, or an amount" };
/*
  The boxes the server needs to save and print the report (owner, 2026-12-05:
  "any text box needed to prepare a report with no error is mandatory"). They
  carry a red mark; Save stops and names any left empty. Every other box may
  be blank: the report prints N/A, "Not established" or leaves the line out.
*/
const REQUIRED_FIELDS: readonly (readonly [string, string])[] = [
  ["file_number", "File number"], ["claim_number", "Claim number"], ["policy_number", "Policy number"], ["report_date", "Report date"],
  ["date_received", "Date received"], ["next_report_due", "Next report due"], ["insured_name", "Insured name"],
  ["appraiser_name", "Appraiser name"], ["appraiser_phone", "Appraiser phone"], ["appraiser_email", "Appraiser email"],
  ["adjuster_name", "Adjuster name"], ["company_name", "Company name"], ["company_address", "Company address"],
  ["appraiser_comments", "Appraiser comments"],
];
const REQUIRED_KEYS = new Set(REQUIRED_FIELDS.map(([key]) => key));
/** A required box sent blank; one the page does not send keeps its saved value on the server. */
const blankRequired = (data: SalvagePreviewData, key: string) => Object.prototype.hasOwnProperty.call(data, key) && !scalar(data[key]).trim();
const SECTION_REQUIRED: Record<string, string[]> = {
  "salvage-section-claim": ["file_number", "claim_number", "policy_number", "report_date", "date_received", "next_report_due", "insured_name"],
  "salvage-section-cause": ["appraiser_comments"],
  "salvage-section-contacts": ["appraiser_name", "appraiser_phone", "appraiser_email", "adjuster_name", "company_name", "company_address"],
};
/*
  The boxes a good report needs (owner 2026-12-19, lib/salvageRecommendedFields.ts):
  marked "Recommended" while empty, never needed to save. Required boxes that
  hold a stand-in such as "Not provided" are marked the same way.
*/
const RECOMMENDED_KEYS = new Set(["inspection_date", "date_of_loss", "reported_loss_type", "cause_of_loss_summary",
  "year", "make", "item_model", "vin", "hours", "damage_description"]);
const STAND_IN_KEYS = new Set(["claim_number", "policy_number", "insured_name", "adjuster_name", "company_name", "company_address"]);
/** Each section's recommended boxes; with research, unit 1's identity and damage live in the Research tab. */
const sectionRecommended = (id: string, researched: boolean): string[] => ({
  "salvage-section-claim": ["inspection_date", "date_of_loss", "reported_loss_type", "claim_number", "policy_number", "insured_name"],
  "salvage-section-cause": ["cause_of_loss_summary"],
  "salvage-section-unit1": researched ? ["hours"] : ["year", "make", "item_model", "vin", "hours", "damage_description"],
  "salvage-section-contacts": ["adjuster_name", "company_name", "company_address"],
} as Record<string, string[]>)[id] || [];
const STAGES: Record<string, string> = { preparing_preview: "Preparing preview", preview_ready: "Ready for review", generating_files: "Generating files", awaiting_approval: "Awaiting approval", awaiting_release: "Awaiting release", ready: "Ready to download", error: "Processing failed", stopped: "Processing stopped" };
const FILES = [["pdf", "PDF"], ["docx", "DOCX"], ["xlsx", "XLSX"], ["images", "Photo ZIP"]] as const;
const SUBMITTABLE = ["preview", "declined", "pending_approval", "approved", "cancelled"];
const NUMBER_WORDS = ["One", "Two", "Three", "Four", "Five", "Six"];
const errorMessage = (error: unknown, fallback: string) => {
  const value = error as { response?: { data?: { message?: string } }; message?: string };
  return salvageSystemText(value?.response?.data?.message || value?.message, fallback);
};
/** Adds the known amounts; null when none is known. */
const sumKnown = (values: (number | null | undefined)[]) => (values.some((value) => typeof value === "number")
  ? values.reduce<number>((sum, value) => sum + (value ?? 0), 0) : null);
/**
 * A researched unit 1's repair total as the report adds it: research lines,
 * then the appraiser's extras. Shop supplies and taxes left blank come from
 * their rates (shop supplies as a share of labour, taxes on the repair); a
 * typed amount, even 0, wins.
 */
function researchedRepairTotal(draft: Json) {
  const repairs = object(object(draft.assessment).repairs);
  const total = (list: unknown, key: string) => sumKnown(rows(list).map((row) => money(row[key])));
  const summary = object(draft.repair_summary);
  const rate = percent(draft.betterment_rate);
  const lineBetterment = rate !== null && rows(repairs.parts).length
    ? rows(repairs.parts).reduce((sum, part) => sum + round((money(part.total) ?? 0) * rate / 100), 0) : null;
  const betterment = amount(summary.betterment) ?? lineBetterment;
  const less = betterment === null ? null : -Math.abs(betterment);
  const parts = total(repairs.parts, "total");
  const labour = total(repairs.labour, "total");
  const shopRate = percent(draft.shop_supplies_rate);
  const taxRate = percent(draft.tax_rate);
  const shop = amount(summary.shop_supplies) ?? (shopRate !== null && labour !== null ? round(labour * shopRate / 100) : null);
  const misc = sumKnown([amount(summary.miscellaneous), total(repairs.charges, "amount")]);
  const taxable = sumKnown([parts, less, labour, shop, misc]);
  const taxes = amount(summary.taxes) ?? (taxRate !== null && taxable !== null ? round(Math.max(0, taxable) * taxRate / 100) : null);
  const repair = sumKnown([parts, less, labour, shop, misc, taxes]);
  return repair === null ? null : round(repair);
}

export default function SalvagePreviewWorkspace({ reportId }: { reportId: string }) {
  const router = useRouter();
  const [report, setReport] = useState<SalvageReport | null>(null);
  const [draft, setDraft] = useState<SalvagePreviewData>({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [appendixBusy, setAppendixBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // After a Save stopped for empty required boxes, each says "Required" until filled.
  const [showMissing, setShowMissing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [photo, setPhoto] = useState<number | null>(null);
  // The photo whose damage loops are open in the editor (owner, 2026-11-01).
  const [markingPhoto, setMarkingPhoto] = useState<number | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const version = useRef(0);
  const dirtyRef = useRef(false);
  const mutation = useRef(false);
  const appendixMutation = useRef(false);
  const fetching = useRef(false);
  const downloadLock = useRef(false);

  const load = useCallback(async (replace = false) => {
    if (fetching.current || mutation.current || appendixMutation.current) return;
    fetching.current = true;
    const epoch = version.current;
    setRefreshing(true);
    try {
      const response = await SalvageService.getPreview(reportId);
      if (epoch !== version.current) return;
      if (replace || !dirtyRef.current) {
        setReport(response.data);
        setDraft(response.data.preview_data || {});
        dirtyRef.current = false;
        setDirty(false);
        setConflict(false);
      } else {
        // Poll lifecycle only while editing; keep the base revision so a stale
        // save is rejected instead of silently overwriting another appraiser.
        setReport((old) => old ? { ...response.data, revision: old.revision } : response.data);
      }
      if (!dirtyRef.current || replace) setError(null);
    } catch (cause) {
      if (epoch === version.current) setError(errorMessage(cause, "Could not load the salvage report. Try again."));
    } finally {
      if (epoch === version.current) { fetching.current = false; setLoading(false); setRefreshing(false); }
    }
  }, [reportId]);

  useEffect(() => {
    version.current += 1;
    fetching.current = false;
    mutation.current = false;
    appendixMutation.current = false;
    dirtyRef.current = false;
    setReport(null); setDraft({}); setDirty(false); setLoading(true); setBusy(null); setAppendixBusy(false); setError(null); setNotice(null); setConflict(false);
    void load(true);
    return () => { version.current += 1; };
  }, [load]);

  const processing = report ? salvageIsProcessing(report) : false;
  useEffect(() => {
    if ((processing || report?.preview_available === false) && !dirtyRef.current && !mutation.current) router.replace(salvageStatusPath(reportId));
  }, [processing, report?.preview_available, reportId, router]);
  useEffect(() => {
    const refresh = () => { if (!document.hidden && navigator.onLine !== false) void load(); };
    const timer = window.setInterval(refresh, processing ? 5000 : 30000);
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); };
  }, [processing, load]);

  useEffect(() => {
    if (!dirty && !busy && !appendixBusy) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, busy, appendixBusy]);

  useEffect(() => {
    if (photo !== null) dialog.current?.showModal();
    else dialog.current?.close();
  }, [photo]);

  const canEdit = Boolean(report && Number.isInteger(report.revision) && report.preview_available !== false && !processing && !busy && !loading);
  const update = (key: string, value: unknown) => {
    if (!canEdit || mutation.current) return;
    dirtyRef.current = true; setDirty(true); setNotice(null);
    setDraft((current) => ({ ...current, [key]: value }));
  };

  /** Stops a save with empty required boxes, names them and moves to the first. */
  const stopForMissing = () => {
    const missing = REQUIRED_FIELDS.filter(([key]) => blankRequired(draft, key));
    if (!missing.length) return false;
    setShowMissing(true); setNotice(null);
    setError(`Fill the required ${missing.length === 1 ? "box" : "boxes"} before saving: ${missing.map(([, label]) => label).join(", ")}.`);
    document.getElementById(`salvage-${missing[0][0]}`)?.focus();
    return true;
  };

  const run = async (action: "save" | "regenerate" | "submit" | "retry" | "research") => {
    if (!report || loading || processing || mutation.current || appendixMutation.current || fetching.current) return;
    if (action !== "retry" && (!Number.isInteger(report.revision) || conflict)) return;
    if ((action === "save" || action === "regenerate") && stopForMissing()) return;
    if (action === "submit" && dirtyRef.current) { setError("Save your changes before submitting."); return; }
    if (action === "retry" && dirtyRef.current) { setError("Save or reload your changes before retrying."); return; }
    if (action === "research") {
      if (dirtyRef.current) { setError("Save your changes before researching again."); return; }
      if (!window.confirm("Start a new Canadian salvage research run from this saved revision? It can take up to 15 minutes. Existing files will need regeneration and approval. Ordinary saves do not run research.")) return;
    }
    mutation.current = true;
    // Fence any older pending response; only this mutation may adopt its result.
    const epoch = ++version.current;
    setBusy(action); setError(null); setNotice(null);
    let saved = false;
    try {
      let response: { data: SalvageReport };
      if (action === "save" || action === "regenerate") {
        response = await SalvageService.savePreview(reportId, draft, report.revision);
        if (epoch !== version.current) return;
        if (action === "regenerate") {
          // Keep the saved revision first, so a refused submit never loses the edits.
          setReport(response.data); setDraft(response.data.preview_data || {});
          dirtyRef.current = false; setDirty(false); setConflict(false); saved = true;
          if (!salvageHasPreview(response.data) || !SUBMITTABLE.includes(response.data.status)) {
            setNotice("Changes saved. This report cannot create new files yet; follow its progress.");
            return;
          }
          response = await SalvageService.submit(reportId, response.data.revision, ["pending_approval", "approved"].includes(response.data.status));
          if (epoch !== version.current) return;
        }
      } else if (action === "retry") {
        response = await (report.status === "cancelled" ? SalvageService.retry(reportId, report.revision) : SalvageService.retry(reportId));
      } else if (action === "research") {
        response = await SalvageService.research(reportId, report.revision, salvageResearchRequestId(reportId, report.revision));
      } else {
        response = await SalvageService.submit(reportId, report.revision, ["pending_approval", "approved"].includes(report.status));
      }
      if (epoch !== version.current) return;
      if (action === "research") {
        // Cleanup is best-effort after confirmed acceptance, never a reason to
        // present a successful paid action as failed.
        try { sessionStorage.removeItem(salvageResearchRequestKey(reportId, report.revision)); } catch { /* harmless stale identity */ }
      }
      setReport(response.data); setDraft(response.data.preview_data || {});
      dirtyRef.current = false; setDirty(false); setConflict(false);
      setNotice(action === "save" ? "Changes saved. Choose Submit report when you are ready for new report files." : "Processing accepted. Follow the progress here; do not create another report.");
      window.dispatchEvent(new Event("cv:report-created"));
      if (action !== "save") router.push(salvageStatusPath(reportId));
    } catch (cause) {
      if (epoch !== version.current) return;
      if (saved) { setError(`Your changes were saved, but new report files were not started: ${errorMessage(cause, "try Submit report again.")}`); return; }
      const isConflict = (cause as { response?: { data?: { code?: string } } })?.response?.data?.code === "SALVAGE_REVISION_CONFLICT";
      setConflict(isConflict);
      setError(isConflict ? "This report changed on another device. Your edits are still here. Copy any changes you need, then reload the latest version before saving." : errorMessage(cause, "The request failed. Your changes have been kept. Please try again."));
    } finally {
      if (epoch === version.current) { mutation.current = false; setBusy(null); }
    }
  };

  const reload = () => {
    if (mutation.current || appendixMutation.current) return;
    if (dirtyRef.current && !window.confirm("Reload the latest saved report? Unsaved changes on this page will be discarded.")) return;
    void load(true);
  };
  const back = () => {
    if (mutation.current || appendixMutation.current) return;
    if (dirtyRef.current && !window.confirm("Leave this report? Unsaved changes will be lost.")) return;
    router.push("/reports");
  };
  const showProgress = () => {
    if (mutation.current || appendixMutation.current) return;
    if (dirtyRef.current && !window.confirm("Close preview and view progress? Unsaved changes will be lost.")) return;
    router.push(salvageStatusPath(reportId));
  };
  const download = async (fileId: string, kind: string) => {
    if (!report?.downloadable || processing || dirtyRef.current || mutation.current || appendixMutation.current || downloadLock.current) return;
    downloadLock.current = true; setDownloading(kind); setError(null);
    try {
      const result = await ReportsService.downloadReport(fileId);
      const url = URL.createObjectURL(result.blob);
      const link = document.createElement("a");
      link.href = url; link.download = result.filename || `salvage-${report.file_number}.${kind === "images" ? "zip" : kind}`;
      document.body.appendChild(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (cause) { setError(errorMessage(cause, "Download failed. Refresh the report status and try again.")); }
    finally { downloadLock.current = false; setDownloading(null); }
  };

  const editOff = !canEdit || conflict;
  const field = ([key, label, type, readOnly]: Field, source: Json = draft, change = update, prefix = "") => {
    const value = scalar(source[key]);
    const id = `salvage-${prefix}${key}`;
    const required = !prefix && REQUIRED_KEYS.has(key);
    const missing = required && showMissing && blankRequired(source, key);
    // The report's own drafted text (owner, 2026-12-05) is tagged until it is edited.
    const drafted = !prefix && key === "appraiser_comments" && isSoftwareDraft(key, source[key], draft.software_drafts);
    // Owner 2026-12-19: what a good report needs says "Recommended", amber with a note while
    // empty, never a blocker. "N/A" or "Unknown" typed on purpose is the appraiser's answer.
    const recommendedKind = !prefix && !readOnly && RECOMMENDED_KEYS.has(key);
    const recommended = recommendedKind && salvageBoxEmpty(source[key]);
    const standIn = !prefix && !missing && STAND_IN_KEYS.has(key) && salvageStandIn(source[key]);
    const suggested = recommended || standIn;
    // Every box carries one mark (owner 2026-12-19: "mark every box"): Software, Recommended or Optional, or a required box's red *.
    const mark = readOnly ? "none" : salvageBoxMark({ required, software: drafted, recommended: recommendedKind || standIn });
    const markId = drafted ? `${id}-draft` : `${id}-mark`;
    const describedBy = [missing ? `${id}-required` : "", suggested ? `${id}-recommended` : mark !== "none" ? markId : ""].filter(Boolean).join(" ") || undefined;
    const aria = { ...(required ? { "aria-required": true, "aria-invalid": missing || undefined } : {}), "aria-describedby": describedBy };
    // The "Required" note and the tags sit outside the label so the box keeps its own name.
    const name = <label htmlFor={id} className={required ? styles.requiredMark : undefined}>{label}</label>;
    return <div key={key} className={`${styles.field} ${type === "textarea" ? styles.wide : ""}`}>
      {mark !== "none" ? <span className={styles.labelLine}>{name}<BoxTag mark={mark} empty={suggested} id={markId} hidden={suggested} /></span> : name}
      {type === "textarea" ? <textarea id={id} value={value} readOnly={readOnly} disabled={!canEdit} placeholder={PLACEHOLDERS[key]} onChange={(event) => change(key, event.target.value)} {...aria} />
        : <input id={id} type={type || "text"} step={type === "number" ? "any" : undefined} min={type === "number" ? 0 : undefined}
          value={type === "date" ? value.slice(0, 10) : value} disabled={!canEdit} readOnly={readOnly} placeholder={PLACEHOLDERS[key]}
          onChange={(event) => change(key, type === "number" && event.target.value !== "" ? Number(event.target.value) : event.target.value)} {...aria} />}
      {missing ? <span id={`${id}-required`} className={styles.requiredNote}>Required</span> : null}
      {suggested ? <span id={`${id}-recommended`} className={styles.recommendedNote}>{standIn ? SALVAGE_STAND_IN_NOTE : SALVAGE_RECOMMENDED_NOTE}</span> : null}
    </div>;
  };
  const fields = (list: Field[]) => list.map((entry) => field(entry));
  const select = (key: string, label: string, options: readonly (readonly [string, string])[], blank = "Not specified") => {
    const value = scalar(draft[key]);
    // Keep an older free-text value choosable rather than showing it as blank.
    const all = value && !options.some(([option]) => option === value) ? [...options, [value, value] as const] : options;
    return <Choice id={`salvage-${key}`} label={label} value={value} options={all} onChange={(next) => update(key, next)} disabled={!canEdit} blank={blank} />;
  };

  const failed = report?.status === "error" || report?.generation_state === "error" || report?.workflow_stage === "error";
  const stage = report ? STAGES[report.workflow_stage || ""] || report.status.replaceAll("_", " ") : "Loading report";
  const valuation = object(draft.valuation);
  const assessment = isSalvageAssessmentV2(draft.assessment) ? draft.assessment : null;
  const photos = report?.imageUrls || [];
  // Damage loops are a saved report field: edited here, kept by Save changes,
  // drawn on the report photos and re-inspected by Research again.
  const damageMarks: SalvageDamageMark[] = Array.isArray(draft.damage_marks) ? draft.damage_marks as SalvageDamageMark[] : [];
  const openMarking = (index: number) => {
    if (!canEdit || conflict) return;
    setPhoto(null);
    setMarkingPhoto(index);
  };
  const analysis = object(draft.aiExtractedDetails);
  const units: SalvageUnit[] = Array.isArray(draft.additional_units) ? draft.additional_units as SalvageUnit[] : [];
  const currency = assessment ? "CAD" : scalar(draft.currency) || "CAD";
  const appendices = report?.appendices || [];
  const viewerCaption = photo !== null && Array.isArray(draft.photo_captions) ? scalar(draft.photo_captions[photo]) : "";

  if (report && !dirty && (processing || report.preview_available === false)) {
    return <main className={styles.page} aria-label="Salvage report workspace"><h1>Opening report progress</h1>
      <p role="status" className={styles.notice}>Your saved report continues in the progress workspace. The preview stays closed until you choose to open it.</p>
      <button type="button" className="app-button" onClick={showProgress}>View progress</button>
    </main>;
  }

  // The report's key figures: every unit's value, reserve and salvage value, and unit 1's repair estimate.
  const figuresOf = [draft as Json, ...units.map((unit) => unit as Json)].map((unit, index) => unitFigures(unit, index));
  const sum = (pick: (f: ReturnType<typeof unitFigures>) => number | null) => {
    const values = figuresOf.map(pick).filter((n): n is number => n !== null);
    return values.length ? round(values.reduce((a, b) => a + b, 0)) : null;
  };
  const valueLabel = figuresOf.every((f) => f.basis === "replacement") ? "Replacement Cost" : figuresOf.every((f) => f.basis === "acv") ? "Actual Cash Value" : "Value";
  const repairTotal = assessment ? researchedRepairTotal(draft) : repairTotals(draft).total;
  const unitName = scalar(draft.unit_label) || [draft.year, draft.make, draft.item_model].map(scalar).filter(Boolean).join(" ") || scalar(draft.item_type);
  const figures = [
    { label: "Recommended reserve", value: formatMoney(sum((f) => f.reserve), currency), note: "less the deductible", accent: true },
    { label: valueLabel, value: formatMoney(sum((f) => f.value), currency), note: "our opinion" },
    { label: "Salvage value", value: formatMoney(sum((f) => f.salvage), currency), note: "as is, where is" },
    { label: "Repair estimate", value: formatMoney(repairTotal, currency), note: units.length ? "unit 1" : "parts, labour and charges" },
    { label: "Units", value: String(units.length + 1), note: [scalar(draft.loss_status), ...units.map((u) => scalar(u.loss_status))].filter(Boolean).join(" · ") || undefined },
  ];
  const missingIn = (id: string) => (SECTION_REQUIRED[id] || []).filter((key) => !scalar(draft[key]).trim()).length;
  // The same test as each box's mark: a required box holding a stand-in, or an empty recommended box.
  const toAddIn = (id: string) => sectionRecommended(id, Boolean(assessment))
    .filter((key) => STAND_IN_KEYS.has(key) ? salvageStandIn(draft[key]) : salvageBoxEmpty(draft[key])).length;
  // Required boxes first ("2 left"); then the recommended ones ("3 to add"), which never block.
  const requiredStatus = (id: string): Pick<NavItem, "status" | "tone"> => {
    const left = missingIn(id);
    if (left) return { status: `${left} left`, tone: "need" };
    const toAdd = toAddIn(id);
    return toAdd ? { status: `${toAdd} to add`, tone: "suggest" } : { status: "✓", tone: "ok" };
  };
  const nav: NavItem[] = [
    { id: "salvage-section-claim", number: 1, label: "Report & claim", ...requiredStatus("salvage-section-claim") },
    { id: "salvage-section-cause", number: 2, label: "Cause of loss", ...requiredStatus("salvage-section-cause") },
    { id: "salvage-section-unit1", number: 3, label: `Unit 1${unitName ? ` · ${unitName}` : ""}`, ...requiredStatus("salvage-section-unit1") },
    { id: "salvage-section-units", number: 4, label: "More units", status: units.length ? String(units.length) : undefined },
    { id: "salvage-section-contacts", number: 5, label: "Appraiser & contacts", ...requiredStatus("salvage-section-contacts") },
    { id: "salvage-section-appendices", number: 6, label: "Appendices", status: appendices.length ? String(appendices.length) : undefined },
    { id: "salvage-section-notes", number: 7, label: "Notes & options" },
    { id: "salvage-section-files", number: 8, label: "Report files" },
  ];
  const meta = report ? [scalar(draft.file_number) || report.file_number, scalar(draft.claim_number), scalar(draft.insured_name), scalar(draft.company_name),
    `Report ${NUMBER_WORDS[Math.max(1, Math.floor(Number(draft.report_number) || 1)) - 1] || draft.report_number}`].filter(Boolean).join(" · ") : "Report review";
  const tone = failed ? styles.chipDanger : processing ? styles.chipInfo : report?.workflow_stage === "preview_ready" ? styles.chipReady : styles.chipNeutral;
  const hasDraft = Object.keys(draft).length > 0;
  const editing = hasDraft && Boolean(report) && (report?.preview_available !== false || dirty) && (!processing || dirty);
  // Anything the software drafted that the appraiser has not yet edited or checked.
  const softwareDrafts = editing && salvageHasSoftwareDrafts(draft, assessment ? { ...assessment.inputs, ...draft.assessment_inputs } : null);
  const resubmit = report ? ["pending_approval", "approved", "cancelled"].includes(report.status) : false;
  const primaryDisabled = !report || !canEdit || appendixBusy || conflict || refreshing || failed || !salvageHasPreview(report) || !SUBMITTABLE.includes(report.status);

  // Owner 2026-12-19: "make the mark damage button more obvious for users".
  const viewerLoops = photo === null ? 0 : photoLoops(damageMarks, photo).length;
  const photoTab = <>
    <p className={`${styles.muted} mb-3`}>To mark damage, click a photo, then <strong>Mark damage</strong> and draw a loop around each damaged area. Save changes keeps the loops and Research again inspects the marked areas. Captions print under each photo in the report (&ldquo;Photo 1. Identification plate.&rdquo;).</p>
    <PhotoCaptionGrid id="salvage-unit1-photos" photos={photos} captions={draft.photo_captions} onCaption={(value) => update("photo_captions", value)} marks={damageMarks}
      disabled={!canEdit} markOff={editOff} openLabel={(index) => `View photo ${index + 1}`} onOpen={setPhoto} altPrefix="Report photo" drafts={draft.software_drafts} />
  </>;
  const unitTabs = [
    { key: "details", label: "Details", content: <>
      {assessment ? <p className={`${styles.muted} mb-3`}>Year, make, model, VIN, condition and damage come from the research; change them in the Research tab.</p> : null}
      <div className={styles.fields}>
        {field(["unit_label", "Unit name"])}
        {assessment ? null : fields(ITEM_FIELDS)}
        {/* Research reads only a road vehicle's 17-character VIN; a machine's serial number is typed here. */}
        {assessment && !assessment.inputs.vin ? field(["vin", "VIN / serial number"]) : null}
        {fields(IDENTITY_FIELDS)}
        {assessment ? null : field(["item_condition", "Condition", "textarea"])}
      </div>
    </> },
    { key: "damage", label: "Inspection & damage", content: <div className={styles.fields}>
      <UnitInspectionField id="salvage-inspection_status" value={draft.inspection_status} change={update} disabled={editOff} />
      {select("is_repairable", "Repairable", REPAIRABLE)}
      {select("loss_status", "Status", LOSS)}
      {field(["repair_facility", "Repair facility"])}
      {assessment ? null : field(["damage_description", "Damage description", "textarea"])}
      {field(["pre_existing_damage", "Pre-existing damage", "textarea"])}
      {field(["damage_comments", "Damage comments", "textarea"])}
      {field(["inspection_comments", "Inspection comments", "textarea"])}
      {field(["repair_facility_comments", "Repair facility comments", "textarea"])}
    </div> },
    { key: "estimate", label: "Repair estimate", count: assessment ? undefined : rows(draft.repair_items).length + rows(draft.labour_breakdown).length, content: assessment ? <>
      <p className={`${styles.muted} mb-3`}>Parts, labour and other charges come from the research; change them in the Research tab. The amounts below are added to them in the report.</p>
      <div className={styles.fields}><UnitRepairFields prefix="unit1-" unit={draft} change={update} disabled={editOff} appendices={appendices} repair="extras" showRate /></div>
    </> : <>
      <RepairEstimateEditor draft={draft} update={update} disabled={editOff} currency={currency} />
      <div className={`${styles.fields} mt-4`}>
        <Choice id="unit1-repair_estimate_appendix" label="Full repair estimate in" value={draft.repair_estimate_appendix} options={appendixOptions(appendices)}
          onChange={(value) => update("repair_estimate_appendix", value)} disabled={editOff || !appendices.length} blank={appendices.length ? "Not attached" : "No appendices yet"} />
        <div className={`${styles.field} ${styles.wide}`}><span className={styles.labelLine}><label htmlFor="salvage-repair_notes">Estimate notes</label>
          <BoxTag mark={isSoftwareDraft("repair_notes", draft.repair_notes, draft.software_drafts) ? "software" : "optional"} id="salvage-repair_notes-mark" /></span>
          <textarea id="salvage-repair_notes" maxLength={4000} value={scalar(draft.repair_notes)} disabled={!canEdit} placeholder="GST is the responsibility of the insured. PST is not applicable."
            aria-describedby="salvage-repair_notes-mark" onChange={(event) => update("repair_notes", event.target.value)} /></div>
      </div>
    </> },
    { key: "value", label: "Valuation", content: <>
      {assessment ? <SalvageValueSources assessment={assessment} typedSalvage={money(draft.salvage_value)} onOpenResearch={() => {
        const tab = document.getElementById("salvage-unit1-tab-research");
        tab?.click(); tab?.focus();
      }} /> : null}
      <div className={styles.fields}>
        {assessment ? null : <>
          {field(["actual_cash_value", "Actual Cash Value", "number"])}
          {field(["replacement_cost", "Replacement Cost", "number"])}
          {field(["recommended_reserve", "Recommended reserve", "number"])}
        </>}
        <UnitValueFields prefix="unit1-" unit={draft} change={update} disabled={editOff} reserve={Boolean(assessment)} />
        {assessment ? null : <>
          {field(["currency", "Currency"])}
          {([["fairMarketValue", "Fair market value"], ["confidence_level", "Confidence"], ["summary", "Valuation summary", "textarea"]] as Field[])
            .map((entry) => field(entry, valuation, (key, value) => update("valuation", { ...valuation, [key]: value }), "valuation-"))}
        </>}
        {field(["replacement_cost_references", "References", "textarea"])}
      </div>
      <AcvWorksheetEditor id="salvage-acv" value={draft.acv_worksheet} onChange={(value) => update("acv_worksheet", value)} disabled={editOff} currency={currency}
        onUse={assessment ? undefined : (value) => update("actual_cash_value", value)}
        note={assessment ? "Each component's replacement cost × (1 − annual rate) for each year of age, rounded to the nearest $100. It prints as a worksheet beside the researched value." : undefined} />
    </> },
    { key: "photos", label: "Photos", count: photos.length, content: photoTab },
    ...(assessment ? [{ key: "research", label: "Research", content: <SalvageAssessmentEditor assessment={assessment} inputs={draft.assessment_inputs || assessment.inputs}
      disabled={editOff} onChange={(inputs) => update("assessment_inputs", inputs)} photos={photos} onViewPhoto={setPhoto} /> }] : []),
  ];

  return <main className={`${styles.page} ${styles.previewPage}`} aria-label="Salvage report workspace">
    <header className={styles.previewHeader}>
      <button className={styles.back} type="button" disabled={Boolean(busy) || appendixBusy} onClick={back}><ArrowLeft className="size-4" /> Reports</button>
      <div className={styles.headerTitle}>
        <h1>Salvage report preview <span className={`${styles.chip} ${tone}`}>{stage}</span></h1>
        <p className={styles.muted}>{meta}</p>
      </div>
      <div className={styles.actions}>
        {report ? <button type="button" className="app-button" disabled={!canEdit || appendixBusy || dirty || conflict || refreshing || failed} onClick={() => void run("research")}><RefreshCw className="size-4" /> Research again</button> : null}
        <button className="app-button" type="button" disabled={Boolean(busy) || appendixBusy} onClick={showProgress}>View progress</button>
        <button className="app-button" type="button" disabled={Boolean(busy) || appendixBusy || refreshing} onClick={reload}><RefreshCw className={`size-4 ${refreshing ? "animate-spin" : ""}`} /> {conflict ? "Reload latest" : "Refresh"}</button>
      </div>
    </header>
    {error ? <div role="alert" className={`${styles.notice} ${styles.error}`}>{error}{!report ? <button className="app-button mt-2" type="button" disabled={refreshing} onClick={reload}>Try again</button> : null}</div> : null}
    {notice ? <p role="status" className={`${styles.notice} ${styles.success}`}>{notice}</p> : null}
    {loading ? <p role="status" className={styles.notice}>Loading salvage report…</p> : report ? <>
      {processing || failed || report.decline_reason ? <section className={`${styles.notice} ${failed ? styles.error : ""}`} aria-label="Report status" aria-live="polite"><strong>{stage}</strong>
        <p>{salvageSystemText(report.workflow_message) || (processing ? "Your report is being processed. You can return here from Reports or Previews." : "")}</p>
        {processing ? <progress className={styles.progress} aria-label="Salvage processing progress" max={100} value={Math.max(0, Math.min(100, report.workflow_progress_percent || 0))} /> : null}
        {failed ? <><p className="mt-2">{salvageSystemText(report.job_error) || "Processing did not finish. Retry this report to keep its saved details and photos."}</p><button className="app-button mt-2" type="button" disabled={Boolean(busy) || appendixBusy || dirty} onClick={() => void run("retry")}>Retry processing</button></> : null}
        {report.decline_reason ? <p className="mt-2">Review note: {report.decline_reason}</p> : null}
      </section> : null}
      {softwareDrafts ? <p role="note" className={styles.notice}>Sections marked Software draft were written by the software from the photos. Check or edit them, then Save &amp; regenerate report.</p> : null}
      {hasDraft && (report.preview_available !== false || dirty) && (!processing || dirty) ? <FigureTiles figures={figures} /> : null}
      <div className={styles.layout}>
        {hasDraft ? <SectionNav items={nav} /> : null}
        <div className={styles.cards}>
          {hasDraft && (report.preview_available !== false || dirty) && (!processing || dirty) ? <>
            <PreviewCard id="salvage-section-claim" number={1} title="Report & claim" description="The front sheet: the report's number and dates, and the claim it is for.">
              <div className={`${styles.fields} ${styles.fourUp}`}>
                <label htmlFor="salvage-report_number" className={styles.field}>Report number
                  <select id="salvage-report_number" value={scalar(draft.report_number ?? 1)} disabled={!canEdit} onChange={(event) => update("report_number", Number(event.target.value) || 1)}>
                    {NUMBER_WORDS.map((word, index) => <option key={word} value={String(index + 1)}>Report {word}</option>)}
                  </select></label>
                {fields(CLAIM_FIELDS)}
                {field(["follow_up", "Follow-up"])}
              </div>
            </PreviewCard>
            <PreviewCard id="salvage-section-cause" number={2} title="Cause of loss & comments" description="Our opinion of the cause, and the comments the insurer reads first.">
              <div className={styles.fields}>{fields(CAUSE_FIELDS)}</div>
            </PreviewCard>
            <PreviewCard id="salvage-section-unit1" number={3} title={`Unit 1${unitName ? ` — ${unitName}` : ""}`}
              description={[scalar(draft.item_type), scalar(draft.vin) ? `VIN ${scalar(draft.vin)}` : "", scalar(draft.loss_status)].filter(Boolean).join(" · ") || "The first unit's details, damage, repair estimate, value and photos."}>
              <PreviewTabs id="salvage-unit1" label="Unit 1 sections" tabs={unitTabs} />
            </PreviewCard>
            <SalvageUnitsPreview number={4} units={units} onChange={(next) => update("additional_units", next)} disabled={editOff} appendices={appendices} currency={currency} />
            <PreviewCard id="salvage-section-contacts" number={5} title="Appraiser & contacts" description="Who appraised, and who the report is for.">
              <div className={styles.fields}>{fields(CONTACT_FIELDS)}</div>
              <div className={styles.signature}><AppraiserSignaturePad value={scalar(draft.appraiser_signature_data_url) || undefined} disabled={editOff}
                onChange={(value) => update("appraiser_signature_data_url", value ?? "")}
                description="Signs the Report Summary and the Certification in the PDF and Word report."
                signedText="Printed in the report once the preview is saved."
                emptyText="Left empty, the signature uploaded in Settings → Appraiser profile is used." /></div>
            </PreviewCard>
          </> : null}
          {!hasDraft ? <PreviewCard id="salvage-section-photos" title={`Photos (${photos.length})`}>{photoTab}</PreviewCard> : null}
          {/* Appendices change with their own requests; a pending preview edit keeps its base revision. */}
          <SalvageAppendicesPanel number={6} report={report} disabled={processing || Boolean(busy) || conflict || refreshing}
            beginMutation={() => {
              if (mutation.current || appendixMutation.current || fetching.current) return false;
              appendixMutation.current = true; setAppendixBusy(true); return true;
            }}
            endMutation={() => { appendixMutation.current = false; setAppendixBusy(false); }}
            onReport={(next) => setReport((old) => {
              if (!old || (next.reportId || next._id) !== (old.reportId || old._id) || Number(next.appendices_version || 0) <= Number(old.appendices_version || 0)) return old;
              // This endpoint owns appendices, not the preview revision, draft or
              // generation lifecycle. Its older full snapshot must not replace them.
              return { ...old, appendices: next.appendices || [], appendices_version: next.appendices_version,
                files_ready: false, downloadable: false, download_access: { ...object(old.download_access), allowed: false } };
            })} />
          {hasDraft && (report.preview_available !== false || dirty) && (!processing || dirty) ? <PreviewCard id="salvage-section-notes" number={7} title="Notes & options" description="Language, priority, the appraiser's notes and the saved report narrative.">
            <div className={styles.fields}>
              {select("language", "Report language", [["en", "English"], ["fr", "French"], ["es", "Spanish"]])}
              {select("priority_level", "Priority", [["High", "High"], ["Medium", "Medium"], ["Low", "Low"]])}
              {fields(NOTES_FIELDS)}
            </div>
            <SalvageReportContextEditor value={draft.report_context} language={scalar(draft.language)} disabled={editOff} onChange={(value) => update("report_context", value)} />
            <SalvageReportEnrichment value={draft.report_enrichment} language={scalar(draft.language)} dirty={dirty} />
            {!assessment && Object.keys(analysis).length ? <details className={styles.readOnly}><summary>Original analysis (read-only)</summary><dl className={`${styles.analysis} mt-3`}>{Object.entries(analysis).filter(([, value]) => typeof value === "string" || typeof value === "number").map(([key, value]) => <div key={key} className="contents"><dt>{key.replaceAll("_", " ")}</dt><dd>{scalar(value)}</dd></div>)}</dl></details> : null}
          </PreviewCard> : null}
          <PreviewCard id="salvage-section-files" number={8} title="Report files" description={dirty ? "Save your changes, then submit to create updated files." : report.downloadable ? "The files for this saved report." : processing ? "Files appear after generation, approval and release." : "Downloads open after the required approval and release."}>
            <div className={styles.actions}>{FILES.map(([kind, label]) => <button key={kind} type="button" className="app-button" disabled={!report.downloadable || !report.files?.[kind] || processing || dirty || Boolean(busy) || appendixBusy || Boolean(downloading)} onClick={() => void download(report.files![kind]!, kind)}>{downloading === kind ? <LoaderCircle className="size-4 animate-spin" /> : <Download className="size-4" />} {label}</button>)}</div>
          </PreviewCard>
        </div>
      </div>
      <footer className={styles.bar}>
        <span role="status" className={dirty ? styles.dirty : styles.barStatus}>{busy || appendixBusy ? "Please wait until this request finishes. Do not close the page." : dirty ? "Unsaved changes" : `Saved revision ${report.revision ?? "—"}`}</span>
        <div className={styles.barActions}>
          <button type="button" className="app-button" disabled={!dirty || Boolean(busy) || appendixBusy} onClick={reload}><Undo2 className="size-4" /> Discard changes</button>
          <button type="button" className="app-button" disabled={!canEdit || appendixBusy || !dirty || conflict || refreshing} onClick={() => void run("save")}><Save className="size-4" /> {busy === "save" ? "Saving…" : "Save changes"}</button>
          <button type="button" className="app-button app-button--primary" disabled={primaryDisabled} onClick={() => void run(dirty ? "regenerate" : "submit")}>
            {dirty ? <RefreshCw className="size-4" /> : <Send className="size-4" />} {busy === "regenerate" ? "Saving and regenerating…" : busy === "submit" ? "Submitting…" : dirty ? "Save & regenerate report" : resubmit ? "Resubmit report" : "Submit report"}</button>
        </div>
      </footer>
    </> : null}
    <dialog ref={dialog} className={styles.viewer} aria-label="Report photo viewer" onCancel={() => setPhoto(null)} onClose={() => setPhoto(null)}><div className={styles.actions}><p>Photo {photo === null ? "" : photo + 1} of {photos.length}</p>
      {photo !== null ? <div className={styles.markAction}>
        <button type="button" className={`app-button app-button--primary ${styles.markButton}`} disabled={!canEdit || conflict} aria-describedby="salvage-mark-hint"
          onClick={() => openMarking(photo)}><Lasso className="size-5" /> {viewerLoops ? "Edit damage loops" : "Mark damage"}</button>
        <span id="salvage-mark-hint" className={styles.markHint}>{!canEdit || conflict ? "This report can't be changed right now."
          : viewerLoops ? `${viewerLoops} damage ${viewerLoops === 1 ? "area" : "areas"} marked. Click to change them.` : "Draw a loop around each damaged area."}</span>
      </div> : null}
      <button type="button" className="app-button" onClick={() => setPhoto(null)} aria-label="Close photo"><X className="size-4" /></button></div>
      {photo !== null && photos[photo] ? <div className="relative mx-auto mt-3 w-fit"><img src={photos[photo]} alt={`Report photo ${photo + 1}`} style={{ margin: 0 }} /><DamageLoopOverlay loops={photoLoops(damageMarks, photo)} /></div> : null}
      {viewerCaption ? <p className={`${styles.muted} mt-2`}>Photo {(photo ?? 0) + 1}. {viewerCaption}</p> : null}</dialog>
    <ImageAnnotatorModal
      open={markingPhoto !== null}
      file={null}
      imageUrl={markingPhoto !== null ? photos[markingPhoto] : undefined}
      damageOnly
      defaultMode="damage"
      initialDamageLoops={markingPhoto !== null ? photoLoops(damageMarks, markingPhoto) : undefined}
      onClose={() => setMarkingPhoto(null)}
      onSave={(_, edit) => {
        if (markingPhoto === null) return;
        const index = markingPhoto;
        // Replaces this photo's loops; Save changes keeps them.
        update("damage_marks", marksWithLoops(damageMarks, index, edit.damageLoops));
        setMarkingPhoto(null);
        setPhoto(index);
      }}
    />
  </main>;
}
