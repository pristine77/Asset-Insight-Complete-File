/*
   Every repeated lot number is named at once (owner 2026-12-26). Submit used to
   name one, then the next after that was corrected (826263, 826147).
   The same words are used in the backend's utils and the website's lib.
*/
const MAX_LISTED = 10;

const display = (value: unknown) => String(value ?? "").trim().replace(/^(?:lot\s*#\s*|lot\s+|#\s*)/i, "").trim();
/** Two lot numbers are the same when their keys are: "Lot 12A" and "12a". */
export const lotNumberKey = (value: unknown) => display(value).toLowerCase();

export function findRepeatedLotNumbers(lotNumbers: readonly unknown[]): Array<{ key: string; number: string; lots: number }> {
  const uses = new Map<string, { key: string; number: string; lots: number }>();
  for (const value of lotNumbers) {
    const key = lotNumberKey(value);
    if (!key) continue;
    const use = uses.get(key);
    if (use) use.lots += 1;
    else uses.set(key, { key, number: display(value), lots: 1 });
  }
  return Array.from(uses.values())
    .filter((use) => use.lots > 1)
    .sort((a, b) => a.number.localeCompare(b.number, "en", { numeric: true }));
}

/** One sentence naming every lot number used more than once, or "" when none is. */
export function repeatedLotNumbersMessage(lotNumbers: readonly unknown[]): string {
  const repeated = findRepeatedLotNumbers(lotNumbers);
  if (!repeated.length) return "";
  if (repeated.length === 1) {
    return `Lot number ${repeated[0].number} is used on ${repeated[0].lots} lots. Give each lot its own number.`;
  }
  const listed = repeated.slice(0, MAX_LISTED).map((use) => `${use.number} (${use.lots} lots)`).join(", ");
  const more = repeated.length > MAX_LISTED ? `, and ${repeated.length - MAX_LISTED} more` : "";
  return `${repeated.length} lot numbers are used more than once: ${listed}${more}. Give each lot its own number.`;
}
