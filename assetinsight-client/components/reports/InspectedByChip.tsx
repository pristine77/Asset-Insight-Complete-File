/*
   WHO INSPECTED EACH LOT OF A MERGED REPORT (owner 2026-12-18)

   "When multiple people are inspecting the same contract and merged ... it
   should be grouped together by each person. Also, put a little label on each
   lot of the person that did the lot." The merge saves the inspector's name on
   each lot (merge_inspected_by) only when two or more people's reports were
   merged; the website shows it here, and the owner chose no label in the
   Word, PDF and Excel files.
*/

const NAME_MAX = 160;

/** The inspector's name a merge saved on the lot, or "". */
export function lotInspectedBy(lot: unknown): string {
  const value = (lot as { merge_inspected_by?: unknown } | null | undefined)?.merge_inspected_by;
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
}

export type InspectorRun = {
  name: string;
  /** Index of the run's first lot. */
  start: number;
  count: number;
  firstLabel: string;
  lastLabel: string;
};

/**
 * One entry per lot index: the run of consecutive lots by the same inspector
 * that the lot belongs to, or undefined when the lot carries no name.
 */
export function inspectorRuns(lots: unknown[], label: (lot: unknown, index: number) => string): Array<InspectorRun | undefined> {
  const runs: Array<InspectorRun | undefined> = new Array(lots.length);
  let current: InspectorRun | undefined;
  lots.forEach((lot, index) => {
    const name = lotInspectedBy(lot);
    if (!name) {
      current = undefined;
      return;
    }
    if (!current || current.name !== name) {
      current = { name, start: index, count: 0, firstLabel: label(lot, index), lastLabel: "" };
    }
    current.count += 1;
    current.lastLabel = label(lot, index);
    runs[index] = current;
  });
  return runs;
}

/** "Lots 11 to 30 (20 lots)", shown beside the inspector's name. */
export function inspectorRunRange(run: InspectorRun): string {
  if (run.count === 1) return `Lot ${run.firstLabel}`;
  return `Lots ${run.firstLabel} to ${run.lastLabel} (${run.count} lots)`;
}

export function InspectedByChip({ name, className = "" }: { name: string; className?: string }) {
  if (!name) return null;
  return (
    <span
      title={`Inspected by ${name}`}
      aria-label={`Inspected by ${name}`}
      className={`inline-flex min-w-0 max-w-full items-center rounded-full border border-[var(--app-border)] bg-[var(--app-accent-soft)] px-2 py-0.5 text-[11px] font-semibold leading-4 text-[var(--app-accent)] ${className}`}
    >
      <span className="truncate">{name}</span>
    </span>
  );
}
