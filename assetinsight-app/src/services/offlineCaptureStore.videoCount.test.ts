/*
 * Offline capture summaries carry what the Offline captures list needs to name
 * videos beside lots and photos (owner, 2026-11-27: "anywhere there is a count
 * of Lot, Images, you add Video"): the video count, and a mark on Arrival
 * Photos captures, which send no video and so name none.
 */
import { createOfflineCaptureStore } from './offlineCaptureStore';
import type { OfflineReportDraft } from './autoSaveService';

jest.mock('@react-native-async-storage/async-storage', () => ({ multiGet: jest.fn(async () => []) }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'capture-uuid' }));

// The real SQL against SQLite, as offlineCaptureStore.test.ts does.
const { DatabaseSync } = require('node:sqlite');
function fixtureStore() {
  const database = new DatabaseSync(':memory:');
  const adapter: any = {
    execAsync: async (sql: string) => database.exec(sql),
    runAsync: async (sql: string, ...values: any[]) => database.prepare(sql).run(...values),
    getFirstAsync: async (sql: string, ...values: any[]) => database.prepare(sql).get(...values) || null,
    getAllAsync: async (sql: string, ...values: any[]) => database.prepare(sql).all(...values),
    withExclusiveTransactionAsync: async (work: (tx: any) => Promise<void>) => {
      database.exec('BEGIN IMMEDIATE');
      try { await work(adapter); database.exec('COMMIT'); }
      catch (error) { database.exec('ROLLBACK'); throw error; }
    },
  };
  const store = createOfflineCaptureStore(async () => adapter, { multiGet: async () => [] } as any);
  store.setOwner('owner-one');
  return store;
}
const draft = (id: string, formData: Record<string, unknown> = {}): OfflineReportDraft => ({
  id, type: 'lotListing', captureMode: 'offline', title: id, contractNo: '95500',
  formData: { contractNo: '95500', clientSubmissionId: `submission-${id}`, ...formData },
  lots: [{ id: `${id}-lot`, mainImages: [{ uri: `content://media/external/images/media/${id}`, name: 'a.jpg', type: 'image/jpeg', mediaId: `${id}-photo` }],
    extraImages: [], videoFiles: [{ uri: `content://media/external/video/media/${id}`, name: 'walk.mp4', type: 'video/mp4' }], coverIndex: 0 }],
  activeLotIdx: 0, createdAt: '2026-11-27T10:00:00Z', updatedAt: '2026-11-27T10:00:00Z',
});

it('counts the videos and leaves an ordinary capture unmarked', async () => {
  const store = fixtureStore();
  await store.saveDraft(draft('ordinary'));
  const [summary] = await store.listSummaries();
  expect(summary.counts.videos).toBe(1);
  expect(summary).not.toHaveProperty('arrivalPhotos');
});

it('marks an Arrival Photos capture', async () => {
  const store = fixtureStore();
  await store.saveDraft(draft('arrival', { capturePurpose: 'arrivalPhotos', arrivalPhotoRequestId: 'request-1' }));
  const [summary] = await store.listSummaries();
  expect(summary.arrivalPhotos).toBe(true);
});
