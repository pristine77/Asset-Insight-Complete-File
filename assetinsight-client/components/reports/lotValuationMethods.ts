export type LotValuationMethodDetail = {
  method?: unknown;
  fullName?: unknown;
  percentage?: unknown;
};

export type LotValuationLine = {
  method: string;
  fullName: string;
  percentage: number | null;
  value: number | null;
};

// Owner, 2026-12-01: "FMV - Fair Market Value, FLV - Forced Liquidation Value,
// OLV - Orderly Liquidation Value, TKV - Turn Key Value", in that order. The Asset
// form lists them so, and the generated reports list the methods they selected in
// that order (the server's ASSET_VALUATION_REPORT_ORDER), so the preview shows them
// the same way, whatever order they were ticked in. FLV stays the default tick.
// FML is the saved code for Fair Market Value; it is shown as FMV.
export const VALUATION_METHOD_ORDER = ["FML", "FLV", "OLV", "TKV"] as const;

/** Names in VALUATION_METHOD_ORDER: the preview's method picker lists them in this order. */
export const METHOD_NAMES: Record<string, string> = {
  FML: "Fair Market Value",
  FLV: "Forced Liquidation Value",
  OLV: "Orderly Liquidation Value",
  TKV: "Turn Key Value",
};

/** The code people see: the saved "FML" is shown as "FMV". */
export function methodDisplayCode(value: unknown) {
  const method = normalizedMethod(value);
  return method === "FML" ? "FMV" : method;
}

/** Picker label, e.g. "FMV – Fair Market Value". */
export function methodPickerLabel(method: string) {
  const name = METHOD_NAMES[normalizedMethod(method)];
  return name ? `${methodDisplayCode(method)} – ${name}` : methodDisplayCode(method);
}

// Names saved on comparison-table records before 2026-12-01. A record still
// carrying one shows today's name; a name someone typed is kept as typed.
const LEGACY_DEFAULT_METHOD_NAMES = new Set([
  "fair market value (fml / fmv in use)",
  "fair market value",
  "trade value (tkv / kelly value)",
  "trade value",
  "trade-in value",
  "orderly liquidation value",
  "forced liquidation value",
]);

/** The name to show for a saved method record. */
export function methodDisplayName(method: unknown, savedName?: unknown) {
  const code = normalizedMethod(method) === "FMV" ? "FML" : normalizedMethod(method);
  const saved = String(savedName ?? "").trim();
  if (saved && !LEGACY_DEFAULT_METHOD_NAMES.has(saved.toLowerCase())) return saved;
  return METHOD_NAMES[code] || saved;
}

function methodRank(value: unknown) {
  const method = normalizedMethod(value);
  // FMV is the server's name for FML (Fair Market Value).
  const index = (VALUATION_METHOD_ORDER as readonly string[]).indexOf(method === "FMV" ? "FML" : method);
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
 * saved array so an edit made on a reordered row still updates its own record.
 */
export function orderValuationRecords<T extends { method?: unknown }>(records: readonly T[]) {
  return sortValuationMethods(records.map((record, index) => ({ record, index })), ({ record }) => record?.method);
}

const CURRENCY_ALIASES: Record<string, string> = {
  "$": "USD",
  "US$": "USD",
  "C$": "CAD",
  "CA$": "CAD",
};

function normalizedMethod(value: unknown) {
  return String(value ?? "").trim().toUpperCase();
}

function finitePercentage(value: unknown) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number.parseFloat(String(value).replace("%", "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseLotEstimatedValue(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const normalized = String(value ?? "").replace(/,/g, "");
  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const parsed = Number.parseFloat(match[0]);
  return Number.isFinite(parsed) ? parsed : null;
}

export function buildLotValuationLines(
  estimatedValue: unknown,
  selectedMethods: unknown,
  methodDetails: unknown,
  includeComparisonTable?: boolean
): LotValuationLine[] {
  const details = Array.isArray(methodDetails)
    ? (methodDetails as LotValuationMethodDetail[])
    : [];
  const detailByMethod = new Map(
    details
      .map((detail) => [normalizedMethod(detail?.method), detail] as const)
      .filter(([method]) => Boolean(method))
  );
  const requestedMethods = Array.isArray(selectedMethods)
    ? selectedMethods.map(normalizedMethod)
    : [];
  const orderedMethods = Array.isArray(selectedMethods)
    ? (requestedMethods.length === 0 && includeComparisonTable === false ? ["FML"] : requestedMethods)
    : details.map((detail) => normalizedMethod(detail?.method));
  const baseValue = parseLotEstimatedValue(estimatedValue);

  // Listed in the report order, not the saved order (owner, 2026-12-01).
  return sortValuationMethods(Array.from(new Set(orderedMethods.filter(Boolean)))).map((method) => {
    const detail = detailByMethod.get(method);
    const percentage =
      finitePercentage(detail?.percentage) ?? (method === "FML" ? 100 : null);

    return {
      method,
      fullName: methodDisplayName(method, detail?.fullName) || method,
      percentage,
      value:
        baseValue === null || percentage === null
          ? null
          : (baseValue * percentage) / 100,
    };
  });
}

export function formatLotValuationValue(value: number | null, currency: unknown) {
  if (value === null || !Number.isFinite(value)) return "—";

  const rawCurrency = String(currency ?? "CAD").trim() || "CAD";
  const currencyCode = CURRENCY_ALIASES[rawCurrency] || rawCurrency.toUpperCase();
  if (/^[A-Z]{3}$/.test(currencyCode)) {
    try {
      return new Intl.NumberFormat("en-CA", {
        style: "currency",
        currency: currencyCode,
        maximumFractionDigits: 0,
      }).format(value);
    } catch {
      // Fall through to a readable value for legacy currency labels.
    }
  }

  const amount = new Intl.NumberFormat("en-CA", {
    maximumFractionDigits: 0,
  }).format(value);
  return rawCurrency.endsWith("$") ? `${rawCurrency}${amount}` : `${rawCurrency} ${amount}`;
}
