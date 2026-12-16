import OfflineCaptureStore from './offlineCaptureStore';
import { isArrivalPhotoDraft } from './arrivalPhotoDraft';
import type { OfflineReportDraft } from './autoSaveService';
import type { AuctioneerReportType, AuctioneerWorkItemSetup } from './auctioneerService';

/*
 * Continue capture on a claimed Incoming contract reopens the draft this phone
 * already saved for that assignment. It used to start an empty form whenever
 * there was no "Create Lot & Continue" draft (2026-12-16: a 78-lot capture was
 * only reachable from Drafts, and the empty form shared the assignment's one
 * upload, so sending it would have locked the real capture out).
 *
 * Only a draft the form will accept is chosen: same work item, upload ID,
 * contract and form type, still editable. Several can match, because each
 * empty reopen saved one; the one with the most photos and videos wins, then
 * the newest. With no match the form starts empty, as before.
 */
const FINISHED = ['accepted', 'submitted', 'discarded'];

function mediaCount(draft: OfflineReportDraft): number {
  return draft.lots.reduce(
    (total, lot) =>
      total + (lot.mainImages?.length || 0) + (lot.extraImages?.length || 0) + (lot.videoFiles?.length || 0),
    0
  );
}

export function pickSavedIncomingDraft(
  drafts: OfflineReportDraft[],
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): string | undefined {
  const matches = drafts.filter(
    (draft) =>
      draft.type === type &&
      !FINISHED.includes(draft.submissionState || '') &&
      !isArrivalPhotoDraft(draft.formData) &&
      draft.formData?.auctioneerWorkItemId === setup.workItemId &&
      draft.formData?.clientSubmissionId === setup.clientSubmissionId &&
      draft.formData?.contractNo === setup.contract.contractNo
  );
  matches.sort(
    (a, b) => mediaCount(b) - mediaCount(a) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  );
  return matches[0]?.id;
}

export async function findSavedIncomingDraft(
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): Promise<string | undefined> {
  return pickSavedIncomingDraft(await OfflineCaptureStore.listDrafts(type), setup, type);
}
