import OfflineCaptureStore from './offlineCaptureStore';
import {
  keepSalvagePhotos, listSalvageDrafts, openAppraisalSalvageDraft, openSalvageDraft, removeSalvageDraft, saveSalvageDraft,
  type SalvageDraft, type SalvageDraftForm,
} from './salvageDraftStore';

/** Files on the phone, by address. */
const mockFiles = new Map<string, string>();
const mockGallery = jest.fn();
let mockFailMove = false;

jest.mock('./offlineCaptureStore', () => ({ __esModule: true, default: { getOwnerId: jest.fn(() => 'owner-1') } }));
jest.mock('../components/camera/nativeAuctionCameraModule', () => ({ loadNativeAuctionCamera: async () => ({ getContentUriInfo: mockGallery }) }));
jest.mock('expo-image-manipulator', () => ({}));
jest.mock('expo-file-system/legacy', () => {
  const under = (dir: string) => [...mockFiles.keys()].filter((name) => name.startsWith(dir));
  return {
    documentDirectory: 'file:///documents/',
    cacheDirectory: 'file:///cache/',
    makeDirectoryAsync: async () => undefined,
    getInfoAsync: async (uri: string) => ({ exists: mockFiles.has(uri) || (uri.endsWith('/') && under(uri).length > 0) }),
    readDirectoryAsync: async (dir: string) => [...new Set(under(dir).map((name) => name.slice(dir.length).split('/')[0]))],
    writeAsStringAsync: async (uri: string, text: string) => { mockFiles.set(uri, text); },
    readAsStringAsync: async (uri: string) => { if (!mockFiles.has(uri)) throw new Error('No such file'); return mockFiles.get(uri); },
    deleteAsync: async (uri: string) => { for (const name of uri.endsWith('/') ? under(uri) : [uri]) mockFiles.delete(name); },
    copyAsync: async ({ from, to }: { from: string; to: string }) => { mockFiles.set(to, mockFiles.get(from) ?? ''); },
    moveAsync: async ({ from, to }: { from: string; to: string }) => {
      if (mockFailMove || !mockFiles.has(from)) throw new Error('Move failed');
      mockFiles.set(to, mockFiles.get(from)!); mockFiles.delete(from);
    },
  };
});

const form = { fileNumber: 'FILE42', claimNumber: 'CLAIM42', language: 'en', assessmentInputs: {} } as unknown as SalvageDraftForm;
const draft = (id: string, extra: Partial<SalvageDraft> = {}) => ({ id, form, photos: [[]], stolen: [false], submissionId: null, ...extra });
const photo = (uri: string) => ({ uri, name: 'photo.jpg', type: 'image/jpeg' });

beforeEach(() => {
  mockFiles.clear();
  mockFailMove = false;
  mockGallery.mockReset().mockResolvedValue({ exists: true });
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-1');
});

it('keeps a form that has no photos yet and opens it as it was', async () => {
  await saveSalvageDraft(draft('a', { stolen: [true] }));
  expect(await openSalvageDraft('a')).toMatchObject({ id: 'a', form: { claimNumber: 'CLAIM42' }, photos: [[]], stolen: [true], missingPhotos: 0 });
  expect(await openSalvageDraft('never-saved')).toBeNull();
});

it('lists only the signed-in account\'s forms, newest first, and removes one with its photos', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-23T10:00:00Z') });
  try {
    await saveSalvageDraft(draft('older'));
    jest.setSystemTime(new Date('2026-12-23T11:00:00Z'));
    await saveSalvageDraft(draft('newer'));
  } finally { jest.useRealTimers(); }
  mockFiles.set('file:///documents/salvage_drafts/owner-1/older/photos/1.jpg', 'bytes');
  expect((await listSalvageDrafts()).map((item) => item.id)).toEqual(['newer', 'older']);
  await removeSalvageDraft('older');
  expect((await listSalvageDrafts()).map((item) => item.id)).toEqual(['newer']);
  expect([...mockFiles.keys()].some((name) => name.includes('/older/'))).toBe(false);
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-2');
  expect(await listSalvageDrafts()).toEqual([]);
});

