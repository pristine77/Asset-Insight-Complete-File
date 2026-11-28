/** Match the method order in the generated Asset report. */
export const VALUATION_METHOD_ORDER = ['FLV', 'TKV', 'OLV', 'FML'] as const;
export type AssetValuationMethod = typeof VALUATION_METHOD_ORDER[number];
export const DEFAULT_ASSET_VALUATION_METHOD = VALUATION_METHOD_ORDER[0];

/** Blank legacy draft selections used Fair Market Value when the table was off. */
export function restoreAssetValuationMethods(
  saved: readonly AssetValuationMethod[] | undefined,
  includeTable?: boolean,
): AssetValuationMethod[] {
  return Array.isArray(saved) && (saved.length > 0 || includeTable === true) ? [...saved] : ['FML'];
}

function methodRank(value: unknown) {
  const name = String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, ' ');
  let method = name;
  if (name === 'FMV' || name.includes('FAIR MARKET')) method = 'FML';
  else if (name.includes('FORCED LIQUIDATION') || name.includes('FORCED SALE')) method = 'FLV';
  else if (name.includes('ORDERLY LIQUIDATION')) method = 'OLV';
  else if (name.includes('TRADE IN') || name.includes('TRADE VALUE')) method = 'TKV';
  const index = (VALUATION_METHOD_ORDER as readonly string[]).indexOf(method);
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
export function orderValuationRecords<T extends { method?: unknown; code?: unknown; name?: unknown; fullName?: unknown }>(records: readonly T[]) {
  return sortValuationMethods(
    records.map((record, index) => ({ record, index })).filter(({ record }) => record && typeof record === 'object'),
    ({ record }) => record.method || record.code || record.name || record.fullName,
  );
}
