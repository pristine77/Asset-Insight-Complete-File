import { hasValue, plural, readableCase, sameName, shortDate } from './incomingText';

describe('readableCase', () => {
  it('turns an all-capitals event title into title case, keeping codes', () => {
    expect(
      readableCase('LINKED EVENT FOR C#826062 - LINKED TO EVENT REGINA WEEKLY AUCTION SALE (REMARKETING TRAINING) R0310')
    ).toBe('Linked Event for C#826062 - Linked to Event Regina Weekly Auction Sale (Remarketing Training) R0310');
  });

  it('keeps province codes, vowel-less abbreviations and model numbers', () => {
    expect(readableCase('SK - SASKATOON GMC SIERRA 2500HD')).toBe('SK - Saskatoon GMC Sierra 2500HD');
    expect(readableCase("DALE'S FARM AUCTION")).toBe("Dale's Farm Auction");
    expect(readableCase('THE SALE OF THE YEAR')).toBe('The Sale of the Year');
  });

  it('leaves text that already has lower case, and very short text, alone', () => {
    expect(readableCase('TEST several users- Misc. Shop Tools')).toBe('TEST several users- Misc. Shop Tools');
    expect(readableCase('Regina weekly sale')).toBe('Regina weekly sale');
    expect(readableCase('ABC')).toBe('ABC');
    expect(readableCase('')).toBe('');
  });
});

describe('sameName', () => {
  it('matches ignoring case and spacing, never two blanks', () => {
    expect(sameName('Test Dummy', '  test   dummy ')).toBe(true);
    expect(sameName('Test Dummy', 'Other Person')).toBe(false);
    expect(sameName('', '')).toBe(false);
    expect(sameName(undefined, 'Someone')).toBe(false);
  });
});

it('treats blanks and placeholders as no value', () => {
  for (const blank of ['', '  ', 'N/A', 'n/a', 'NA', '-', '—', 'none', null, undefined]) {
    expect(hasValue(blank)).toBe(false);
  }
  expect(hasValue('Finance Nov 30/26')).toBe(true);
  expect(hasValue('Nathan')).toBe(true);
});

it('pluralises a count', () => {
  expect(plural(1, 'imported lot')).toBe('1 imported lot');
  expect(plural(0, 'imported lot')).toBe('0 imported lots');
  expect(plural(12, 'imported lot')).toBe('12 imported lots');
});

// owner 2026-12-11: when a report was sent to a shared Proposal's Originator.
describe('shortDate', () => {
  it('gives a short day for a time the server sent, and nothing for anything else', () => {
    expect(shortDate('2026-12-11T15:00:00.000Z')).toBe(
      new Date('2026-12-11T15:00:00.000Z').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    );
    expect(shortDate('not a time')).toBe('');
  });
});
