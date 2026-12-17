/**
 * Drafts: select several and delete them together, and page through a long
 * list ten at a time (2026-11-26). Bulk delete runs every draft through the
 * same checks as its own Delete button; storage, the cloud and the network are
 * stand-ins, the background upload line is real.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import OfflineReportsScreen, { DRAFTS_PAGE_SIZE } from './OfflineReportsScreen';
import AutoSaveService from '../services/autoSaveService';
import OfflineCaptureStore from '../services/offlineCaptureStore';
import reportDraftService from '../services/reportDraftService';
import DraftSyncService from '../services/draftSyncService';
import api from '../services/api';
import backgroundUploadManager, { type BackgroundUploadRequest } from '../services/backgroundUploadManager';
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
jest.mock('../services/draftSyncService', () => ({
  __esModule: true,
  default: { syncDraft: jest.fn() },
  withDraftDiscard: (_owner: string, _id: string, discard: () => Promise<unknown>) => discard(),
}));
jest.mock('../services/offlineSubmissionService', () => ({ prepareOfflineSubmission: jest.fn(async (draft: unknown) => draft) }));

const UPDATED_AT = '2026-11-26T10:00:00.000Z';
function localDraft(id: string) {
  return {
    id, ownerId: 'owner', type: 'asset', title: `Report ${id}`, contractNo: `QA-${id}`, captureMode: 'online', submissionState: 'ready',
    formData: { contractNo: `QA-${id}`, clientSubmissionId: `submission-${id}` },
    lots: [{ id: `${id}-lot`, mode: 'single_lot', mainImages: [{ uri: `file:///drafts/${id}/photo.jpg`, name: 'photo.jpg', type: 'image/jpeg' }], extraImages: [], videoFiles: [], coverIndex: 0 }],
    activeLotIdx: 0, createdAt: UPDATED_AT, updatedAt: UPDATED_AT,
  };
}
function showDrafts(drafts: ReturnType<typeof localDraft>[]) {
  jest.mocked(OfflineCaptureStore.listSummaries).mockResolvedValue(drafts.map((draft) => ({
    id: draft.id, type: draft.type, captureMode: 'online',
  })) as any);
  jest.mocked(AutoSaveService.getDraft).mockImplementation(async (id: string) => (drafts.find((draft) => draft.id === id) || null) as any);
}
function neverEndingUpload(draftId: string): BackgroundUploadRequest {
  return {
    draftId, type: 'asset', ownerId: 'owner', title: `QA-${draftId}`, totalFiles: 1, draft: { id: draftId, ownerId: 'owner' } as any,
    upload: jest.fn(() => new Promise(() => {})),
  };
}
/** Press the destructive button of the most recent Alert with this title. */
async function confirmAlert(title: string) {
  const calls = jest.mocked(Alert.alert).mock.calls.filter(([shown]) => shown === title);
  const button = calls[calls.length - 1]?.[2]?.find((option) => option.style === 'destructive');
  expect(button).toBeTruthy();
  await act(async () => { await button?.onPress?.(); });
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner');
  setUploadOwner('owner');
  backgroundUploadManager.resetForTests();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(reportDraftService.list).mockResolvedValue([]);
  jest.mocked(api.get).mockResolvedValue({ data: { data: [] } });
  jest.mocked(AutoSaveService.deleteDraft).mockReset().mockResolvedValue(undefined);
  jest.mocked(DraftSyncService.syncDraft).mockResolvedValue({ status: 'skipped' } as any);
});
afterEach(async () => {
  await cleanup();
  backgroundUploadManager.resetForTests();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function openDrafts(firstTitle: string) {
  await render(<OfflineReportsScreen onOpenDrawer={jest.fn()} onContinueDraft={jest.fn()} />);
  await waitFor(() => expect(screen.getByText(firstTitle)).toBeTruthy());
}

it('deletes several selected drafts after one confirmation', async () => {
  showDrafts([localDraft('a'), localDraft('b'), localDraft('c')]);
  await openDrafts('Report a');
  await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
  // Selecting hides each card's own Delete button.
  expect(screen.queryAllByRole('button', { name: 'Delete' })).toHaveLength(0);
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select Report a' }));
  // Partly selected is reported as not checked (never 'mixed', whose spoken
  // state Android kept after everything was selected).
  expect(screen.getByRole('checkbox', { name: 'Select all' }).props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select Report c' }));
  expect(screen.getByText('2 selected')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Delete 2 selected' }));
  expect(Alert.alert).toHaveBeenCalledWith('Delete Drafts', 'Delete 2 selected drafts? This cannot be undone.', expect.any(Array));
  await confirmAlert('Delete Drafts');

  expect(jest.mocked(AutoSaveService.deleteDraft).mock.calls.map(([id]) => id)).toEqual(['a', 'c']);
  expect(AutoSaveService.deleteDraft).toHaveBeenCalledWith('a', expect.objectContaining({
    snapshot: expect.objectContaining({ ownerId: 'owner', updatedAt: UPDATED_AT }), assertCurrent: expect.any(Function),
  }));
  // Done: back to the normal list, with no error message.
  await waitFor(() => expect(screen.getByRole('button', { name: 'Select drafts' })).toBeTruthy());
  expect(Alert.alert).toHaveBeenCalledTimes(1);
});

it('cannot select a draft the background line is uploading, and reports a draft that fails', async () => {
  showDrafts([localDraft('a'), localDraft('b'), localDraft('c')]);
  await act(async () => { backgroundUploadManager.enqueue(neverEndingUpload('a')); });
  jest.mocked(AutoSaveService.deleteDraft).mockImplementation(async (id: string) => {
    if (id === 'b') throw new Error('Storage is busy.');
  });
  await openDrafts('Report a');
  await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
  const uploading = screen.getByRole('checkbox', { name: 'Select Report a' });
  expect(uploading.props.accessibilityState).toEqual(expect.objectContaining({ disabled: true, checked: false }));
  expect(screen.getByText('Uploading in the background; pause it from the upload bar to delete.')).toBeTruthy();

  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select all' }));
  expect(screen.getByText('2 selected')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Delete 2 selected' }));
  await confirmAlert('Delete Drafts');

  expect(jest.mocked(AutoSaveService.deleteDraft).mock.calls.map(([id]) => id)).toEqual(['b', 'c']);
  expect(Alert.alert).toHaveBeenLastCalledWith('1 deleted, 1 need attention', expect.stringContaining('Report b: deletion could not be confirmed'));
  // The failed draft stays selected so it can be retried.
  expect(screen.getByRole('checkbox', { name: 'Select Report b' }).props.accessibilityState.checked).toBe(true);
  expect(backgroundUploadManager.statusFor('a')).toBeTruthy();
});

it('drops selection when a refresh returns a newer revision of a selected draft', async () => {
  jest.useFakeTimers();
  showDrafts([localDraft('a'), localDraft('b')]);
  await openDrafts('Report a');
  await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select Report a' }));
  showDrafts([{ ...localDraft('a'), updatedAt: '2026-11-26T10:01:00.000Z' }, localDraft('b')]);
  await act(async () => { jest.advanceTimersByTime(15_000); });
  expect(screen.getByRole('checkbox', { name: 'Select Report a' }).props.accessibilityState.checked).toBe(false);
  expect(screen.getByRole('button', { name: 'Delete selected' }).props.accessibilityState.disabled).toBe(true);
  expect(AutoSaveService.deleteDraft).not.toHaveBeenCalled();
});

it('keeps legacy saved inputs outside bulk delete but allows individual deletion', async () => {
  showDrafts([localDraft('a')]);
  jest.mocked(api.get).mockResolvedValue({ data: { data: [{
    _id: 'saved-legacy-a', name: 'Legacy input', formType: 'asset', formData: {},
    createdAt: UPDATED_AT, updatedAt: UPDATED_AT,
  }] } });
  await openDrafts('Legacy input');
  await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
  expect(screen.getByRole('checkbox', { name: 'Select Legacy input' }).props.accessibilityState.disabled).toBe(true);
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select all' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Delete 1 selected' }));
  await confirmAlert('Delete Drafts');
  expect(api.delete).not.toHaveBeenCalled();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Delete' }).at(-1)!);
  await confirmAlert('Delete Draft');
  expect(api.delete).toHaveBeenCalledWith('/saved-inputs/saved-legacy-a', { skipAuthRefreshReplay: true });
});

describe('a phone draft whose cloud copy is not in the list (NB93571, 2026-12-17)', () => {
  const backedUp = (id: string) => ({ ...localDraft(id), cloudId: `cloud-${id}` });
  const cloudCopy = (id: string) => ({ id: `cloud-${id}`, _id: `cloud-${id}`, user: 'owner', type: 'asset', discardRevision: 'a'.repeat(64) });
  const notFound = () => Object.assign(new Error('Draft not found'), { response: { status: 404 } });

  it('deletes only the phone copy once the server says the cloud copy is gone', async () => {
    showDrafts([backedUp('a')]);
    jest.mocked(reportDraftService.get).mockRejectedValue(notFound());
    await openDrafts('Report a');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Delete Draft',
      'Delete "Report a"? Its cloud copy was already removed, so this deletes the copy on this phone.', expect.any(Array)));
    expect(Alert.alert).not.toHaveBeenCalledWith('Refresh Drafts', expect.anything());
    expect(reportDraftService.get).toHaveBeenCalledWith('cloud-a');
    await confirmAlert('Delete Draft');
    expect(reportDraftService.delete).not.toHaveBeenCalled();
    expect(AutoSaveService.deleteDraft).toHaveBeenCalledWith('a', expect.objectContaining({
      snapshot: expect.objectContaining({ ownerId: 'owner', updatedAt: UPDATED_AT }),
    }));
  });

  it('deletes both copies against the revision just read when the cloud copy still exists', async () => {
    showDrafts([backedUp('a')]);
    jest.mocked(reportDraftService.get).mockResolvedValue(cloudCopy('a') as any);
    await openDrafts('Report a');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Delete Draft', 'Delete "Report a"?', expect.any(Array)));
    await confirmAlert('Delete Draft');
    expect(reportDraftService.delete).toHaveBeenCalledWith('cloud-a', { intent: 'discard', baseRevision: 'a'.repeat(64) });
    expect(AutoSaveService.deleteDraft).toHaveBeenCalledWith('a', expect.anything());
  });

  it('keeps both copies when the server cannot be reached', async () => {
    showDrafts([backedUp('a')]);
    jest.mocked(reportDraftService.get).mockRejectedValue(new Error('Network Error'));
    await openDrafts('Report a');
    await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Could not check the cloud copy', expect.stringContaining('Your photos are unchanged.')));
    expect(Alert.alert).not.toHaveBeenCalledWith('Delete Draft', expect.anything(), expect.anything());
    expect(AutoSaveService.deleteDraft).not.toHaveBeenCalled();
  });

  it('can be selected and bulk deleted', async () => {
    showDrafts([backedUp('a'), localDraft('b')]);
    jest.mocked(reportDraftService.get).mockRejectedValue(notFound());
    await openDrafts('Report a');
    await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('2 selected')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Delete 2 selected' }));
    await confirmAlert('Delete Drafts');
    expect(jest.mocked(AutoSaveService.deleteDraft).mock.calls.map(([id]) => id)).toEqual(['a', 'b']);
    expect(reportDraftService.delete).not.toHaveBeenCalled();
  });
});

