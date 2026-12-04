import { AppState } from 'react-native';
import OfflineQueueService from './offlineQueueService';
import AutoSaveService, { type OfflineReportDraft } from './autoSaveService';
import OfflineCaptureStore from './offlineCaptureStore';
import reportDraftService, { type ReportDraft } from './reportDraftService';
import DraftSyncService, { withDraftDiscard } from './draftSyncService';

jest.mock('./autoSaveService', () => ({ __esModule: true, default: {
  markDraftCloudSynced: jest.fn(), markDraftCloudSyncError: jest.fn(), getDraft: jest.fn(), closeReassignedDraft: jest.fn(),
} }));
jest.mock('./offlineCaptureStore', () => ({ __esModule: true, default: { getOwnerId: jest.fn(), listSummaries: jest.fn(), getDraft: jest.fn(), reconcileDraftUploads: jest.fn(async () => undefined) } }));
jest.mock('./reportDraftService', () => ({ __esModule: true, default: { upsertFromLocalDraft: jest.fn() } }));
jest.mock('./offlineQueueService', () => ({ __esModule: true, default: { isOnline: jest.fn() } }));

// One photo: since 2026-10-11 a draft with no photos or video is not copied.
const draftFor = (ownerId = 'owner-a'): OfflineReportDraft => ({
  id: 'same-local-id', ownerId, captureMode: 'online', localRevision: 4,
  type: 'lotListing', title: 'Saved', formData: { contractNo: '00000' }, activeLotIdx: 0,
  lots: [{ id: 'lot-1', mode: 'single_lot', mainImages: [{ uri: 'file:///photo-1.jpg', name: 'photo-1.jpg' }], extraImages: [], videoFiles: [], coverIndex: 0 }] as any,
  createdAt: '2026-10-06T09:00:00.000Z', updatedAt: '2026-10-06T10:00:00.000Z',
});
const cloudFor = (ownerId = 'owner-a'): ReportDraft => ({
  id: `cloud-${ownerId}`, user: ownerId, type: 'lotListing', title: 'Saved',
  contractNo: '00000', normalizedContractNo: '00000', formData: {}, lots: [], activeLotIdx: 0,
  createdAt: '2026-10-06T09:00:00.000Z', updatedAt: '2026-10-06T10:00:00.000Z',
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-a');
  jest.mocked(OfflineCaptureStore.getDraft).mockImplementation(async () => draftFor(OfflineCaptureStore.getOwnerId() || 'owner-a'));
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockResolvedValue(cloudFor());
  jest.mocked(AutoSaveService.markDraftCloudSynced).mockResolvedValue(undefined);
  jest.mocked(AutoSaveService.markDraftCloudSyncError).mockResolvedValue(undefined);
});

it('only acknowledges the exact source owner, timestamp and local revision', async () => {
  const source = draftFor();
  const wait = deferred<ReportDraft>();
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockReturnValue(wait.promise);
  const sync = DraftSyncService.syncDraft(source);
  await Promise.resolve();
  source.updatedAt = '2026-10-06T10:01:00.000Z'; source.localRevision = 5;
  wait.resolve(cloudFor());
  expect((await sync).status).toBe('synced');
  expect(AutoSaveService.markDraftCloudSynced).toHaveBeenCalledWith(
    source.id, 'cloud-owner-a', '2026-10-06T10:00:00.000Z', 'owner-a', 4
  );
});

it('guards late errors against newer local saves including equal timestamp revisions', async () => {
  const source = draftFor();
  const wait = deferred<ReportDraft>();
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockReturnValue(wait.promise);
  const sync = DraftSyncService.syncDraft(source);
  await Promise.resolve();
  source.localRevision = 5;
  wait.reject(new Error('Incomplete cloud backup; originals retained.'));
  expect((await sync).status).toBe('failed');
  expect(AutoSaveService.markDraftCloudSyncError).toHaveBeenCalledWith(source.id, expect.any(String), expect.objectContaining({
    expectedUpdatedAt: '2026-10-06T10:00:00.000Z', expectedOwnerId: 'owner-a', expectedLocalRevision: 4,
  }));
});

