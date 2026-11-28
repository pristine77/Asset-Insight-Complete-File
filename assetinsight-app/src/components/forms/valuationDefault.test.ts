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
    expect(sheet).toContain(">(continuation?.selectedValuationMethods ?? ['FLV']);");
    expect(sheet).toContain("setSelectedValuationMethods(['FLV']);");
    expect(sheet).not.toContain("?? ['FML']");
  });

  it('lists Forced Liquidation first, Fair Market Value last', () => {
    expect(sheet).toContain("{(['FLV', 'TKV', 'OLV', 'FML'] as const).map((method) => (");
  });
});
