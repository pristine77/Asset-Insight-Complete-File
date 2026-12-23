"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ExternalLink, FileText, ImageIcon, Plus, Trash2, Upload, X } from "lucide-react";
import {
  SalvageService, SALVAGE_INSPECTION_CHOICES, SALVAGE_LOSS_STATUSES, SALVAGE_MAX_ADDITIONAL_UNITS, SALVAGE_NOT_INSPECTED, SALVAGE_NOT_INSPECTED_NOTE,
  type SalvageAppendix, type SalvageDamageMark, type SalvageReport, type SalvageUnit,
} from "@/services/salvage";
import { isSalvageAssessmentV2 } from "@/lib/salvageAssessment";
import { salvageSystemText } from "@/lib/salvagePresentation";
import { isSoftwareDraft } from "@/lib/salvageSoftwareDrafts";
import { salvageBoxEmpty, salvageBoxMark } from "@/lib/salvageRecommendedFields";
import ImageAnnotatorModal from "@/components/forms/salvage/ImageAnnotatorModal";
import { marksWithLoops, photoLoops } from "./SalvageDamageLoops";
import SalvageAssessmentEditor from "./SalvageAssessmentEditor";
import {
  AcvWorksheetEditor, BoxTag, PhotoCaptionGrid, PreviewCard, PreviewTabs, formatMoney, object, percent, scalar, unitFigures, type Json,
} from "./SalvagePreviewParts";
import styles from "./SalvagePreviewWorkspace.module.css";
import { captureAuthSession, isAuthSessionCurrent } from "@/lib/auth-storage";

/*
  The full MCD Appraisals report in the Salvage preview (owner, 2026-11-01;
  laid out as cards and tabs on 2026-12-05):
    - Unit field groups shared by unit 1 and units 2 onward (identity,
      condition, repair extras, value), placed on the unit's tabs.
    - SalvageUnitsPreview: units 2 onward, each with the same tabs as unit 1;
      a unit keeps its saved photos and research (server-owned) and can have
      its loops and captions changed.
    - SalvageAppendicesPanel: uploaded PDFs and photos printed as Appendix A, B,
      C. Appendix changes save at once with their own requests, separate from
      Save changes, and mark the report files out of date.
*/

export type Change = (key: string, value: unknown) => void;
const numberOrNull = (raw: string) => (raw === "" ? null : Number(raw));
const errorMessage = (error: unknown, fallback: string) => {
  const value = error as { response?: { data?: { message?: string } }; message?: string };
  return salvageSystemText(value?.response?.data?.message || value?.message, fallback);
};

