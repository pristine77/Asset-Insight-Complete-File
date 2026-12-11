import type { AuctioneerIncomingItem } from '../../services/auctioneerService';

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

/*
  Appraisals on the phone (2026-12-07): the same words the website's Incoming
  uses, so Riley reads one story on both. An Appraisal is worked as an Asset
  report and its approved, released PDF is sent back by the user.
*/
/**
 * Auctioneer 2.0 slow (2026-12-07): the server sent the last list it loaded
 * instead of an error. Says since when, and how to try again.
 */
export function staleListText(staleSince: string): string {
  const at = new Date(staleSince);
  const time = Number.isFinite(at.getTime())
    ? at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : '';
  return `Auctioneer 2.0 is slow to answer, so this is your list${time ? ` as of ${time}` : ''}. Pull down to check again.`;
}

/** "Dec 11" for a time the server sent, or '' when it is not a time. */
export function shortDate(value: string): string {
  const at = new Date(value);
  return Number.isFinite(at.getTime())
    ? at.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    : '';
}

/** "3 Schedule A items · Appraisal". */
export function appraisalScope(itemCount: number): string {
  return `${plural(itemCount, 'Schedule A item')} · Appraisal`;
}

/** "Also with: Riley, Sam" for an Appraisal pushed to several people, or null. */
export function alsoWithText(item: Pick<AuctioneerIncomingItem, 'alsoWith'>): string | null {
  const names = (item.alsoWith ?? []).map((person) => person.name || 'another user');
  return names.length ? `Also with: ${names.join(', ')}` : null;
}

/** An Appraisal's report on its way back to Auctioneer 2.0, in words, or null. */
export function appraisalReturnText(item: Pick<AuctioneerIncomingItem, 'salvageReturn'>): string | null {
  const value = item.salvageReturn;
  switch (value?.state) {
    case 'awaiting_approval':
      return 'You can send the report to Auctioneer 2.0 once it is approved and released. If several people work this Appraisal, merge their reports first.';
    case 'ready':
      return 'The report is approved and released. Send it to Auctioneer 2.0 when you are ready; it finishes the Appraisal for everyone it was pushed to.';
    case 'pending':
    case 'sending':
      return 'Sending the approved report to Auctioneer 2.0…';
    case 'sent':
      return value.withAnotherReport
        ? 'Done: this Appraisal went back to Auctioneer 2.0 with another report (the merged one, or the first one returned).'
        : 'The approved report is filed on the contract in Auctioneer 2.0.';
    case 'failed':
      return value.error || 'The approved report could not be sent to Auctioneer 2.0.';
    default:
      return null;
  }
}
