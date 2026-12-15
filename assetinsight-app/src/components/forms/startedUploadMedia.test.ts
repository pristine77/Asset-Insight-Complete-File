import { Alert } from 'react-native';
import type { MixedLot } from '../camera/types';
import { guardStartedUploadMedia, STARTED_UPLOAD_MEDIA_TITLE, uploadMediaSignature } from './startedUploadMedia';

const photo = (name: string, extra: Record<string, unknown> = {}) => ({ uri: `file:///${name}`, name, type: 'image/jpeg', ...extra });
const lot = (id: string, files: ReturnType<typeof photo>[], extra: Partial<MixedLot> = {}): MixedLot =>
  ({ id, lotNumber: '1479', files, extraFiles: [], coverIndex: 0, ...extra });
const video = { uri: 'file:///walkthrough.mp4', name: 'walkthrough.mp4', type: 'video/mp4' };

describe('uploadMediaSignature', () => {
  const base = [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video })];

  it.each([
    ['removing the video', [lot('a', [photo('1.jpg'), photo('2.jpg')])]],
    ['removing a photo', [lot('a', [photo('1.jpg')], { videoFile: video })]],
    ['adding a photo', [lot('a', [photo('1.jpg'), photo('2.jpg'), photo('3.jpg')], { videoFile: video })]],
    ['reordering photos', [lot('a', [photo('2.jpg'), photo('1.jpg')], { videoFile: video })]],
    ['editing a photo', [lot('a', [photo('1.jpg', { editedUri: 'file:///1-edited.jpg' }), photo('2.jpg')], { videoFile: video })]],
    ['moving a photo to report-only', [lot('a', [photo('1.jpg')], { extraFiles: [photo('2.jpg')], videoFile: video })]],
    ['putting an empty lot in front', [lot('new', []), ...base]],
  ])('changes when %s', (_, next) => {
    expect(uploadMediaSignature(next)).not.toBe(uploadMediaSignature(base));
  });

  it.each([
    ['a lot number', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, lotNumber: '1480' })]],
    ['a title', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, title: 'Loader' })]],
    ['the cover photo', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, coverIndex: 1 })]],
    ['an empty lot after the others', [...base, lot('new', [])]],
  ])('stays the same when only %s changes', (_, next) => {
    expect(uploadMediaSignature(next)).toBe(uploadMediaSignature(base));
  });
});

describe('guardStartedUploadMedia', () => {
  const current = [lot('a', [photo('1.jpg')], { videoFile: video })];
  beforeEach(() => { jest.spyOn(Alert, 'alert').mockImplementation(() => undefined); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('refuses a media change while locked and says why', () => {
    const setLots = jest.fn();
    const guarded = guardStartedUploadMedia(setLots, () => current, () => true);
    guarded(lots => lots.map(item => ({ ...item, videoFile: undefined })));
    expect(setLots).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith(STARTED_UPLOAD_MEDIA_TITLE, expect.stringContaining('do not remove it'));
  });

  it('passes details-only edits through while locked', () => {
    const setLots = jest.fn();
    const update = (lots: MixedLot[]) => lots.map(item => ({ ...item, lotNumber: '2001' }));
    guardStartedUploadMedia(setLots, () => current, () => true)(update);
    expect(setLots).toHaveBeenCalledWith(update);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('passes every edit through when no Incoming upload has started', () => {
    const setLots = jest.fn();
    const next: MixedLot[] = [];
    guardStartedUploadMedia(setLots, () => current, () => false)(next);
    expect(setLots).toHaveBeenCalledWith(next);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