/*
  Every box carries one mark (owner 2026-12-19: "mark every box"; the rules
  are in lib/salvageRecommendedFields.ts): the red * of a required box, the
  Software tag a caller passes while the box holds the software's draft,
  "Recommended" or "Optional". The tag sits beside the label, outside it, so
  the box keeps its own name; it is also the box's description.
*/
type Kind = {
  /** A box the report needs (owner, 2026-12-05): red mark; Save names it when empty. */
  required?: boolean;
  /** A box a good report needs (owner 2026-12-19): amber while empty, never a blocker. */
  recommended?: boolean;
  /** Still as the software drafted it: tagged "Software draft" until edited. */
  software?: boolean;
};
function boxMark(id: string, value: unknown, { required, recommended, software }: Kind): { tag?: ReactNode; describedBy?: string } {
  const mark = salvageBoxMark({ required, recommended, software });
  return mark === "none" ? {} : { tag: <BoxTag mark={mark} empty={salvageBoxEmpty(value)} id={`${id}-mark`} />, describedBy: `${id}-mark` };
}
function BoxLabel({ id, label, required, tag }: { id: string; label: string; required?: boolean; tag?: ReactNode }) {
  const name = <label htmlFor={id} className={required ? styles.requiredMark : undefined}>{label}</label>;
  return tag ? <span className={styles.labelLine}>{name}{tag}</span> : name;
}
const joinIds = (...ids: (string | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

export function Text({ id, label, value, onChange, disabled, wide, area, placeholder, required, recommended, maxLength, software }: Kind & {
  id: string; label: string; value: unknown; onChange: (value: string) => void; disabled: boolean; wide?: boolean; area?: boolean; placeholder?: string;
  maxLength?: number;
}) {
  const mark = boxMark(id, value, { required, recommended, software });
  const aria = { ...(required ? { "aria-required": true } : {}), "aria-describedby": mark.describedBy };
  return <div className={`${styles.field} ${wide ? styles.wide : ""}`}><BoxLabel id={id} label={label} required={required} tag={mark.tag} />
    {area ? <textarea id={id} value={scalar(value)} disabled={disabled} placeholder={placeholder} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} {...aria} />
      : <input id={id} value={scalar(value)} disabled={disabled} placeholder={placeholder} maxLength={maxLength} onChange={(e) => onChange(e.target.value)} {...aria} />}
  </div>;
}
export function Money({ id, label, value, onChange, disabled, hint, max, software, recommended }: Omit<Kind, "required"> & {
  id: string; label: string; value: unknown; onChange: (value: number | null) => void; disabled: boolean; hint?: string; max?: number;
}) {
  const mark = boxMark(id, value, { recommended, software });
  return <div className={styles.field}><BoxLabel id={id} label={label} tag={mark.tag} />
    <input id={id} type="number" min={0} max={max} step="any" value={value === null || value === undefined ? "" : scalar(value)} disabled={disabled}
      aria-describedby={joinIds(mark.describedBy, hint ? `${id}-hint` : undefined)} onChange={(e) => onChange(numberOrNull(e.target.value))} />
    {hint ? <span id={`${id}-hint`} className={styles.hint}>{hint}</span> : null}
  </div>;
}
export function Choice({ id, label, value, options, onChange, disabled, blank = "Not specified", required, recommended, software }: Kind & {
  id: string; label: string; value: unknown; options: readonly (readonly [string, string])[]; onChange: (value: string) => void; disabled: boolean; blank?: string;
}) {
  const mark = boxMark(id, value, { required, recommended, software });
  return <div className={styles.field}><BoxLabel id={id} label={label} required={required} tag={mark.tag} />
    <select id={id} value={scalar(value)} disabled={disabled} aria-describedby={mark.describedBy} onChange={(e) => onChange(e.target.value)}>
      <option value="">{blank}</option>{options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
    </select>
  </div>;
}

export const REPAIRABLE = [["Yes", "Yes"], ["No", "No"], ["To Be Determined", "To Be Determined"]] as const;
export const VALUE_BASIS = [["acv", "Actual Cash Value"], ["replacement", "Replacement Cost"]] as const;
export const LOSS = SALVAGE_LOSS_STATUSES.map((status) => [status, status] as const);
export const appendixOptions = (appendices: SalvageAppendix[]) => appendices.map((a, index) => [a.id, `Appendix ${String.fromCharCode(65 + index)} — ${a.title}`] as const);

type Group = { prefix: string; unit: Json; change: Change; disabled: boolean };

/** Name, plate and policy lines of a unit (Details tab). */
export function UnitIdentityFields({ prefix, unit, change, disabled, omitLabel = false }: Group & { omitLabel?: boolean }) {
  return <>
    {omitLabel ? null : <Text id={`${prefix}unit_label`} label="Unit name" value={unit.unit_label} onChange={(v) => change("unit_label", v)} disabled={disabled} placeholder="Heavy Truck #807" />}
    <Text id={`${prefix}licence_plate`} label="Licence plate" value={unit.licence_plate} onChange={(v) => change("licence_plate", v)} disabled={disabled} />
    <Text id={`${prefix}limit_of_insurance`} label="Limit of insurance" value={unit.limit_of_insurance} onChange={(v) => change("limit_of_insurance", v)} disabled={disabled} />
    <Text id={`${prefix}coverage`} label="Coverage" value={unit.coverage} onChange={(v) => change("coverage", v)} disabled={disabled} />
    <Text id={`${prefix}deductible`} label="Deductible" value={unit.deductible} onChange={(v) => change("deductible", v)} disabled={disabled} />
    <Text id={`${prefix}hours`} label="Hour / kilometre reading" value={unit.hours} onChange={(v) => change("hours", v)} disabled={disabled} recommended />
  </>;
}

/** Whether the unit was inspected (owner 2026-12-23): it changes what the report certifies. */
export function UnitInspectionField({ id, value, change, disabled }: { id: string; value: unknown; change: Change; disabled: boolean }) {
  return <>
    <Choice id={id} label="Inspection" value={value} options={SALVAGE_INSPECTION_CHOICES} onChange={(v) => change("inspection_status", v)} disabled={disabled} blank="Inspected" />
    {value === SALVAGE_NOT_INSPECTED ? <p className={`${styles.muted} ${styles.wide}`}>{SALVAGE_NOT_INSPECTED_NOTE}</p> : null}
  </>;
}

/** Status and the damage notes the inspection adds (Inspection & damage tab). */
export function UnitConditionFields({ prefix, unit, change, disabled }: Group) {
  return <>
    <Choice id={`${prefix}loss_status`} label="Status" value={unit.loss_status} options={LOSS} onChange={(v) => change("loss_status", v)} disabled={disabled} />
    <Text id={`${prefix}pre_existing_damage`} label="Pre-existing damage" value={unit.pre_existing_damage} onChange={(v) => change("pre_existing_damage", v)} disabled={disabled} wide area />
    <Text id={`${prefix}damage_comments`} label="Damage comments" value={unit.damage_comments} onChange={(v) => change("damage_comments", v)} disabled={disabled} wide area />
  </>;
}

/**
 * The repair amounts a unit types (Repair estimate tab). repair: "all" asks
 * for parts and labour too (a unit without research), "extras" only
 * betterment, shop supplies, miscellaneous and taxes (research supplies parts
 * and labour), "none" when unit 1's own itemized estimate has them.
 */
export function UnitRepairFields({ prefix, unit, change, disabled, appendices, repair, showRate }: Group & {
  appendices: SalvageAppendix[]; repair: "all" | "extras" | "none";
  /** The betterment % applies to itemized parts: research lines, or unit 1's own list. */
  showRate: boolean;
}) {
  const summary = object(unit.repair_summary);
  const setSummary = (key: string, value: number | null) => change("repair_summary", { ...summary, [key]: value });
  // What the software drafted for this unit (unit 1's are the report's own).
  const drafted = (field: "repair_notes" | "tax_rate") => isSoftwareDraft(field, unit[field], unit.software_drafts);
  // A typed amount, even 0, wins over its rate; a blank one uses the rate.
  const rateHint = (rate: unknown) => (percent(rate) !== null ? "Leave blank to use the rate." : undefined);
  return <>
    {repair === "all" ? <>
      <Money id={`${prefix}parts`} label="Parts" value={summary.parts} onChange={(v) => setSummary("parts", v)} disabled={disabled} />
      <Money id={`${prefix}labour`} label="Labour" value={summary.labour} onChange={(v) => setSummary("labour", v)} disabled={disabled} />
    </> : null}
    {showRate && repair !== "none" ? <Money id={`${prefix}betterment_rate`} label="Betterment on parts (%)" value={unit.betterment_rate} max={100}
      onChange={(v) => change("betterment_rate", v)} disabled={disabled} hint="Taken off each itemized part." /> : null}
    {repair !== "none" ? <>
      <Money id={`${prefix}betterment`} label="Less betterment" value={summary.betterment} onChange={(v) => setSummary("betterment", v)} disabled={disabled}
        hint={showRate ? "An amount here wins over the %." : undefined} />
      <Money id={`${prefix}shop_supplies_rate`} label="Shop supplies (% of labour)" value={unit.shop_supplies_rate} max={100}
        onChange={(v) => change("shop_supplies_rate", v)} disabled={disabled} hint="Used when no shop supplies amount is typed." />
      <Money id={`${prefix}shop_supplies`} label="Shop supplies" value={summary.shop_supplies} onChange={(v) => setSummary("shop_supplies", v)} disabled={disabled}
        hint={rateHint(unit.shop_supplies_rate)} />
      <Money id={`${prefix}miscellaneous`} label="Miscellaneous" value={summary.miscellaneous} onChange={(v) => setSummary("miscellaneous", v)} disabled={disabled} />
      <Money id={`${prefix}tax_rate`} label="Tax rate (%)" value={unit.tax_rate} max={100} software={drafted("tax_rate")}
        onChange={(v) => change("tax_rate", v)} disabled={disabled} hint="Drafted from the province; used when no tax amount is typed." />
      <Money id={`${prefix}taxes`} label="Taxes" value={summary.taxes} onChange={(v) => setSummary("taxes", v)} disabled={disabled} hint={rateHint(unit.tax_rate)} />
    </> : null}
    <Choice id={`${prefix}repair_estimate_appendix`} label="Full repair estimate in" value={unit.repair_estimate_appendix} options={appendixOptions(appendices)}
      onChange={(v) => change("repair_estimate_appendix", v)} disabled={disabled || !appendices.length} blank={appendices.length ? "Not attached" : "No appendices yet"} />
    <Text id={`${prefix}repair_notes`} label="Estimate notes" value={unit.repair_notes} onChange={(v) => change("repair_notes", v)} disabled={disabled} wide area maxLength={4000}
      placeholder="GST is the responsibility of the insured. PST is not applicable." software={drafted("repair_notes")} />
  </>;
}

/** Value basis, reserve and salvage value (Valuation tab). */
export function UnitValueFields({ prefix, unit, change, disabled, reserve = true }: Group & { reserve?: boolean }) {
  return <>
    <Choice id={`${prefix}value_basis`} label="Value basis" value={unit.value_basis} options={VALUE_BASIS} onChange={(v) => change("value_basis", v)} disabled={disabled} blank="Actual Cash Value (default)" />
    {reserve ? <Money id={`${prefix}appraiser_reserve`} label="Recommended reserve" value={unit.appraiser_reserve} onChange={(v) => change("appraiser_reserve", v)} disabled={disabled} hint="Less the deductible." /> : null}
    <Text id={`${prefix}salvage_value`} label="Salvage value" value={unit.salvage_value} onChange={(v) => change("salvage_value", v)} disabled={disabled} placeholder="N/A, or an amount" />
  </>;
}

/** A researched unit's identity, condition and damage come from its Research tab, as on unit 1. */
const RESEARCHED = new Set<string>(["year", "make", "item_model", "vin", "item_condition"]);
const UNIT_DETAILS = [
  ["item_type", "Type"], ["year", "Year"], ["make", "Make"], ["item_model", "Model"], ["vin", "VIN / serial number"], ["item_condition", "Condition"],
] as const;
/** What identifies each unit, as for unit 1 (lib/salvageRecommendedFields.ts). */
const UNIT_RECOMMENDED = new Set<string>(["year", "make", "item_model", "vin"]);

/** Units 2 onward, each laid out like unit 1. */
export function SalvageUnitsPreview({ units, onChange, disabled, appendices, number, currency = "CAD" }: {
  units: SalvageUnit[]; onChange: (units: SalvageUnit[]) => void; disabled: boolean; appendices: SalvageAppendix[];
  number?: number | string; currency?: string;
}) {
  const [marking, setMarking] = useState<{ unit: number; photo: number } | null>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const keyOf = (unit: SalvageUnit, index: number) => unit.id || `new-${index}`;
  const set = (index: number, key: string, value: unknown) => onChange(units.map((unit, i) => (i === index ? { ...unit, [key]: value } : unit)));
  const move = (index: number, by: number) => {
    const next = [...units];
    const [unit] = next.splice(index, 1);
    next.splice(index + by, 0, unit);
    onChange(next);
  };
  const toggle = (key: string) => setOpen((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const markingUnit = marking ? units[marking.unit] : null;
  return <PreviewCard id="salvage-section-units" number={number} title="More units"
    description="Each unit prints on its own pages and in the unit schedule with totals."
    actions={<button type="button" className="app-button" disabled={disabled || units.length >= SALVAGE_MAX_ADDITIONAL_UNITS}
      onClick={() => { setOpen((current) => new Set(current).add(`new-${units.length}`)); onChange([...units, { research: false }]); }}><Plus className="size-4" /> Add unit</button>}>
    {!units.length ? <p className={styles.muted}>This report has one unit. A unit added here has no photos; units with photos are added when the report is created.</p>
      : <div className={styles.unitList}>{units.map((unit, index) => {
        const number = index + 2;
        const prefix = `unit${number}-`;
        const key = keyOf(unit, index);
        const isOpen = open.has(key);
        const photos = unit.imageUrls || [];
        const marks: SalvageDamageMark[] = Array.isArray(unit.damage_marks) ? unit.damage_marks : [];
        const figures = unitFigures(unit as Json, number - 1);
        const name = unit.unit_label || [unit.year, unit.make, unit.item_model].filter(Boolean).join(" ") || "New unit";
        const facts = [unit.loss_status, unit.inspection_status === SALVAGE_NOT_INSPECTED ? "not inspected (stolen)" : "", `${photos.length} photo${photos.length === 1 ? "" : "s"}`, unit.assessment ? "researched" : ""].filter(Boolean).join(" · ");
        const change: Change = (field, value) => set(index, field, value);
        const u = unit as Json;
        const assessment = isSalvageAssessmentV2(unit.assessment) ? unit.assessment : null;
        // Research reads only a road vehicle's 17-character VIN; a serial number stays a box here.
        const inDetails = (field: string) => !assessment || !RESEARCHED.has(field) || (field === "vin" && !assessment.inputs.vin);
        return <div key={key} className={styles.unitPanel}>
          <div className={styles.unitRow}>
            <span className={styles.unitNumber} aria-hidden="true">{number}</span>
            <div className={styles.unitMeta}><strong>Unit {number} — {name}</strong><small>{facts}</small></div>
            <span className={styles.unitValue}>{figures.value === null ? "Value not set" : `${figures.basis === "replacement" ? "RC" : "ACV"} ${formatMoney(figures.value, currency)}`}</span>
            <div className={styles.unitActions}>
              <button type="button" className="app-button" aria-expanded={isOpen} aria-controls={`${prefix}panel`} onClick={() => toggle(key)}>{isOpen ? "Close" : "Edit"}</button>
              <button type="button" className={styles.iconButton} aria-label={`Move unit ${number} up`} disabled={disabled || index === 0} onClick={() => move(index, -1)}><ArrowUp className="size-4" /></button>
              <button type="button" className={styles.iconButton} aria-label={`Move unit ${number} down`} disabled={disabled || index === units.length - 1} onClick={() => move(index, 1)}><ArrowDown className="size-4" /></button>
              <button type="button" className={styles.iconButton} aria-label={`Remove unit ${number}`} disabled={disabled} onClick={() => {
                if (window.confirm(`Remove unit ${number}${unit.unit_label ? ` (${unit.unit_label})` : ""} from this report? Its photos stay stored but will not print.`)) onChange(units.filter((_, i) => i !== index));
              }}><Trash2 className="size-4" /></button>
            </div>
          </div>
          <div id={`${prefix}panel`} hidden={!isOpen} className={styles.unitBody}>
            <PreviewTabs id={`${prefix}tabs`} label={`Unit ${number} sections`} tabs={[
              { key: "details", label: "Details", content: <>
                {assessment ? <p className={`${styles.muted} mb-3`}>Year, make, model, condition and damage come from the research; change them in this unit&apos;s Research tab.</p> : null}
                <div className={styles.fields}>
                <Text id={`${prefix}unit_label`} label="Unit name" value={unit.unit_label} onChange={(v) => change("unit_label", v)} disabled={disabled} placeholder="Semi Trailer #01 (Lead)" />
                {UNIT_DETAILS.filter(([field]) => inDetails(field)).map(([field, label]) => <Text key={field} id={`${prefix}${field}`} label={label} value={unit[field]} onChange={(v) => change(field, v)} disabled={disabled} recommended={UNIT_RECOMMENDED.has(field)} />)}
                <UnitIdentityFields prefix={prefix} unit={u} change={change} disabled={disabled} omitLabel />
                </div>
              </> },
              { key: "damage", label: "Inspection & damage", content: <div className={styles.fields}>
                <UnitInspectionField id={`${prefix}inspection_status`} value={unit.inspection_status} change={change} disabled={disabled} />
                <Choice id={`${prefix}is_repairable`} label="Repairable" value={unit.is_repairable} options={REPAIRABLE} onChange={(v) => change("is_repairable", v)} disabled={disabled} />
                <Text id={`${prefix}repair_facility`} label="Repair facility" value={unit.repair_facility} onChange={(v) => change("repair_facility", v)} disabled={disabled} />
                <UnitConditionFields prefix={prefix} unit={u} change={change} disabled={disabled} />
                {assessment ? null : <Text id={`${prefix}damage_description`} label="Description of damage" value={unit.damage_description} onChange={(v) => change("damage_description", v)} disabled={disabled} wide area recommended />}
                <Text id={`${prefix}inspection_comments`} label="Inspection comments" value={unit.inspection_comments} onChange={(v) => change("inspection_comments", v)} disabled={disabled} wide area />
              </div> },
              { key: "estimate", label: "Repair estimate", content: <>
                {unit.assessment ? <p className={`${styles.muted} mb-3`}>Parts and labour come from this unit&apos;s research; change them in its Research tab.</p> : null}
                <div className={styles.fields}><UnitRepairFields prefix={prefix} unit={u} change={change} disabled={disabled} appendices={appendices} repair={unit.assessment ? "extras" : "all"} showRate={Boolean(unit.assessment)} /></div>
              </> },
              { key: "value", label: "Valuation", content: <>
                <div className={styles.fields}>
                  <Money id={`${prefix}actual_cash_value`} label="Actual Cash Value (our opinion)" value={unit.actual_cash_value} onChange={(v) => change("actual_cash_value", v)} disabled={disabled} />
                  <Money id={`${prefix}replacement_cost`} label="Replacement Cost" value={unit.replacement_cost} onChange={(v) => change("replacement_cost", v)} disabled={disabled} />
                  <UnitValueFields prefix={prefix} unit={u} change={change} disabled={disabled} />
                  <Text id={`${prefix}replacement_cost_references`} label="References" value={unit.replacement_cost_references} onChange={(v) => change("replacement_cost_references", v)} disabled={disabled} wide area placeholder="Kijiji, Marketbook.ca, dealers" />
                </div>
                <AcvWorksheetEditor id={`${prefix}acv`} value={unit.acv_worksheet} onChange={(v) => change("acv_worksheet", v)} disabled={disabled} currency={currency}
                  onUse={(v) => change("actual_cash_value", v)} />
              </> },
              { key: "photos", label: "Photos", count: photos.length, content: <>
                <p className={`${styles.muted} mb-3`}>Captions print under each photo. Choose a photo to mark or change its damage loops.</p>
                <PhotoCaptionGrid id={`${prefix}photos`} photos={photos} captions={unit.photo_captions} onCaption={(v) => change("photo_captions", v)} marks={marks} disabled={disabled} drafts={unit.software_drafts}
                  openLabel={(photo) => `Mark damage on unit ${number} photo ${photo + 1}`} onOpen={(photo) => { if (!disabled) setMarking({ unit: index, photo }); }} altPrefix={`Unit ${number} photo`} />
                <label className="mt-3 inline-flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={unit.research === true} disabled={disabled || !photos.length} onChange={(e) => change("research", e.target.checked)} />
                  Research the market for this unit on Research again
                </label>
              </> },
              // The unit's own research, as on unit 1 (owner 2026-12-23). Mounted only while the unit is open.
              ...(assessment ? [{ key: "research", label: "Research", content: isOpen ? <SalvageAssessmentEditor assessment={assessment} unitNumber={number}
                inputs={unit.assessment_inputs || assessment.inputs} disabled={disabled} onChange={(inputs) => change("assessment_inputs", inputs)} photos={photos}
                onViewPhoto={(photo) => { if (!disabled) setMarking({ unit: index, photo }); }} /> : null }] : []),
            ]} />
          </div>
        </div>;
      })}</div>}
    <ImageAnnotatorModal
      open={marking !== null}
      file={null}
      imageUrl={marking && markingUnit ? (markingUnit.imageUrls || [])[marking.photo] : undefined}
      damageOnly
      defaultMode="damage"
      initialDamageLoops={marking && markingUnit ? photoLoops((markingUnit.damage_marks || []) as SalvageDamageMark[], marking.photo) : undefined}
      onClose={() => setMarking(null)}
      onSave={(_, edit) => {
        if (!marking || !markingUnit) return;
        set(marking.unit, "damage_marks", marksWithLoops((markingUnit.damage_marks || []) as SalvageDamageMark[], marking.photo, edit.damageLoops));
        setMarking(null);
      }}
    />
  </PreviewCard>;
}

/** The most appendices one report holds (the server's SALVAGE_MAX_APPENDICES). */
export const SALVAGE_MAX_APPENDICES = 20;
/** One appendix waiting to be attached. */
type NewAppendix = { key: number; title: string; note: string; file: File | null };
let newAppendixKey = 0;
const newAppendix = (): NewAppendix => ({ key: ++newAppendixKey, title: "", note: "", file: null });

/** Uploaded documents printed as appendices; each change saves at once. */
export function SalvageAppendicesPanel({ report, disabled, onReport, beginMutation, endMutation, number }: {
  report: SalvageReport; disabled: boolean; onReport: (report: SalvageReport) => void;
  beginMutation?: () => boolean; endMutation?: () => void; number?: number | string;
}) {
  const appendices = report.appendices || [];
  // Owner 2026-12-19: "add attachement to allow more than with a + sign for more".
  const [rows, setRows] = useState<NewAppendix[]>(() => [newAppendix()]);
  const [edits, setEdits] = useState<Record<string, { title: string; note: string }>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const version = Number(report.appendices_version || 0);
  const reportId = report.reportId || report._id;
  const request = useRef<symbol | null>(null);
  useEffect(() => () => { request.current = null; }, []);

  /** Runs one appendix change; true when the server accepted it. */
  async function act(work: () => Promise<{ data: SalvageReport }>, done: string): Promise<boolean> {
    if (disabled || request.current || (beginMutation && !beginMutation())) return false;
    const operation = Symbol();
    const session = captureAuthSession();
    request.current = operation;
    const current = () => request.current === operation && isAuthSessionCurrent(session);
    setBusy(true); setMessage(null);
    try {
      const response = await work();
      if (!current()) return false;
      onReport(response.data); setMessage({ error: false, text: done }); return true;
    }
    catch (error) {
      if (current()) setMessage({ error: true, text: errorMessage(error, "The appendices could not be changed. Reload and try again.") });
      return false;
    }
    finally {
      if (request.current === operation) { request.current = null; setBusy(false); endMutation?.(); }
    }
  }
  const listed = (next: SalvageAppendix[]) => next.map((a) => ({ id: a.id, title: edits[a.id]?.title ?? a.title, note: edits[a.id]?.note ?? a.note }));
  const reorder = (index: number, by: number) => {
    const next = [...appendices];
    const [entry] = next.splice(index, 1);
    next.splice(index + by, 0, entry);
    void act(() => SalvageService.updateAppendices(reportId, listed(next), version), "Order saved.");
  };
  const off = disabled || busy;
  const changeRow = (key: number, change: Partial<NewAppendix>) => setRows((all) => all.map((row) => row.key === key ? { ...row, ...change } : row));
  const removeRow = (key: number) => setRows((all) => all.length > 1 ? all.filter((row) => row.key !== key) : [newAppendix()]);
  const room = SALVAGE_MAX_APPENDICES - appendices.length - rows.length;
  const ready = rows.filter((row) => row.file);
  const canAttach = ready.length > 0 && ready.every((row) => row.title.trim());

  /*
    Sends each chosen file in turn. The server takes one file per request and
    moves the appendices version on each time, so every upload carries the
    version the one before it returned. Attached rows leave the list; one the
    server refuses stays, with its reason, and the rest wait for another try.
  */
  async function attachAll() {
    const queue = rows.filter((row) => row.file);
    if (!queue.length || disabled || request.current || (beginMutation && !beginMutation())) return;
    const operation = Symbol();
    const session = captureAuthSession();
    request.current = operation;
    const current = () => request.current === operation && isAuthSessionCurrent(session);
    setBusy(true); setMessage(null);
    let next = version;
    let attached = 0;
    try {
      for (const row of queue) {
        let response: { data: SalvageReport };
        try { response = await SalvageService.addAppendix(reportId, row.file!, { title: row.title.trim(), note: row.note.trim() }, next); }
        catch (error) {
          if (current()) {
            const reason = errorMessage(error, "The appendices could not be changed. Reload and try again.");
            setMessage({ error: true, text: queue.length > 1 ? `${attached ? `${attached} attached. ` : ""}"${row.title.trim()}" was not attached: ${reason}` : reason });
          }
          return;
        }
        if (!current()) return;
        onReport(response.data);
        next = Number(response.data.appendices_version ?? next + 1);
        attached += 1;
        removeRow(row.key);
      }
      setMessage({ error: false, text: attached === 1 ? "Appendix attached." : `${attached} appendices attached.` });
    }
    finally {
      if (request.current === operation) { request.current = null; setBusy(false); endMutation?.(); }
    }
  }

  return <PreviewCard id="salvage-section-appendices" number={number} title="Appendices"
    description="Repair estimates, invoices, quotes, guide printouts or photos of paperwork, printed after the report as Appendix A, B, C. Changes here save at once.">
    {appendices.length ? <div className={styles.unitList}>{appendices.map((appendix, index) => {
      const letter = String.fromCharCode(65 + index);
      const edit = edits[appendix.id];
      const changed = edit && (edit.title !== appendix.title || edit.note !== appendix.note);
      return <div key={appendix.id} className={styles.unitPanel}>
        <div className={styles.unitRow}>
          <span className={styles.unitNumber} aria-hidden="true">{letter}</span>
          <div className={styles.unitMeta}><strong>{appendix.kind === "pdf" ? <FileText className="mr-1 inline size-4" /> : <ImageIcon className="mr-1 inline size-4" />}Appendix {letter} · {appendix.title}</strong>
            <small>{appendix.pageCount} page{appendix.pageCount === 1 ? "" : "s"}{appendix.filename ? ` · ${appendix.filename}` : ""}</small></div>
          <div className={styles.unitActions}>
            <a className="app-button" href={appendix.url} target="_blank" rel="noreferrer"><ExternalLink className="size-4" /> Open</a>
            <button type="button" className={styles.iconButton} aria-label={`Move appendix ${letter} up`} disabled={off || index === 0} onClick={() => reorder(index, -1)}><ArrowUp className="size-4" /></button>
            <button type="button" className={styles.iconButton} aria-label={`Move appendix ${letter} down`} disabled={off || index === appendices.length - 1} onClick={() => reorder(index, 1)}><ArrowDown className="size-4" /></button>
            <button type="button" className={styles.iconButton} aria-label={`Remove appendix ${letter}`} disabled={off} onClick={() => {
              if (window.confirm(`Remove Appendix ${letter} (${appendix.title}) from the report?`)) void act(() => SalvageService.updateAppendices(reportId, listed(appendices.filter((a) => a.id !== appendix.id)), version), "Appendix removed.");
            }}><Trash2 className="size-4" /></button>
          </div>
        </div>
        <div className={`${styles.fields} ${styles.unitBody}`}>
          <Text id={`appendix-${appendix.id}-title`} label="Title" required value={edit?.title ?? appendix.title} disabled={off} onChange={(v) => setEdits((all) => ({ ...all, [appendix.id]: { title: v, note: all[appendix.id]?.note ?? appendix.note } }))} />
          <Text id={`appendix-${appendix.id}-note`} label="Note" value={edit?.note ?? appendix.note} disabled={off} onChange={(v) => setEdits((all) => ({ ...all, [appendix.id]: { title: all[appendix.id]?.title ?? appendix.title, note: v } }))} />
          {changed ? <div className="flex items-end"><button type="button" className="app-button app-button--primary" disabled={off || !edit.title.trim()}
            onClick={() => void act(() => SalvageService.updateAppendices(reportId, listed(appendices), version), "Appendix saved.").then((ok) => { if (ok) setEdits((all) => { const next = { ...all }; delete next[appendix.id]; return next; }); })}>Save title and note</button></div> : null}
        </div>
      </div>;
    })}</div> : <p className={styles.muted}>No appendices yet.</p>}
    <div className={styles.addPanel}>
      <strong className="text-sm">{rows.length > 1 ? "Add appendices" : "Add an appendix"}</strong>
      <p className={styles.muted}>A PDF (up to 60 pages) or a photo, fitted to A4 and listed in the contents. Use + to add more than one.</p>
      {rows.map((row, index) => {
        // The first row keeps the ids it always had; each one after it is numbered.
        const n = index + 1;
        const id = index ? `appendix-new-${n}` : "appendix-new";
        const letter = String.fromCharCode(65 + appendices.length + index);
        return <div key={row.key} className={rows.length > 1 ? styles.addRow : undefined}>
          {rows.length > 1 ? <div className={styles.addRowHead}>
            <span>Appendix {letter}</span>
            <button type="button" className={styles.iconButton} aria-label={`Remove new appendix ${letter}`} disabled={off} onClick={() => removeRow(row.key)}><X className="size-4" /></button>
          </div> : null}
          <div className={`${styles.fields} mt-2`}>
            <Text id={`${id}-title`} label="Title" required value={row.title} onChange={(v) => changeRow(row.key, { title: v })} disabled={off} placeholder="Repair estimate — Unit 1" />
            <Text id={`${id}-note`} label="Note" value={row.note} onChange={(v) => changeRow(row.key, { note: v })} disabled={off} placeholder="From the repair facility, 27 Oct" />
            <div className={styles.field}><span className={styles.requiredMark}>File</span>
              <input type="file" aria-label={index ? `Appendix file ${n}` : "Appendix file"} accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,image/heic,image/heif" disabled={off}
                onChange={(e) => {
                  const chosen = e.target.files?.[0] || null;
                  changeRow(row.key, { file: chosen, ...(chosen && !row.title.trim() ? { title: chosen.name.replace(/\.[a-z0-9]+$/i, "").slice(0, 120) } : {}) });
                }} />
            </div>
          </div>
        </div>;
      })}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="app-button app-button--primary" disabled={off || !canAttach}
          onClick={() => void attachAll()}><Upload className="size-4" /> {busy ? "Uploading…" : ready.length > 1 ? `Attach ${ready.length}` : "Attach"}</button>
        <button type="button" className="app-button" aria-label="Add another appendix" title="Add another appendix" disabled={off || room <= 0}
          onClick={() => setRows((all) => [...all, newAppendix()])}><Plus className="size-4" /> Add another</button>
        {ready.length && !canAttach ? <small className={styles.muted}>Give each chosen file a title to attach it.</small> : null}
        {room <= 0 ? <small className={styles.muted}>A report can have up to {SALVAGE_MAX_APPENDICES} appendices.</small> : null}
      </div>
    </div>
    {message ? <p role={message.error ? "alert" : "status"} className={`${styles.notice} ${message.error ? styles.error : ""} mt-3`}>{message.text}</p> : null}
  </PreviewCard>;
}
