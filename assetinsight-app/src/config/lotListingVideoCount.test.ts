/*
 * Lot Listing's bottom bar counts videos (owner, 2026-11-23, circling the
 * "1 LOTS | 4 IMAGES" bar: "can you add a video count?").
 *
 * A lot holds at most one video (lot.videoFile), so the count is the lots that
 * have one. Arrival photos take no video, so that mode keeps Lots and Images.
 */
import fs from 'node:fs';
import path from 'node:path';

const sheet = fs.readFileSync(path.resolve(__dirname, '../components/forms/LotListingFormSheet.tsx'), 'utf8');
const between = (source: string, start: string, end: string) =>
  source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start) + start.length));

describe('Lot Listing bottom bar', () => {
  it('counts the lots that have a video', () => {
    expect(sheet).toContain('const totalVideos = lots.filter((lot) => Boolean(lot.videoFile?.uri)).length;');
  });

  it('shows Lots, Images and Videos in that order, Videos hidden for arrival photos', () => {
    const bar = between(sheet, '<View style={styles.fixedSummary}>', '</KeyboardAvoidingView>');
    const lotsAt = bar.indexOf('<Text style={styles.summaryLabel}>Lots</Text>');
    const imagesAt = bar.indexOf('<Text style={styles.summaryLabel}>Images</Text>');
    const videosAt = bar.indexOf('<Text style={styles.summaryLabel}>Videos</Text>');
    expect(lotsAt).toBeGreaterThan(-1);
    expect(imagesAt).toBeGreaterThan(lotsAt);
    expect(videosAt).toBeGreaterThan(imagesAt);
    expect(bar).toContain('<Text style={styles.summaryValue}>{totalVideos}</Text>');
    expect(bar.indexOf('{!arrivalPhotos ? (')).toBeLessThan(videosAt);
    expect(bar.indexOf('{!arrivalPhotos ? (')).toBeGreaterThan(imagesAt);
  });
});