it('still opens a form when saving over it stopped half way', async () => {
  await saveSalvageDraft(draft('a'));
  const folder = 'file:///documents/salvage_drafts/owner-1/a/';
  // The new copy is half written: the old one is read.
  mockFiles.set(`${folder}draft.new.json`, '{"id":"a","form":{"fil');
  expect((await openSalvageDraft('a'))?.form.fileNumber).toBe('FILE42');
  // The old copy was removed and the new one not yet renamed: the new one is read.
  mockFiles.set(`${folder}draft.new.json`, mockFiles.get(`${folder}draft.json`)!);
  mockFiles.delete(`${folder}draft.json`);
  expect((await openSalvageDraft('a'))?.form.fileNumber).toBe('FILE42');
});

it('removing a form waits for a save under way, so the form does not come back', async () => {
  await Promise.all([saveSalvageDraft(draft('a')), removeSalvageDraft('a')]);
  expect(await listSalvageDrafts()).toEqual([]);
});

it('opens the newest form of the same Appraisal, and none for another one', async () => {
  const auctioneer = { workItemId: 'work-1' } as SalvageDraft['auctioneer'];
  await saveSalvageDraft(draft('plain'));
  await saveSalvageDraft(draft('appraisal', { auctioneer }));
  expect((await openAppraisalSalvageDraft('work-1'))?.id).toBe('appraisal');
  expect(await openAppraisalSalvageDraft('work-2')).toBeNull();
});

it('moves the picker\'s cached copies into the form\'s folder and leaves camera and gallery photos where they are', async () => {
  mockFiles.set('file:///cache/ImagePicker/one.png', 'one');
  const camera = photo('file:///data/user/0/com.assetinsight.app/files/camera-photos/two.jpg');
  const gallery = photo('content://media/external/images/media/3');
  const [moved, ...others] = await keepSalvagePhotos('a', [photo('file:///cache/ImagePicker/one.png'), camera, gallery]);
  expect(moved.uri).toMatch(/^file:\/\/\/documents\/salvage_drafts\/owner-1\/a\/photos\/.*-1\.png$/);
  expect(mockFiles.get(moved.uri)).toBe('one');
  expect(mockFiles.has('file:///cache/ImagePicker/one.png')).toBe(false);
  expect(others).toEqual([camera, gallery]);
  // A photo that cannot be moved is still used from where it is.
  mockFailMove = true;
  mockFiles.set('file:///cache/ImagePicker/four.jpg', 'four');
  expect(await keepSalvagePhotos('a', [photo('file:///cache/ImagePicker/four.jpg')])).toEqual([photo('file:///cache/ImagePicker/four.jpg')]);
});

it('counts photos that are gone and keeps any it could not check', async () => {
  mockFiles.set('file:///documents/here.jpg', 'x');
  const unsure = photo('content://media/external/images/media/9');
  mockGallery.mockRejectedValue(new Error('Gallery unavailable'));
  await saveSalvageDraft(draft('a', { photos: [[photo('file:///documents/here.jpg'), photo('file:///documents/gone.jpg')], [unsure]] }));
  expect(await openSalvageDraft('a')).toMatchObject({ missingPhotos: 1, photos: [[photo('file:///documents/here.jpg')], [unsure]] });
});

it('finds its own photos again after an app update moved the app folder', async () => {
  mockFiles.set('file:///documents/salvage_drafts/owner-1/a/photos/1.jpg', 'x');
  await saveSalvageDraft(draft('a', { photos: [[photo('file:///old-app-folder/Documents/salvage_drafts/owner-1/a/photos/1.jpg')]] }));
  expect((await openSalvageDraft('a'))?.photos[0][0].uri).toBe('file:///documents/salvage_drafts/owner-1/a/photos/1.jpg');
});

it('does not save without a signed-in account', async () => {
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue(null);
  await expect(saveSalvageDraft(draft('a'))).rejects.toThrow('Sign in again');
  expect(await openAppraisalSalvageDraft('work-1')).toBeNull();
});
