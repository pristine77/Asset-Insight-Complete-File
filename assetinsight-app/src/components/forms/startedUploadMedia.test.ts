import { Alert } from 'react-native';
import type { MixedLot } from '../camera/types';
import { guardStartedUploadMedia, refusedBeforeUploadStarted, STARTED_UPLOAD_MEDIA_TITLE, uploadMediaSignature } from './startedUploadMedia';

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
    ['moving a photo to another lot', [lot('a', [photo('1.jpg')], { videoFile: video }), lot('b', [photo('2.jpg')])]],
  ])('changes when %s', (_, next) => {
    expect(uploadMediaSignature(next)).not.toBe(uploadMediaSignature(base));
  });

  it.each([
    ['a lot number', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, lotNumber: '1480' })]],
    ['a title', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, title: 'Loader' })]],
    ['the cover photo', [lot('a', [photo('1.jpg'), photo('2.jpg')], { videoFile: video, coverIndex: 1 })]],
    ['an empty lot after the others', [...base, lot('new', [])]],
    ['an empty lot in front', [lot('new', []), ...base]],
  ])('stays the same when only %s changes', (_, next) => {
    expect(uploadMediaSignature(next)).toBe(uploadMediaSignature(base));
  });
});

describe('refusedBeforeUploadStarted', () => {
  const refusal = (status: number, url = '/asset/upload-session') => ({ config: { url }, response: { status, data: {} } });

  it.each([400, 413, 422])('is true when the server refuses to start the upload (%s)', status => {
    expect(refusedBeforeUploadStarted(refusal(status))).toBe(true);
    expect(refusedBeforeUploadStarted(refusal(status, '/lot-listing/upload-session'))).toBe(true);
  });

  it.each([
    ['a sign-in problem', refusal(401)],
    ['a blocked device', refusal(403)],
    ['an upload already there', refusal(409)],
    ['a busy server', refusal(429)],
    ['a server failure', refusal(500)],
    ['a refusal while finishing the upload', refusal(400, '/asset/upload-session/session-1/complete')],
    ['a refusal of the older single-request upload', refusal(400, '/asset')],
    ['a lost connection', { request: {}, config: { url: '/asset/upload-session' } }],
    ['no details', undefined],
  ])('is false for %s', (_, error) => {
    expect(refusedBeforeUploadStarted(error)).toBe(false);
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

  it('lets an empty lot be removed while locked, so a refused empty lot is never a dead end', () => {
    const setLots = jest.fn();
    const update = (lots: MixedLot[]) => lots.filter(item => item.id !== 'empty');
    guardStartedUploadMedia(setLots, () => [lot('empty', []), ...current], () => true)(update);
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
