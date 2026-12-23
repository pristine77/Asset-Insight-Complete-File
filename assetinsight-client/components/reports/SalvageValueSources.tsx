"use client";

import type { ReactNode } from "react";
import { ArrowRight } from "lucide-react";
import type { SalvageAssessmentV2 } from "@/lib/salvageAssessment";
import { salvageValueSources, type SalvageValueSource } from "@/lib/salvageValueSources";
import { formatMoney } from "./SalvagePreviewParts";
import styles from "./SalvagePreviewWorkspace.module.css";

/*
  The Valuation tab's "Where the values come from" box (owner 2026-12-20, file
  11111): each comparable's price, its adjustment lines and its adjusted price,
  then the middle of those prices, which is the value the report prints. The
  numbers match the report's market evidence table (lib/salvageValueSources).
*/

const COSTS = { fees: "Selling fees", transport: "Transport", storage: "Storage", disposal: "Disposal" } as const;
const signed = (value: number) => `${value > 0 ? "+" : ""}${formatMoney(value)}`;

function howWorkedOut(source: SalvageValueSource): string {
  if (source.fromComparables) {
    const basis = new Set(source.lines.map((line) => line.basis));
    const kind = basis.size === 1 && basis.has("asking") ? "asking " : basis.size === 1 && basis.has("sold") ? "sold " : "";
    return source.lines.length === 1 ? `The adjusted ${kind}price of 1 comparable` : `Middle (median) of ${source.lines.length} adjusted ${kind}prices`;
  }
  if (source.status === "software_estimate") return "Software estimate: no comparable qualified";
  if (source.status === "appraiser_override") return "Appraiser override entered in Research";
  return "Not established";
}

function ValueTable({ id, heading, source, result, children }: { id: string; heading: string; source: SalvageValueSource; result: string; children?: ReactNode }) {
  return <div className={styles.valueBlock}>
    <div className={styles.valueBlockHead}><h3 id={`${id}-heading`}>{heading}</h3><span className={styles.muted}>{howWorkedOut(source)}</span></div>
    <table className={styles.valueTable} aria-labelledby={`${id}-heading`}>
      <tbody>
        {source.lines.flatMap((line) => [
          <tr key={line.id}>
            <td className={styles.valueIndex}>{line.number}</td>
            <td>{line.title}{line.place ? <small>{line.place}</small> : null}</td>
            <td>{line.notVerified ? <span className={styles.notVerifiedTag}>Not verified</span> : null}</td>
            <td className={styles.valueAmount}>{formatMoney(line.price)}</td>
          </tr>,
          ...line.adjustments.map((adjustment, index) => <tr key={`${line.id}-adj-${index}`} className={styles.valueAdj}>
            <td /><td>{adjustment.description}{adjustment.software ? <span className={styles.draftTag}>Software</span> : null}</td><td />
            <td className={styles.valueAmount}>{adjustment.amount === null ? "Not priced" : signed(adjustment.amount)}</td>
          </tr>),
          ...(line.adjustments.length ? [<tr key={`${line.id}-adjusted`} className={styles.valueSubtotal}>
            <td /><td>Comparable {line.number} adjusted price</td><td /><td className={styles.valueAmount}>{formatMoney(line.adjustedPrice)}</td>
          </tr>] : []),
        ])}
        <tr className={styles.valueResult}>
          <td /><td>{result}</td><td /><td className={styles.valueAmount}>{source.amount === null ? "Not established" : formatMoney(source.amount)}</td>
        </tr>
        {children}
      </tbody>
    </table>
  </div>;
}

export default function SalvageValueSources({ assessment, typedSalvage = null, onOpenResearch }: {
  assessment: SalvageAssessmentV2;
  /** A salvage value typed on the Valuation tab, which the report prints instead. */
  typedSalvage?: number | null;
  onOpenResearch?: () => void;
}) {
  const sources = salvageValueSources(assessment);
  const notInspected = assessment.inputs.inspectionStatus === "not_inspected_stolen";
  const notVerified = [...sources.preLoss.lines, ...sources.asIs.lines].filter((line) => line.notVerified).length;
  const usedCount = sources.preLoss.lines.length + sources.asIs.lines.length;
  return <section className={`${styles.section} ${styles.valueSources}`} aria-labelledby="salvage-value-sources-heading">
    <h2 id="salvage-value-sources-heading">Where the values come from</h2>
    <ValueTable id="salvage-value-preloss" heading="Pre-loss value" source={sources.preLoss} result="Actual Cash Value in the report" />
    {notInspected && sources.asIs.amount === null ? <p className={styles.muted}>No salvage value: the unit was not inspected (stolen).</p>
      : <ValueTable id="salvage-value-asis" heading="Salvage value (as is)" source={sources.asIs} result="Salvage value">
      {sources.deductions.map((cost) => <tr key={cost.key} className={styles.valueMinus}>
        <td /><td>Less {COSTS[cost.key].toLowerCase()}{cost.software ? <span className={styles.draftTag}>Software</span> : null}</td><td />
        <td className={styles.valueAmount}>{formatMoney(-cost.amount)}</td>
      </tr>)}
      {sources.deductions.length ? <tr className={styles.valueResult}>
        <td /><td>Net recovery</td><td /><td className={styles.valueAmount}>{sources.netRecovery === null ? "Not established" : formatMoney(sources.netRecovery)}</td>
      </tr> : null}
    </ValueTable>}
    {typedSalvage !== null ? <p className={styles.muted}>The report prints the salvage value typed on this tab ({formatMoney(typedSalvage)}) instead of {formatMoney(sources.asIs.amount)}.</p> : null}
    <div className={styles.valueFoot}>
      <p className={styles.muted}>
        {notVerified ? `${notVerified} of the ${usedCount} comparables are not fully checked, so the values are Low confidence. ` : ""}
        {sources.unused ? `${sources.unused} other listing${sources.unused === 1 ? " was" : "s were"} found and not used. ` : ""}
        To change a value, edit the comparables or their adjustments in Research, or enter an appraiser override there.
      </p>
      {onOpenResearch ? <button type="button" className="app-button" onClick={onOpenResearch}>See all {sources.found} in Research <ArrowRight className="size-4" aria-hidden="true" /></button> : null}
    </div>
  </section>;
}
