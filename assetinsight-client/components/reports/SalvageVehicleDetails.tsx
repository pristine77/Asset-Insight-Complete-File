"use client";

import { useId } from "react";
import type { SalvageVehicleDetails as VehicleDetails, SalvageVehicleField } from "@/lib/salvageAssessment";
import styles from "./SalvagePreviewWorkspace.module.css";
import { BoxTag } from "./SalvagePreviewParts";
import type { SalvageBoxMark } from "@/lib/salvageRecommendedFields";

/* What identifies the vehicle and what research starts from (lib/salvageRecommendedFields.ts). */
const RECOMMENDED = new Set(["year", "make", "model", "vin", "odometer"]);

type Props = {
  details: VehicleDetails;
  overrides?: Record<string, string | null>;
  disabled: boolean;
  onChange: (overrides: Record<string, string | null>) => void;
  onViewPhoto?: (index: number) => void;
  photoCount?: number;
};

function photoIndex(photoId: string, count: number): number | null {
  const match = /^photo-(\d+)$/.exec(photoId);
  if (!match) return null;
  const index = Number(match[1]) - 1;
  return Number.isInteger(index) && index >= 0 && index < count ? index : null;
}

/** Workbook labels define the field list. Saved evidence, VIN decoding and owner edits supply values. */
export default function SalvageVehicleDetails({ details, overrides = {}, disabled, onChange, onViewPhoto, photoCount = 0 }: Props) {
  const prefix = useId();
  const effective = (field: SalvageVehicleField) => Object.hasOwn(overrides, field.key) ? overrides[field.key] : field.value;
  const manual = (field: SalvageVehicleField) => Object.hasOwn(overrides, field.key) || field.status === "manual";
  const missing = details.fields.filter((field) => !effective(field)).length;
  const renderField = (field: SalvageVehicleField) => {
    const inputId = `${prefix}-${encodeURIComponent(field.key)}`;
    const value = effective(field) ?? "";
    const selectOptions = field.key === "odometerUnit" ? ["km", "mi", "hr"] : field.type === "checkbox" ? ["Yes", "No"] : field.key === "category" ? field.options || [] : [];
    const options = [...new Set([...selectOptions, ...(value && !selectOptions.includes(value) ? [value] : [])])];
    const status = manual(field) ? value ? "User entered" : "Cleared by user"
      : field.status === "conflict" ? "Conflicting image evidence — review required"
        : field.status === "decoded" && value ? "From the VIN (NHTSA decoder)"
        : !value || field.status === "unknown" ? "Cannot find from image" : "Read from image";
    const change = (raw: string) => {
      if (!disabled) onChange({ ...overrides, [field.key]: raw === "" ? null : raw });
    };
    // Every box carries one mark (owner 2026-12-19): a value the software read or decoded until the appraiser changes it, else its kind.
    const mark: SalvageBoxMark = !manual(field) && value && field.status !== "unknown" ? "software" : RECOMMENDED.has(field.key) ? "recommended" : "optional";
    const describedBy = `${inputId}-mark ${inputId}-status`;
    return <div key={field.key} className={styles.vehicleField}>
      <div className={styles.field}>
        <span className={styles.labelLine}><label className={styles.vehicleLabel} htmlFor={inputId}>{field.label}</label>
          <BoxTag mark={mark} empty={!value} id={`${inputId}-mark`} softwareLabel={field.status === "conflict" ? "Software – check" : "Read by software"} /></span>
        {selectOptions.length > 0 ? <select id={inputId} value={value} disabled={disabled} aria-describedby={describedBy} onChange={(event) => change(event.target.value)}>
          <option value="">Cannot find from image</option>{options.map((option) => <option value={option} key={option}>{field.key === "odometerUnit" ? option === "km" ? "Kilometres (km)" : option === "mi" ? "Miles (mi)" : option === "hr" ? "Hours (hr)" : option : option}</option>)}
        </select> : <input id={inputId} value={value} disabled={disabled} placeholder="Cannot find from image"
          aria-describedby={describedBy} maxLength={field.key === "vin" ? 17 : 1000}
          list={field.options?.length ? `${inputId}-options` : undefined}
          inputMode={field.type === "number" || field.key === "year" || field.key === "odometer" ? "decimal" : "text"}
          autoCapitalize={field.key === "vin" || field.key === "serialNumber" ? "characters" : "sentences"}
          spellCheck={field.key === "vin" || field.key === "serialNumber" ? false : undefined}
          onChange={(event) => change(field.key === "vin" ? event.target.value.toUpperCase() : event.target.value)} />}
        {!selectOptions.length && field.options?.length ? <datalist id={`${inputId}-options`}>{field.options.map((option) => <option key={option} value={option} />)}</datalist> : null}
      </div>
      <p id={`${inputId}-status`} className={`${styles.vehicleStatus} ${!manual(field) && field.status === "conflict" ? styles.vehicleConflict : ""}`}>{status}</p>
      {field.key === "category" && Object.hasOwn(overrides, field.key) && overrides[field.key] !== details.category ? <p className={styles.vehicleStatus}>Save to update the vehicle-type specification fields. Saving does not run paid research.</p> : null}
      {field.evidence.length > 0 ? <details className={styles.vehicleEvidence}>
        <summary>Image evidence ({field.evidence.length})</summary>
        <ul>{field.evidence.map((source, index) => {
          const originalIndex = photoIndex(source.photoId, photoCount);
          return <li key={`${source.photoId}-${index}`}>
            {onViewPhoto && originalIndex !== null ? <button type="button" className={styles.evidencePhotoButton}
              aria-label={`View photo ${originalIndex + 1} for ${field.label}`} onClick={() => onViewPhoto(originalIndex)}>Photo {originalIndex + 1}</button>
              : <span>{source.photoId}</span>}
            <span> — {source.evidence || source.value}</span>
            {!source.accepted ? <p>Not accepted: {source.rejectionReason || "Insufficient readable evidence"}</p> : null}
          </li>;
        })}</ul>
      </details> : null}
    </div>;
  };
  const core = details.fields.filter((field) => !field.key.startsWith("spec:"));
  const specific = details.fields.filter((field) => field.key.startsWith("spec:"));
  return <section className={styles.section} aria-labelledby={`${prefix}-heading`}>
    <div className={styles.sectionHeading}><h2 id={`${prefix}-heading`}>{details.fields.some((field) => field.status === "decoded") ? "Vehicle details from photos and VIN" : "Vehicle details from photos"}</h2><span className={styles.muted}>{missing} of {details.fields.length} fields not established</span></div>
    <p className={`${styles.muted} mb-3`}>The VIN decoder can fill details missing from photos. Check the VIN or serial plate, engine and odometer or hour-meter readings. Your corrections appear as “User entered”.</p>
    {details.warnings.length ? <ul className={`${styles.notice} mb-3`} aria-label="Vehicle evidence warnings">{details.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul> : null}
    <div className={styles.vehicleFields}>{core.map(renderField)}</div>
    {specific.length ? <div className={styles.vehicleSpecs}><h3>Vehicle-type specifications{details.category ? ` · ${details.category}` : ""}</h3>
      <p className={`${styles.muted} mb-3`}>Fields follow the vehicle catalogue. The catalogue does not supply or infer values.</p>
      <div className={styles.vehicleFields}>{specific.map(renderField)}</div></div> : null}
  </section>;
}
