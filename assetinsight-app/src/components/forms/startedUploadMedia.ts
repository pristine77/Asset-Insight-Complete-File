import type React from 'react';
import { Alert } from 'react-native';
import type { MixedLot, PhotoFile } from '../camera/types';
import { getErrorStatus } from '../../services/connectivityService';
import { getPhotoUploadUri } from '../../utils/photoFileUtils';

/*
 * An Incoming upload keeps one submission for its work item, and the server
 * compares every retry with the photo and video list the upload started with
 * (reportUploadSession.controller.ts, SUBMISSION_MANIFEST_CHANGED). Ordinary
 * reports can replace a changed upload; Incoming work cannot. So once an
 * Incoming upload has started, removing, adding, moving or editing a photo or
 * video left it unable to finish: on 2026-12-15 an appraiser removed a
 * walkthrough video that would not send, and every Resume was then refused.
 * While such an upload is unfinished, the form refuses those edits and says why.
 */

// A failed missing-file check must not turn an editable, never-sent draft
// into a paused upload whose missing markers can no longer be replaced.
export function blockMissingIncomingMedia(lots: MixedLot[]): boolean {
  const missing = (file: PhotoFile) => file.availability === 'missing' || file.missing === true;
  if (!lots.some(lot => lot.files.some(missing) || lot.extraFiles?.some(missing) ||
    (lot.videoFile && missing(lot.videoFile)))) return false;
  Alert.alert('Missing media', 'Remove or replace the missing photos or video before submitting. Your draft is still editable.');
  return true;
}

// Refusals that say nothing about whether an earlier attempt reached the server,
// or that are about the account or an upload already there.
const UNDECIDED_REFUSALS = new Set([401, 403, 408, 409, 425, 429]);

/**
 * True when the server refused to start this upload at all, so nothing of it
 * exists there and the form may stay editable. On 2026-12-23 an Appraisal was
 * refused for a lot without photos, and the form then locked as if the upload
 * had started: the appraiser could neither fill nor remove that lot. The caller
 * still rules out a draft that was already paused, which may have an upload.
 */
export function refusedBeforeUploadStarted(error: any): boolean {
  const status = getErrorStatus(error);
  return status !== undefined && status >= 400 && status < 500 && !UNDECIDED_REFUSALS.has(status) &&
    /\/upload-session\/?$/.test(String(error?.config?.url || ''));
}

/**
 * Every file the upload sends, in order, as the server's manifest sees it. A lot
 * without media is not counted: no upload starts with one, so adding or removing
 * it never changes what a started upload sent.
 */
export function uploadMediaSignature(lots: MixedLot[]): string {
  const entries: string[] = [];
  lots.filter(lot => lot.files.length || lot.extraFiles?.length || lot.videoFile).forEach((lot, lotIndex) => {
    lot.files.forEach((file, index) => entries.push([lotIndex, 'main', index, getPhotoUploadUri(file), file.name, file.type].join('|')));
    (lot.extraFiles || []).forEach((file, index) => entries.push([lotIndex, 'extra', index, getPhotoUploadUri(file), file.name, file.type].join('|')));
    if (lot.videoFile) entries.push([lotIndex, 'video', 0, lot.videoFile.uri, lot.videoFile.name, lot.videoFile.type].join('|'));
  });
  return JSON.stringify(entries);
}

export const STARTED_UPLOAD_MEDIA_TITLE = 'Upload already started';
export const STARTED_UPLOAD_MEDIA_MESSAGE =
  'This Incoming upload has already started, and it can only finish with the same photos and video. ' +
  'Tap Resume upload to finish it. If a photo or video keeps failing, keep this draft and contact support; ' +
  'do not remove it.';

export function alertStartedUploadMedia() {
  Alert.alert(STARTED_UPLOAD_MEDIA_TITLE, STARTED_UPLOAD_MEDIA_MESSAGE);
}

/**
 * Wraps the lots setter given to the lot editor. While isLocked() is true, an
 * edit that changes the uploaded photos or video is refused with an alert;
 * lot numbers, titles, covers and other details still change as before.
 */
export function guardStartedUploadMedia(
  setLots: React.Dispatch<React.SetStateAction<MixedLot[]>>,
  getLots: () => MixedLot[],
  isLocked: () => boolean,
): React.Dispatch<React.SetStateAction<MixedLot[]>> {
  return (update) => {
    if (isLocked()) {
      const current = getLots();
      const next = typeof update === 'function' ? update(current) : update;
      if (uploadMediaSignature(next) !== uploadMediaSignature(current)) {
        alertStartedUploadMedia();
        return;
      }
    }
    setLots(update);
  };
}