it('coalesces duplicate syncs only inside the same owner and draft', async () => {
  const ownerA = deferred<ReportDraft>(); const ownerB = deferred<ReportDraft>();
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockImplementation((draft) =>
    draft.ownerId === 'owner-a' ? ownerA.promise : ownerB.promise
  );
  const a = DraftSyncService.syncDraft(draftFor());
  const repeated = DraftSyncService.syncDraft(draftFor());
  await Promise.resolve();
  expect(reportDraftService.upsertFromLocalDraft).toHaveBeenCalledTimes(1);
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-b');
  const b = DraftSyncService.syncDraft(draftFor('owner-b'));
  await Promise.resolve();
  expect(reportDraftService.upsertFromLocalDraft).toHaveBeenCalledTimes(2);
  ownerA.resolve(cloudFor());
  expect((await a).status).toBe('skipped');
  expect((await repeated).status).toBe('skipped');
  ownerB.resolve(cloudFor('owner-b'));
  expect((await b).status).toBe('synced');
  expect(AutoSaveService.markDraftCloudSynced).toHaveBeenCalledTimes(1);
  expect(AutoSaveService.markDraftCloudSynced).toHaveBeenCalledWith('same-local-id', 'cloud-owner-b', expect.any(String), 'owner-b', 4);
});

it.each(['success', 'failure'] as const)('does not save a late %s into a changed account', async (result) => {
  const wait = deferred<ReportDraft>();
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockReturnValue(wait.promise);
  const syncing = DraftSyncService.syncDraft(draftFor());
  await Promise.resolve();
  jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-b');
  if (result === 'success') wait.resolve(cloudFor()); else wait.reject(new Error('network'));
  expect((await syncing).status).toBe('skipped');
  expect(AutoSaveService.markDraftCloudSyncError).not.toHaveBeenCalled();
  expect(AutoSaveService.markDraftCloudSynced).not.toHaveBeenCalled();
});

it('protects in-flight cloud copies, and skips old snapshots after a confirmed discard', async () => {
  const wait = deferred<ReportDraft>();
  const draft = draftFor();
  const discard = jest.fn(async () => {});
  jest.mocked(reportDraftService.upsertFromLocalDraft).mockReturnValueOnce(wait.promise);
  const syncing = DraftSyncService.syncDraft(draft);
  await expect(withDraftDiscard(draft.ownerId!, draft.id, discard)).rejects.toThrow('draft is syncing');
  expect(discard).not.toHaveBeenCalled();
  wait.resolve(cloudFor());
  await syncing;

  await withDraftDiscard(draft.ownerId!, draft.id, async () => {
    expect(await DraftSyncService.syncDraft(draft)).toEqual({ status: 'skipped' });
    jest.mocked(OfflineCaptureStore.getDraft).mockResolvedValue({ ...draft, submissionState: 'discarded' });
  });
  expect(await DraftSyncService.syncDraft(draft)).toEqual({ status: 'skipped' });
  expect(reportDraftService.upsertFromLocalDraft).toHaveBeenCalledTimes(1);
});

