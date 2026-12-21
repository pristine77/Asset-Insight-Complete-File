import type { SalvageAssessmentV2, SalvageComparableEvidence, SalvageValueConclusion } from "./salvageAssessment";

/*
  Where a Salvage report's values come from (owner 2026-12-20, file 11111: "I see
  the comparables now but I dont see how it affect our report"; "each adjustment
  line is now summed and used for final valuation. It needs to link together").

  Each listing a value uses: its price, its adjustment lines, its adjusted price.
  The value is the middle (median) of those adjusted prices. Listings are
  numbered as the report's market evidence table numbers them: the pre-loss
  ones first, then the as-is ones, fully checked ones first in each
  (buildSalvageMarketView on the server keeps the same order).
*/

/** amount is null for a difference the software could not price ("Not priced"). */
export interface SalvageValueAdjustmentLine { description: string; amount: number | null; software: boolean }
export interface SalvageValueSourceLine {
  number: number;
  id: string;
  title: string;
  /** Location and kilometres or hours, when known. */
  place: string;
  basis: "sold" | "asking" | "other";
  notVerified: boolean;
  /** The price before adjustments, in CAD. */
  price: number | null;
  adjustments: SalvageValueAdjustmentLine[];
  adjustedPrice: number | null;
}
export interface SalvageValueSource {
  amount: number | null;
  status: SalvageValueConclusion["status"];
  /** True when the value is the middle of the listed comparables' adjusted prices. */
  fromComparables: boolean;
  lines: SalvageValueSourceLine[];
  low: number | null;
  high: number | null;
}
export interface SalvageValueSources {
  preLoss: SalvageValueSource;
  asIs: SalvageValueSource;
  deductions: { key: "fees" | "transport" | "storage" | "disposal"; amount: number; software: boolean }[];
  netRecovery: number | null;
  /** Listings the research found that no value uses. */
  unused: number;
  found: number;
}

const FROM_COMPARABLES = new Set(["supported", "provisional", "limited_evidence"]);
const finite = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);

function used(value: SalvageValueConclusion, pool: Map<string, SalvageComparableEvidence>): SalvageComparableEvidence[] {
  if (!FROM_COMPARABLES.has(value.status)) return [];
  const listed = [...new Set(value.comparableIds || [])].map((id) => pool.get(id)).filter((item): item is SalvageComparableEvidence => Boolean(item));
  return [...listed.filter((item) => item.eligible !== false), ...listed.filter((item) => item.eligible === false)];
}

function line(item: SalvageComparableEvidence, number: number): SalvageValueSourceLine {
  const adjustments = (item.adjustments || []).map((adjustment) => ({ description: adjustment.description || "Adjustment",
    amount: finite(adjustment.amount), software: adjustment.estimate === "software" }));
  const adjustedPrice = finite(item.adjustedPrice);
  const price = adjustedPrice === null ? finite(item.price)
    : Math.round((adjustedPrice - adjustments.reduce((sum, adjustment) => sum + (adjustment.amount ?? 0), 0)) * 100) / 100;
  const usage = finite(item.odometer) === null ? "" : `${(item.odometer as number).toLocaleString("en-CA")} ${item.odometerUnit === "hr" ? "hours" : item.odometerUnit || ""}`.trim();
  return {
    number, id: item.id, title: item.title || "Comparable",
    place: [item.location, usage].filter(Boolean).join(" · "),
    basis: item.priceBasis === "sold" ? "sold" : item.priceBasis === "asking" ? "asking" : "other",
    notVerified: item.eligible === false && item.verification !== "appraiser_supplied",
    price, adjustments, adjustedPrice,
  };
}

export function salvageValueSources(assessment: SalvageAssessmentV2): SalvageValueSources {
  const pool = new Map<string, SalvageComparableEvidence>();
  for (const item of [...(assessment.comparables || []), ...(assessment.candidates || [])]) if (item?.id && !pool.has(item.id)) pool.set(item.id, item);
  const { preLoss, asIs } = assessment.valuations;
  const pre = used(preLoss, pool), sales = used(asIs, pool);
  const source = (value: SalvageValueConclusion, items: SalvageComparableEvidence[], offset: number): SalvageValueSource => ({
    amount: finite(value.amount), status: value.status, fromComparables: items.length > 0, low: finite(value.low), high: finite(value.high),
    lines: items.map((item, index) => line(item, offset + index + 1)),
  });
  const costs = assessment.netRecovery?.deductions || ({} as SalvageAssessmentV2["netRecovery"]["deductions"]);
  const deductions = (["fees", "transport", "storage", "disposal"] as const).flatMap((key) => {
    const cost = costs[key];
    return cost && finite(cost.amount) !== null ? [{ key, amount: cost.amount as number, software: cost.estimate === "software" }] : [];
  });
  return {
    preLoss: source(preLoss, pre, 0), asIs: source(asIs, sales, pre.length), deductions,
    netRecovery: finite(assessment.netRecovery?.total), found: pool.size, unused: Math.max(0, pool.size - pre.length - sales.length),
  };
}
