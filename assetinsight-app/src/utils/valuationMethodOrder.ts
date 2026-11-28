/*
 * Owner, 2026-11-28: Forced Liquidation first ("make it first in reports too").
 * The Asset form lists FLV, TKV, OLV, FML, and the generated reports list the
 * methods they selected in that order (the server's ASSET_VALUATION_REPORT_ORDER),
 * so the preview shows them the same way, whatever order they were ticked in.
 */
export const VALUATION_METHOD_ORDER = ['FLV', 'TKV', 'OLV', 'FML'] as const;

function methodRank(value: unknown) {
  const method = String(value ?? '').trim().toUpperCase();
  // FMV is the server's name for FML (Fair Market Value).
  const index = (VALUATION_METHOD_ORDER as readonly string[]).indexOf(method === 'FMV' ? 'FML' : method);
  return index < 0 ? VALUATION_METHOD_ORDER.length : index;
}

/**
 * Put methods (codes, or saved records with `codeOf`) in VALUATION_METHOD_ORDER.
 * Display order only: nothing is added or removed, and an unknown entry keeps its
 * place relative to the others, after the known ones.
 */
export function sortValuationMethods<T>(values: readonly T[], codeOf: (value: T) => unknown = (value) => value): T[] {
  // Array.prototype.sort is stable, so equal ranks keep their saved order.
  return [...values].sort((left, right) => methodRank(codeOf(left)) - methodRank(codeOf(right)));
}

/**
 * Saved comparison-table records in display order, each with its index in the
 * saved array so an edit made on a reordered card still updates its own record.
 */
export function orderValuationRecords<T extends { method?: unknown }>(records: readonly T[]) {
  return sortValuationMethods(records.map((record, index) => ({ record, index })), ({ record }) => record?.method);
}
