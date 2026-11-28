/*
 * Each draft card names its videos beside lots and images, even at 0 (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video"); it
 * used to show videos only above 0. Arrival Photos send no video, so an
 * arrival capture keeps lots and images only.
 */
import React from 'react';
import { Alert } from 'react-native';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react-native';
import OfflineReportsScreen from './OfflineReportsScreen';
import AutoSaveService from '../services/autoSaveService';
import OfflineCaptureStore from '../services/offlineCaptureStore';
import reportDraftService from '../services/reportDraftService';
import DraftSyncService from '../services/draftSyncService';
import backgroundUploadManager from '../services/backgroundUploadManager';
import { setUploadOwner } from '../services/uploadCancellation';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('../components/CaptureBackupPanel', () => () => null);
jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { _id: 'owner' } }) }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: { text: '#111', textSecondary: '#555', warning: '#a50', accent: '#c00', info: '#25e' } }) }));
jest.mock('@react-native-community/netinfo', () => ({ __esModule: true, default: { fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) } }));
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(async () => ({ data: { data: [] } })), delete: jest.fn() } }));
jest.mock('../services/autoSaveService', () => ({ __esModule: true, default: {
  getDraft: jest.fn(), getLocalStorageSummary: jest.fn(async () => ({ bytes: 0, formatted: '0 B', drafts: 0, images: 0, videos: 0 })),
  saveCloudDraftSnapshot: jest.fn(), deleteDraftMedia: jest.fn(async () => undefined), deleteDraft: jest.fn(async () => undefined),
  cleanupOrphanedMedia: jest.fn(async () => 0),
} }));
jest.mock('../services/offlineCaptureStore', () => ({ __esModule: true, default: {
  getOwnerId: jest.fn(() => 'owner'), listSummaries: jest.fn(), listLegacyDrafts: jest.fn(async () => []), listLegacyJobs: jest.fn(async () => []),
  setSubmissionState: jest.fn(async () => undefined),
  listContinuations: jest.fn(async () => []), subscribeContinuations: () => () => undefined,
} }));
jest.mock('../services/offlineQueueService', () => ({ __esModule: true, default: {
  getJobs: jest.fn(async () => []), getConnectivityStatus: jest.fn(async () => ({ status: 'online' })), subscribe: jest.fn(() => () => undefined),
  getSubmissionError: jest.fn(() => ({ title: 'Upload failed', message: 'Retry.' })), retryJob: jest.fn(), retryAll: jest.fn(), deleteJob: jest.fn(),
} }));
jest.mock('../services/reportDraftService', () => ({
  __esModule: true,
  isVerifiedCloudBackupOfLocal: () => false,
  default: { get: jest.fn(), list: jest.fn(async () => []), delete: jest.fn(async () => undefined) },
}));
jest.mock('../services/draftSyncService', () => ({ __esModule: true, default: { syncDraft: jest.fn() } }));
jest.mock('../services/offlineSubmissionService', () => ({ prepareOfflineSubmission: jest.fn(async (draft: unknown) => draft) }));

const UPDATED_AT = '2026-11-27T10:00:00.000Z';
function localDraft(id: string, videos: number, formData: Record<string, unknown> = {}) {
  return {
    id, ownerId: 'owner', type: 'lotListing', title: `Report ${id}`, contractNo: `QA-${id}`, captureMode: 'online', submissionState: 'ready',
    formData: { contractNo: `QA-${id}`, clientSubmissionId: `submission-${id}`, ...formData },
    lots: [{ id: `${id}-lot`, mode: 'single_lot', mainImages: [{ uri: `file:///drafts/${id}/photo.jpg`, name: 'photo.jpg', type: 'image/jpeg' }], extraImages: [],
      videoFiles: Array.from({ length: videos }, (_, i) => ({ uri: `file:///drafts/${id}/clip-${i}.mp4`, name: `clip-${i}.mp4`, type: 'video/mp4' })), coverIndex: 0 }],
    activeLotIdx: 0, createdAt: UPDATED_AT, updatedAt: UPDATED_AT,
  };
}
function showDrafts(drafts: ReturnType<typeof localDraft>[]) {
  jest.mocked(OfflineCaptureStore.listSummaries).mockResolvedValue(drafts.map((draft) => ({ id: draft.id, type: draft.type, captureMode: 'online' })) as any);
  jest.mocked(AutoSaveService.getDraft).mockImplementation(async (id: string) => (drafts.find((draft) => draft.id === id) || null) as any);
}
/** The card holding this title: the nearest ancestor that also holds a Contract line. */
function cardOf(title: string) {
  let node: any = screen.getByText(title);
  while (node && !within(node).queryByText(/^Contract: /)) node = node.parent;
  return node;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner');
  setUploadOwner('owner');
  backgroundUploadManager.resetForTests();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(reportDraftService.list).mockResolvedValue([]);
  jest.mocked(DraftSyncService.syncDraft).mockResolvedValue({ status: 'skipped' } as any);
});
afterEach(async () => {
  await cleanup();
  backgroundUploadManager.resetForTests();
  jest.restoreAllMocks();
});

it('names videos on every draft card, including 0, and none on an arrival capture', async () => {
  showDrafts([localDraft('one', 1), localDraft('none', 0), localDraft('arrival', 0, { capturePurpose: 'arrivalPhotos', arrivalPhotoRequestId: 'request-1' })]);
  await render(<OfflineReportsScreen onOpenDrawer={jest.fn()} onContinueDraft={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('Report one')).toBeTruthy());

  expect(within(cardOf('Report one')).getByText('1 video')).toBeTruthy();
  expect(within(cardOf('Report none')).getByText('0 videos')).toBeTruthy();
  const arrival = cardOf('Report arrival');
  expect(within(arrival).getByText('1 lots')).toBeTruthy();
  expect(within(arrival).getByText('1 images')).toBeTruthy();
  expect(within(arrival).queryByText(/videos?$/)).toBeNull();
});
