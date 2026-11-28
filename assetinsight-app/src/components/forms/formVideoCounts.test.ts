/*
 * The Asset and Lot Listing forms name videos wherever they count lots and
 * images (owner, 2026-11-27: "anywhere there is a count of Lot, Images, you
 * add Video"): Asset's upload progress, the auction-mode bar, the restore-draft
 * prompts and the "Restored" notices. Arrival Photos send no video, so those
 * places name none there.
 *
 * These forms need the camera, storage and server to render, so their wiring
 * is pinned in the source; the counting rules are tested in
 * utils/videoCounts.test.ts and getAutoSaveSummary in
 * services/autoSaveService.videoCount.test.ts.
 */
import fs from 'node:fs';
import path from 'node:path';

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, file), 'utf8');
const asset = read('AssetFormSheet.tsx');
const listing = read('LotListingFormSheet.tsx');
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe('Asset form', () => {
  it('shows Images, Videos and Lots while uploading', () => {
    const progress = between(asset, 'const renderUploadProgress = () => {', '{/* Progress Bar */}');
    expect(progress).toContain('const totalVideos = countFormLotVideos(lots);');
    const imagesAt = progress.indexOf('<Text style={styles.progressStatLabel}>Images</Text>');
    const videosAt = progress.indexOf('<Text style={styles.progressStatLabel}>Videos</Text>');
    const lotsAt = progress.indexOf('<Text style={styles.progressStatLabel}>Lots</Text>');
    expect(imagesAt).toBeGreaterThan(-1);
    expect(videosAt).toBeGreaterThan(imagesAt);
    expect(lotsAt).toBeGreaterThan(videosAt);
    expect(progress).toContain('<Text style={styles.progressStatValue}>{totalVideos}</Text>');
  });

  it('names the saved videos in the restore prompt and the Restored notice', () => {
    expect(between(asset, 'const checkForAutoSave = async () => {', 'setShowRestorePrompt(true);'))
      .toContain('totalVideos: summary.totalVideos,');
    expect(asset).toContain('Found {autoSaveInfo?.totalImages || 0} images and {videoCountLabel(autoSaveInfo?.totalVideos || 0)} from');
    expect(asset).toContain("images and ${videoCountLabel(countSavedLotVideos(data.lots))} from ${data.lots.length} lot(s).`");
  });
});

describe('Lot Listing form', () => {
  it('names the videos in the auction-mode bar, except for arrival photos', () => {
    const bar = between(listing, '<View style={styles.auctionSummaryRow}>', '</View>');
    const imagesAt = bar.indexOf("{totalImages} image{totalImages === 1 ? '' : 's'}");
    const videosAt = bar.indexOf('{!arrivalPhotos ? <Text style={styles.auctionSummaryText} testID="auction-summary-video-count">{videoCountLabel(totalVideos)}</Text> : null}');
    expect(imagesAt).toBeGreaterThan(-1);
    expect(videosAt).toBeGreaterThan(imagesAt);
  });

  it('names the saved videos in the restore prompt and the Restored notice, except for arrival photos', () => {
    const check = between(listing, 'const checkForAutoSave = async () => {', 'setShowRestorePrompt(true);');
    expect(check).toContain('totalVideos: summary.totalVideos,');
    expect(check).toContain('arrivalPhotos: summary.arrivalPhotos,');
    expect(listing).toContain("{autoSaveInfo?.arrivalPhotos ? '' : ` and ${videoCountLabel(autoSaveInfo?.totalVideos || 0)}`} from{' '}");
    expect(listing).toContain("images${isArrivalPhotoDraft(data.formData) ? '' : ` and ${videoCountLabel(countSavedLotVideos(data.lots))}`} from ${data.lots.length} lot(s).`");
  });

  it('tells the capture panel and photo list when these are arrival photos', () => {
    expect(between(listing, '<OfflineCapturePanel', '/>')).toContain('arrivalPhotos={arrivalPhotos}');
    expect(between(listing, '<LotManager', '/>')).toContain('photosOnly={arrivalPhotos}');
  });
});
