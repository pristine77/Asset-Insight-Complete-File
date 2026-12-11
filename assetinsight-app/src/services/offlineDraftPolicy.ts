import { isArrivalPhotoDraft } from './arrivalPhotoDraft';
import type { OfflineReportDraft } from './autoSaveService';
import { pauseActiveUploads } from './uploadCancellation';

// Closes the gap between tapping Offline and the next durable draft transaction.
const held = new Set<string>();
/** Durable user intent survives process death; restoring it never starts transport. */
export function needsExplicitUploadResume(state: unknown): boolean {
  return state === 'ready' || state === 'uploading' || state === 'paused';
}
/*
 * An explicit Offline choice stops active work, including background uploads.
 * Uncertain server acceptance keeps its original identity for explicit Resume;
 * no queued job may restart automatically. Cloud saves also stop at their next
 * gate because allowsCloudDraft() refuses a held draft.
 * An explicit Online choice lifts the hold; the draft's saved Offline mark is
 * cleared by the next save that carries switchToOnline (OfflineCaptureStore).
 */
export function setDraftCaptureMode(id: string, mode: 'online' | 'offline') {
  if (mode === 'offline') {
    held.add(id);
    pauseActiveUploads('offline_mode');
  } else {
    held.delete(id);
  }
}
export function allowsCloudDraft(draft: OfflineReportDraft) {
  return !isArrivalPhotoDraft(draft.formData) && !held.has(draft.id) && !draft.manualSubmissionRequired && !draft.formData.manualSubmissionRequired && draft.captureMode !== 'offline' && draft.formData.captureMode !== 'offline';
}
