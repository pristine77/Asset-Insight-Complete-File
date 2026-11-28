/*
 * The restore-draft prompt names the saved videos beside images and lots
 * (owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add
 * Video"). getAutoSaveSummary counts each lot's videoFiles and marks Arrival
 * Photos, which send no video, so their prompt names none.
 */
import AutoSaveService from './autoSaveService';

jest.mock('@react-native-async-storage/async-storage', () => ({ getItem: jest.fn(), setItem: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({ documentDirectory: 'file:///documents/', getInfoAsync: jest.fn() }));
jest.mock('./imageEditService', () => ({ ImageEditService: { isManagedEditedUri: () => false } }));
jest.mock('./localMediaStore', () => ({ LocalMediaStore: { setOwner: jest.fn(), isManagedUri: () => false } }));
jest.mock('./offlineCaptureStore', () => ({ __esModule: true, default: { getOwnerId: jest.fn() } }));

const photo = (name: string) => ({ uri: `file:///documents/${name}`, name, type: 'image/jpeg' });
const saved = (formData: Record<string, unknown> = {}) => ({
  formType: 'lotListing', savedAt: '2026-11-27T10:00:00.000Z', activeLotIdx: 0, formData,
  lots: [
    { id: 'a', mainImages: [photo('a1.jpg'), photo('a2.jpg')], extraImages: [photo('a3.jpg')], videoFiles: ['file:///documents/a.mp4'], coverIndex: 0 },
    { id: 'b', mainImages: [photo('b1.jpg')], extraImages: [], videoFiles: [], coverIndex: 0 },
  ],
});
afterEach(() => jest.restoreAllMocks());

it('adds totalVideos beside totalImages and totalLots', async () => {
  jest.spyOn(AutoSaveService, 'getAutoSave').mockResolvedValue(saved({ contractNo: '95500' }) as any);
  await expect(AutoSaveService.getAutoSaveSummary()).resolves.toEqual(expect.objectContaining({
    exists: true, totalImages: 4, totalLots: 2, totalVideos: 1, arrivalPhotos: false, formType: 'lotListing',
  }));
});

it('marks an Arrival Photos auto-save', async () => {
  jest.spyOn(AutoSaveService, 'getAutoSave').mockResolvedValue(saved({ capturePurpose: 'arrivalPhotos' }) as any);
  await expect(AutoSaveService.getAutoSaveSummary()).resolves.toEqual(expect.objectContaining({ arrivalPhotos: true }));
});
