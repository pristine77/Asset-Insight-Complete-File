/**
 * Match the method order in the generated Asset report. Owner, 2026-12-01:
 * "FMV - Fair Market Value, FLV - Forced Liquidation Value, OLV - Orderly
 * Liquidation Value, TKV - Turn Key Value", in that order. FML is the saved code
 * for Fair Market Value; it is shown as FMV.
 */
export const VALUATION_METHOD_ORDER = ['FML', 'FLV', 'OLV', 'TKV'] as const;
export type AssetValuationMethod = typeof VALUATION_METHOD_ORDER[number];
/** Forced Liquidation stays the default tick on a new form (owner, 2026-11-28). */
export const DEFAULT_ASSET_VALUATION_METHOD: AssetValuationMethod = 'FLV';

export const VALUATION_METHOD_NAMES: Record<AssetValuationMethod, string> = {
  FML: 'Fair Market Value',
  FLV: 'Forced Liquidation Value',
  OLV: 'Orderly Liquidation Value',
  TKV: 'Turn Key Value',
};

function normalizedCode(value: unknown) {
  const code = String(value ?? '').trim().toUpperCase();
  return code === 'FMV' ? 'FML' : code;
}

/** The code people see: the saved "FML" is shown as "FMV". */
export function valuationMethodDisplayCode(value: unknown): string {
  const code = normalizedCode(value);
  return code === 'FML' ? 'FMV' : code;
}

/** Form label, e.g. "FMV – Fair Market Value". */
export function valuationMethodLabel(method: AssetValuationMethod): string {
  return `${valuationMethodDisplayCode(method)} – ${VALUATION_METHOD_NAMES[method]}`;
}

// Names saved on comparison-table records before 2026-12-01. A record still
// carrying one shows today's name; a name someone typed is kept as typed.
const LEGACY_DEFAULT_METHOD_NAMES = new Set([
  'fair market value (fml / fmv in use)',
  'fair market value',
  'trade value (tkv / kelly value)',
  'trade value',
  'trade-in value',
  'orderly liquidation value',
  'forced liquidation value',
]);

/** The name to show for a saved method record. */
export function valuationMethodDisplayName(method: unknown, savedName?: unknown): string {
  const saved = String(savedName ?? '').trim();
  if (saved && !LEGACY_DEFAULT_METHOD_NAMES.has(saved.toLowerCase())) return saved;
  return VALUATION_METHOD_NAMES[normalizedCode(method) as AssetValuationMethod] || saved;
}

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
  else if (name.includes('TURN KEY') || name.includes('TURNKEY') || name.includes('TRADE IN') || name.includes('TRADE VALUE')) method = 'TKV';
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
