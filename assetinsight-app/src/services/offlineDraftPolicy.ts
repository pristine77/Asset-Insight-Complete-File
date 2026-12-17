import { isArrivalPhotoDraft } from './arrivalPhotoDraft';
import type { OfflineReportDraft } from './autoSaveService';
import { getAuthOperationEpoch } from './authSessionOperation';
import { pauseActiveUploads } from './uploadCancellation';

// Closes the gap between tapping Offline and the next durable draft transaction.
const holdVersions = new Map<string, { version: symbol; held: boolean }>();
export type DraftOnlineSwitch = { draftId: string; ownerId: string; authEpoch: number; offlineVersion?: symbol };

export function prepareDraftOnlineSwitch(draftId: string, ownerId: string): DraftOnlineSwitch {
  return { draftId, ownerId, authEpoch: getAuthOperationEpoch(), offlineVersion: holdVersions.get(draftId)?.version };
}

export function isCurrentDraftOnlineSwitch(request: DraftOnlineSwitch, draftId: string, ownerId: string | null): boolean {
  return request.draftId === draftId && request.ownerId === ownerId && request.authEpoch === getAuthOperationEpoch()
    && request.offlineVersion === holdVersions.get(draftId)?.version;
}

export function commitDraftOnlineSwitch(request: DraftOnlineSwitch, draftId: string, ownerId: string) {
  if (isCurrentDraftOnlineSwitch(request, draftId, ownerId)) setDraftCaptureMode(draftId, 'online');
}
/** Durable user intent survives process death; restoring it never starts transport. */
export function needsExplicitUploadResume(state: unknown): boolean {
  return state === 'ready' || state === 'uploading' || state === 'paused';
}
/*
 * An explicit Offline choice stops active work, including background uploads.
 * Uncertain server acceptance keeps its original identity for explicit Resume;
 * no queued job may restart automatically. Cloud saves also stop at their next
 * gate because allowsCloudDraft() refuses a held draft.
 * OfflineCaptureStore lifts the hold after committing the explicit Online save.
 */
export function setDraftCaptureMode(id: string, mode: 'online' | 'offline') {
  if (mode === 'offline') {
    holdVersions.set(id, { version: Symbol(), held: true });
    pauseActiveUploads('offline_mode');
  } else {
    const hold = holdVersions.get(id);
    if (hold) hold.held = false;
  }
}
export function allowsCloudDraft(draft: OfflineReportDraft) {
  return !isArrivalPhotoDraft(draft.formData) && !holdVersions.get(draft.id)?.held && !draft.manualSubmissionRequired && !draft.formData.manualSubmissionRequired && draft.captureMode !== 'offline' && draft.formData.captureMode !== 'offline';
}
