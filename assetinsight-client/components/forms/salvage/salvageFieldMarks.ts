import { salvageBoxMark } from "@/lib/salvageRecommendedFields";

/*
  The mark beside each box name on the Salvage create forms (owner
  2026-12-19: "Yes, mark every box"; rules in lib/salvageRecommendedFields.ts):
  the red * of a box the report needs, "Recommended" (amber while empty,
  quiet once filled) or "Optional". Nothing on a new form is filled by the
  software yet, so no box here carries the Software tag. Drawn by CSS after the
  label text, so each box keeps its own name in tests.
*/
const TAG = "after:ml-2 after:inline-block after:px-2 after:text-[11px] after:leading-5";
const REQUIRED = "after:ml-0.5 after:text-[var(--app-danger)] after:content-['*']";
const RECOMMENDED = `${TAG} after:rounded-full after:border after:border-[var(--app-warning-border)] after:bg-[var(--app-warning-soft)] after:font-bold after:text-[var(--app-warning)] after:content-['Recommended']`;
const RECOMMENDED_DONE = `${TAG} after:rounded-full after:border after:border-[var(--app-border)] after:font-semibold after:text-[var(--app-text-muted)] after:content-['Recommended']`;
const OPTIONAL = "after:ml-2 after:inline-block after:text-[11px] after:font-medium after:leading-5 after:text-[var(--app-text-muted)] after:content-['Optional']";

/** The label classes that draw a box's mark; `fixed` boxes the appraiser cannot type in carry none. */
export function salvageLabelMark({ required = false, recommended = false, empty = false, fixed = false }:
  { required?: boolean; recommended?: boolean; empty?: boolean; fixed?: boolean }): string {
  if (fixed) return "";
  if (required) return REQUIRED;
  const mark = salvageBoxMark({ recommended });
  return mark === "recommended" ? (empty ? RECOMMENDED : RECOMMENDED_DONE) : OPTIONAL;
}