// Owner, 2026-12-03: the lot was reassigned in Auctioneer 2.0 and its draft
// handed to someone else; the server refuses this copy's save.
describe('a save refused because the Auctioneer lot was reassigned', () => {
  const message = 'This lot was reassigned to Bob. Your draft and its photos were handed to them, so this copy is closed.';
  const refusal = { response: { status: 409, data: { code: 'AUCTIONEER_LOT_REASSIGNED', message, toUserName: 'Bob' } } };

  it('closes this copy instead of recording an error to retry', async () => {
    jest.mocked(reportDraftService.upsertFromLocalDraft).mockRejectedValue(refusal);
    jest.mocked(AutoSaveService.closeReassignedDraft).mockResolvedValue(true);
    expect(await DraftSyncService.syncDraft(draftFor())).toEqual({ status: 'reassigned', message });
    expect(AutoSaveService.closeReassignedDraft).toHaveBeenCalledWith('same-local-id', { ownerId: 'owner-a', message });
    expect(AutoSaveService.markDraftCloudSyncError).not.toHaveBeenCalled();
  });

  it.each([
    ['cannot be closed', () => jest.mocked(AutoSaveService.closeReassignedDraft).mockResolvedValue(false)],
    ['fails to close', () => jest.mocked(AutoSaveService.closeReassignedDraft).mockRejectedValue(new Error('Storage full'))],
  ])('records the refusal with its message when the copy %s', async (_label, arrange) => {
    jest.mocked(reportDraftService.upsertFromLocalDraft).mockRejectedValue(refusal);
    arrange();
    const result = await DraftSyncService.syncDraft(draftFor());
    expect(result).toMatchObject({ status: 'failed', failure: { kind: 'validation', retryable: false, message } });
    expect(AutoSaveService.markDraftCloudSyncError).toHaveBeenCalledWith('same-local-id', message, expect.objectContaining({ kind: 'validation' }));
  });

  it("does not close a copy after the account changed", async () => {
    const wait = deferred<ReportDraft>();
    jest.mocked(reportDraftService.upsertFromLocalDraft).mockReturnValue(wait.promise);
    const syncing = DraftSyncService.syncDraft(draftFor());
    await Promise.resolve();
    jest.mocked(OfflineCaptureStore.getOwnerId).mockReturnValue('owner-b');
    wait.reject(refusal);
    expect(await syncing).toEqual({ status: 'skipped' });
    expect(AutoSaveService.closeReassignedDraft).not.toHaveBeenCalled();
  });
});

it('never syncs offline/manual captures even with Force sync', async () => {
  expect((await DraftSyncService.syncDraft({ ...draftFor(), captureMode: 'offline' }, { force: true })).status).toBe('skipped');
  expect((await DraftSyncService.syncDraft({ ...draftFor(), manualSubmissionRequired: true }, { force: true })).status).toBe('skipped');
  expect(reportDraftService.upsertFromLocalDraft).not.toHaveBeenCalled();
});

// 2026-10-11 phone test: a contract-number-only draft became an empty cloud draft.
it('never sends a draft with no photos or video to the cloud', async () => {
  expect((await DraftSyncService.syncDraft({ ...draftFor(), lots: [] })).status).toBe('skipped');
  expect((await DraftSyncService.syncDraft({ ...draftFor(), lots: [] }, { force: true })).status).toBe('skipped');
  expect(reportDraftService.upsertFromLocalDraft).not.toHaveBeenCalled();
  expect(AutoSaveService.markDraftCloudSyncError).not.toHaveBeenCalled();
});


it('resumes due copies after launch even if another draft cannot open, and skips checking clean originals', async () => {
  const old = AppState.currentState;
  const draft = draftFor();
  const clean = { ...draft, id: 'clean', cloudSyncedAt: draft.updatedAt };
  const blocked = { ...draft, id: 'blocked', cloudSyncErrorKind: 'auth' as const, cloudSyncError: 'Sign in' };
  AppState.currentState = 'active';
  jest.mocked(OfflineQueueService.isOnline).mockResolvedValue(true);
  jest.mocked(OfflineCaptureStore.reconcileDraftUploads).mockResolvedValue(undefined);
  jest.mocked(OfflineCaptureStore.listSummaries).mockResolvedValue(
    ['bad', clean.id, blocked.id, draft.id].map(id => ({id,captureMode:'online'})) as any);
  jest.mocked(OfflineCaptureStore.getDraft).mockImplementation(async id => {
    if (id === 'bad') throw new Error('unreadable draft');
    return id === clean.id ? clean : id === blocked.id ? blocked : draft;
  });
  jest.mocked(AutoSaveService.getDraft).mockResolvedValue(draft);
  try {
    DraftSyncService.init();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(OfflineCaptureStore.reconcileDraftUploads).toHaveBeenCalledWith('owner-a');
    expect(AutoSaveService.getDraft).toHaveBeenCalledTimes(1);
    expect(AutoSaveService.getDraft).toHaveBeenCalledWith(draft.id);
    expect(AutoSaveService.markDraftCloudSynced).toHaveBeenCalledTimes(1);
  } finally {
    DraftSyncService.cleanup();
    AppState.currentState = old;
  }
});