it('pages long lists ten at a time and keeps selections across pages', async () => {
  const many = Array.from({ length: 23 }, (_, i) => localDraft(`d${String(i).padStart(2, '0')}`));
  showDrafts(many);
  await openDrafts('Report d00');
  expect(DRAFTS_PAGE_SIZE).toBe(10);
  expect(screen.getAllByText(/^Report d\d\d$/)).toHaveLength(10);
  expect(screen.getByText('Page 1 of 3')).toBeTruthy();
  expect(screen.getByText('1-10 of 23')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Previous page' }).props.accessibilityState.disabled).toBe(true);

  await fireEvent.press(screen.getByRole('button', { name: 'Select drafts' }));
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select page' }));
  expect(screen.getByText('10 selected')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getByText('Page 2 of 3')).toBeTruthy();
  expect(screen.queryByText('Report d00')).toBeNull();
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Select Report d10' }));
  expect(screen.getByText('11 selected')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'Next page' }));
  expect(screen.getAllByText(/^Report d\d\d$/)).toHaveLength(3);
  expect(screen.getByText('21-23 of 23')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Next page' }).props.accessibilityState.disabled).toBe(true);

  await fireEvent.press(screen.getByRole('button', { name: 'Previous page' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Previous page' }));
  expect(screen.getByRole('checkbox', { name: 'Select Report d00' }).props.accessibilityState.checked).toBe(true);
});
