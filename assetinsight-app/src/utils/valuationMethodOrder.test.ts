/*
 * Owner, 2026-11-28: Forced Liquidation first ("make it first in reports too").
 * The preview lists selected methods FLV, TKV, OLV, FML like the form and the
 * generated reports, whatever order they were ticked in, and never adds or drops one.
 */
import {
  DEFAULT_ASSET_VALUATION_METHOD,
  orderValuationRecords,
  restoreAssetValuationMethods,
  sortValuationMethods,
  VALUATION_METHOD_ORDER,
} from './valuationMethodOrder';

describe('valuation method order', () => {
  it('lists methods ticked as FML, FLV, OLV as FLV, OLV, FML', () => {
    const ticked = ['FML', 'FLV', 'OLV'];
    expect(VALUATION_METHOD_ORDER).toEqual(['FLV', 'TKV', 'OLV', 'FML']);
    expect(sortValuationMethods(ticked)).toEqual(['FLV', 'OLV', 'FML']);
    expect(sortValuationMethods(['FML', 'TKV', 'OLV', 'FLV'])).toEqual(['FLV', 'TKV', 'OLV', 'FML']);
    expect(ticked).toEqual(['FML', 'FLV', 'OLV']);
  });

  it('treats FMV as FML and keeps an unknown entry after the known ones', () => {
    expect(sortValuationMethods(['custom', 'FMV', 'tkv'])).toEqual(['tkv', 'FMV', 'custom']);
    expect(sortValuationMethods(['Fair Market Value', 'Forced Sale Value'])).toEqual(['Forced Sale Value', 'Fair Market Value']);
    expect(sortValuationMethods([])).toEqual([]);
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
    const records = [{ method: 'FML', value: 1 }, { method: 'FLV', value: 2 }, { method: 'OLV', value: 3 }];
    expect(orderValuationRecords(records)).toEqual([
      { record: records[1], index: 1 },
      { record: records[2], index: 2 },
      { record: records[0], index: 0 },
    ]);
  });
});
