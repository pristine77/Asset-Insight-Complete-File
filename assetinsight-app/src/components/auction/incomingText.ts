/*
  Text helpers for the Incoming contract cards (owner, 2026-12-04: "fix the
  Incoming contract cards"). Auctioneer sends some event titles in capitals
  ("LINKED EVENT FOR C#826062 - LINKED TO EVENT REGINA WEEKLY AUCTION SALE"),
  which read as shouting on a phone; and a contract's customer is often its
  consignor too, which printed the same name twice.
*/

// Joining words that stay lower case inside a title.
const SMALL_WORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'by', 'for', 'from', 'in', 'into', 'of', 'on', 'or',
  'per', 'the', 'to', 'via', 'vs', 'with',
]);
// Short words that are words, not codes such as SK, AB or IH.
const SHORT_WORDS = new Set([
  'a', 'am', 'an', 'as', 'at', 'be', 'by', 'do', 'go', 'he', 'if', 'in', 'is', 'it', 'me',
  'my', 'no', 'of', 'on', 'or', 'so', 'to', 'up', 'we',
]);

/**
 * Title case for text written wholly in capitals; any text with a lower-case
 * letter is returned as it is. Words with digits (C#826062, R0310, 8360R),
 * two-letter codes (SK, IH) and words without a vowel (GMC, JCB) keep their
 * capitals.
 */
export function readableCase(value: string): string {
  const letters = value.replace(/[^A-Za-z]/g, '');
  if (letters.length < 4 || letters !== letters.toUpperCase()) return value;
  let first = true;
  return value
    .split(/(\s+)/)
    .map((token) => {
      if (!token.trim() || /\d/.test(token)) {
        if (/[A-Za-z0-9]/.test(token)) first = false;
        return token;
      }
      return token.replace(/[A-Za-z]+(?:['’][A-Za-z]+)*/g, (word) => {
        const lower = word.toLowerCase();
        const isFirst = first;
        first = false;
        if (word.length <= 2 && !SHORT_WORDS.has(lower)) return word;
        if (!/[aeiouy]/i.test(word)) return word;
        if (!isFirst && SMALL_WORDS.has(lower)) return lower;
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      });
    })
    .join('');
}

/** Same person or company, ignoring case and spacing. */
export function sameName(a?: string | null, b?: string | null): boolean {
  const clean = (value?: string | null) => (value || '').trim().replace(/\s+/g, ' ').toLowerCase();
  return !!clean(a) && clean(a) === clean(b);
}

/** False for blanks and placeholders such as "N/A" or "-" (a card had shown "N/A" as its event). */
export function hasValue(value?: string | null): value is string {
  const text = (value || '').trim();
  return !!text && !/^(n\/?a|none|null|-+|—)$/i.test(text);
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}
