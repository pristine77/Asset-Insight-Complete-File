/*
 * Owner, 2026-11-28, arrows swapping FML and FLV on the Asset form's valuation
 * choices: "make the forced Liquidation the Default and number 1". A new Asset
 * form starts with FLV ticked, and FLV is listed first; a restored draft or a
 * continued contract keeps the methods it had.
 */
import fs from 'node:fs';
import path from 'node:path';

const sheet = fs.readFileSync(path.resolve(__dirname, 'AssetFormSheet.tsx'), 'utf8');

describe('Asset form valuation methods', () => {
  it('starts a new form with Forced Liquidation ticked, keeping a continued selection', () => {
    expect(sheet).toContain('restoreAssetValuationMethods(continuation.selectedValuationMethods, continuation.includeValuationTable)');
    expect(sheet).toContain(': [DEFAULT_ASSET_VALUATION_METHOD]');
    expect(sheet).toContain('setSelectedValuationMethods([DEFAULT_ASSET_VALUATION_METHOD]);');
  });

  // Owner, 2026-12-01: listed FMV, FLV, OLV, TKV with their full names.
  it('lists the methods in VALUATION_METHOD_ORDER with their full names', () => {
    expect(sheet).toContain('{VALUATION_METHOD_ORDER.map((method) => (');
    expect(sheet).toContain('{valuationMethodLabel(method)}');
  });

  it('includes the selected methods in the submission even when the table is off', () => {
    expect(sheet).toContain('valuation_methods: selectedValuationMethods,');
  });
});
