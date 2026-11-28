import NetInfo from '@react-native-community/netinfo';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as FileSystem from 'expo-file-system/legacy';
import service, { DISCONNECT_PAUSE_DELAY_MS, type OfflineQueueJob } from './offlineQueueService';
import asset from './assetService';
import listing from './lotListingService';
import { isUploadFinalizing, pauseActiveUploads } from './uploadCancellation';
import { getConnectivityStatus } from './connectivityService';
import { invalidateAuthOperations } from './authSessionOperation';

jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: jest.fn(), setItem: jest.fn() } }));
jest.mock('@react-native-community/netinfo', () => ({ __esModule: true, default: { addEventListener: jest.fn(() => jest.fn()) } }));
jest.mock('./assetService', () => ({ __esModule: true, default: { createAssetReport: jest.fn() } }));
jest.mock('./lotListingService', () => ({ __esModule: true, default: { createLotListing: jest.fn() } }));
jest.mock('./autoSaveService', () => ({ __esModule: true, default: {} }));
let mockQueueOwner = 'owner';
jest.mock('./offlineCaptureStore', () => ({ __esModule: true, default: { getOwnerId: () => mockQueueOwner } }));
jest.mock('./localMediaStore', () => ({ LocalMediaStore: {} }));
jest.mock('./connectivityService', () => ({ getConnectivityStatus: jest.fn() }));
jest.mock('./uploadCancellation', () => ({
  pauseActiveUploads: jest.fn(),
  isUploadFinalizing: jest.fn(() => false),
  createUploadOperation: () => ({ isActive: () => true }),
}));
jest.mock('expo-file-system/legacy', () => ({
  documentDirectory: 'file:///isolated/',
  getInfoAsync: jest.fn(async () => ({ exists: true })),
  deleteAsync: jest.fn(),
}));

/** The listener registered by the latest init(). */
const networkChanged = () => jest.mocked(NetInfo.addEventListener).mock.calls.at(-1)![0];
const storage = new Map<string, string>();
const queueKey = (owner: string) => `@clearvalue_offline_submit_queue_v1:owner:${owner}`;
const queued = (id: string, attempts = 0): OfflineQueueJob => ({
  id, type: 'asset', attempts, createdAt: '2026-11-26T10:00:00Z', details: {}, lots: [],
  fileUris: [`file:///isolated/offline_submit_queue/${id}.jpg`],
});

beforeEach(() => {
  jest.clearAllMocks();
  mockQueueOwner = 'owner';
  storage.clear();
  jest.mocked(AsyncStorage.getItem).mockImplementation(async (key) => storage.get(key) || null);
  jest.mocked(AsyncStorage.setItem).mockImplementation(async (key, value) => { storage.set(key, value); });
  jest.mocked(isUploadFinalizing).mockReturnValue(false);
});

test('commits the exact queue removal before deleting its owned copy', async () => {
  const target = queued('target');
  const other = queued('other');
  storage.set(queueKey('owner'), JSON.stringify([target, other]));
  await service.deleteJob(target.id, { snapshot: target, assertCurrent: () => {} });
  expect(storage.get(queueKey('owner'))).toBe(JSON.stringify([other]));
  expect(FileSystem.deleteAsync).toHaveBeenCalledWith(target.fileUris[0], { idempotent: true });
  expect(jest.mocked(AsyncStorage.setItem).mock.invocationCallOrder[0])
    .toBeLessThan(jest.mocked(FileSystem.deleteAsync).mock.invocationCallOrder[0]);
});

test('rejects a newer queue snapshot and protects pending originals', async () => {
  const current = queued('target', 2);
  storage.set(queueKey('owner'), JSON.stringify([current]));
  await expect(service.deleteJob(current.id, { snapshot: queued(current.id), assertCurrent: () => {} }))
    .rejects.toThrow('queued upload changed');
  expect(AsyncStorage.setItem).not.toHaveBeenCalled();
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
});

