/*
 * Owner, 2026-12-01: "FMV - Fair Market Value, FLV - Forced Liquidation Value,
 * OLV - Orderly Liquidation Value, TKV - Turn Key Value", in that order. The form
 * and preview list selected methods so, like the generated reports, whatever order
 * they were ticked in, and never add or drop one. FLV stays the default tick.
 */
import {
  DEFAULT_ASSET_VALUATION_METHOD,
  orderValuationRecords,
  restoreAssetValuationMethods,
  sortValuationMethods,
  VALUATION_METHOD_ORDER,
  valuationMethodDisplayCode,
  valuationMethodDisplayName,
  valuationMethodLabel,
} from './valuationMethodOrder';

describe('valuation method order', () => {
  it('lists methods ticked as TKV, OLV, FML as FML, OLV, TKV', () => {
    const ticked = ['TKV', 'OLV', 'FML'];
    expect(VALUATION_METHOD_ORDER).toEqual(['FML', 'FLV', 'OLV', 'TKV']);
    expect(sortValuationMethods(ticked)).toEqual(['FML', 'OLV', 'TKV']);
    expect(sortValuationMethods(['TKV', 'OLV', 'FLV', 'FML'])).toEqual(['FML', 'FLV', 'OLV', 'TKV']);
    expect(ticked).toEqual(['TKV', 'OLV', 'FML']);
  });

  it('treats FMV as FML and keeps an unknown entry after the known ones', () => {
    expect(sortValuationMethods(['custom', 'tkv', 'FMV'])).toEqual(['FMV', 'tkv', 'custom']);
    expect(sortValuationMethods(['Forced Sale Value', 'Fair Market Value'])).toEqual(['Fair Market Value', 'Forced Sale Value']);
    expect(sortValuationMethods(['Turn Key Value', 'Orderly Liquidation Value'])).toEqual(['Orderly Liquidation Value', 'Turn Key Value']);
    expect(sortValuationMethods([])).toEqual([]);
  });

  it("uses the owner's names, shows FML as FMV and replaces older default names", () => {
    expect(VALUATION_METHOD_ORDER.map(valuationMethodLabel)).toEqual([
      'FMV – Fair Market Value',
      'FLV – Forced Liquidation Value',
      'OLV – Orderly Liquidation Value',
      'TKV – Turn Key Value',
    ]);
    expect(valuationMethodDisplayCode('FML')).toBe('FMV');
    expect(valuationMethodDisplayCode('olv')).toBe('OLV');
    expect(valuationMethodDisplayName('TKV', 'Trade Value (TKV / Kelly Value)')).toBe('Turn Key Value');
    expect(valuationMethodDisplayName('FMV', '')).toBe('Fair Market Value');
    expect(valuationMethodDisplayName('OLV', 'Auction reserve range')).toBe('Auction reserve range');
  });

  it('defaults new forms to FLV while preserving older manual and fallback selections', () => {
    expect(DEFAULT_ASSET_VALUATION_METHOD).toBe('FLV');
    expect(restoreAssetValuationMethods(['FML', 'OLV'], false)).toEqual(['FML', 'OLV']);
    expect(restoreAssetValuationMethods(['FLV'], false)).toEqual(['FLV']);
    expect(restoreAssetValuationMethods([], true)).toEqual([]);
    expect(restoreAssetValuationMethods([], false)).toEqual(['FML']);
    expect(restoreAssetValuationMethods(undefined, true)).toEqual(['FML']);
  });

  it('orders saved comparison records and keeps each one\'s saved index', () => {
    const records = [{ method: 'OLV', value: 1 }, { method: 'FLV', value: 2 }, { method: 'FML', value: 3 }];
    expect(orderValuationRecords(records)).toEqual([
      { record: records[2], index: 2 },
      { record: records[1], index: 1 },
      { record: records[0], index: 0 },
    ]);
  });
});