test('an account switch during discard never rewrites the other queue or removes the old file', async () => {
  const target = queued('target');
  const otherAccount = queued('other-account');
  storage.set(queueKey('owner'), JSON.stringify([target]));
  storage.set(queueKey('new-owner'), JSON.stringify([otherAccount]));
  jest.mocked(FileSystem.getInfoAsync).mockImplementationOnce(async () => {
    mockQueueOwner = 'new-owner';
    invalidateAuthOperations();
    return { exists: true } as any;
  });
  await expect(service.deleteJob(target.id, { snapshot: target, assertCurrent: () => {} }))
    .rejects.toThrow('sign-in session changed');
  expect(storage.get(queueKey('owner'))).toBe('[]');
  expect(storage.get(queueKey('new-owner'))).toBe(JSON.stringify([otherAccount]));
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
});

test('refuses discard while a legacy queue send is in progress', async () => {
  const target = queued('target');
  storage.set(queueKey('owner'), JSON.stringify([target]));
  let completeConnectivity!: (result: Awaited<ReturnType<typeof getConnectivityStatus>>) => void;
  let checkedConnectivity!: () => void;
  const checking = new Promise<void>((resolve) => { checkedConnectivity = resolve; });
  jest.mocked(getConnectivityStatus).mockImplementationOnce(() => {
    checkedConnectivity();
    return new Promise((resolve) => { completeConnectivity = resolve; });
  });
  const send = service.retryJob(target.id);
  await checking;
  await expect(service.deleteJob(target.id, { snapshot: target, assertCurrent: () => {} }))
    .rejects.toThrow('Wait for the queued upload');
  completeConnectivity({ status: 'offline' } as any);
  await send;
  expect(FileSystem.deleteAsync).not.toHaveBeenCalled();
  expect(storage.get(queueKey('owner'))).toBe(JSON.stringify([target]));
});
afterEach(() => {
  service.cleanup();
  jest.useRealTimers();
});

test('startup, reconnect and refresh never submit queued photos; a lasting disconnect cancels active work', async () => {
  service.init();
  networkChanged()({ isConnected: true, isInternetReachable: true } as any);
  await service.forceSyncOnce();
  expect(asset.createAssetReport).not.toHaveBeenCalled();
  expect(listing.createLotListing).not.toHaveBeenCalled();
  jest.useFakeTimers();
  networkChanged()({ isConnected: false } as any);
  // A handover recovers well inside the delay, so nothing is paused at once.
  expect(pauseActiveUploads).not.toHaveBeenCalled();
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS);
  expect(pauseActiveUploads).toHaveBeenCalledTimes(1);
  // Marked for feedback only; resume still requires explicit user action.
  expect(pauseActiveUploads).toHaveBeenCalledWith('connection');
});

/*
 * Revised 2026-10-01. NetInfo's isInternetReachable is its own probe of a public
 * URL and reads false on weak site signal or a network that blocks that URL;
 * it used to pause every upload in the field.
 */
test('an internet-reachability flicker never pauses uploads', () => {
  jest.useFakeTimers();
  service.init();
  networkChanged()({ isConnected: true, isInternetReachable: false } as any);
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS * 3);
  expect(pauseActiveUploads).not.toHaveBeenCalled();
});

test('a disconnect that recovers within the delay pauses nothing', () => {
  jest.useFakeTimers();
  service.init();
  networkChanged()({ isConnected: false } as any);
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS / 2);
  networkChanged()({ isConnected: true, isInternetReachable: true } as any);
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS * 2);
  expect(pauseActiveUploads).not.toHaveBeenCalled();
});

test('a lasting disconnect leaves a submission that is being finalized to settle', () => {
  jest.useFakeTimers();
  jest.mocked(isUploadFinalizing).mockReturnValue(true);
  service.init();
  networkChanged()({ isConnected: false } as any);
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS);
  expect(pauseActiveUploads).not.toHaveBeenCalled();
});

test('sign-out cancels a pending automatic pause along with the uploads themselves', () => {
  jest.useFakeTimers();
  service.init();
  networkChanged()({ isConnected: false } as any);
  service.cleanup();
  expect(pauseActiveUploads).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(DISCONNECT_PAUSE_DELAY_MS);
  expect(pauseActiveUploads).toHaveBeenCalledTimes(1);
});
