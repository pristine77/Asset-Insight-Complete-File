import { hasValidAuctioneerLotStructure } from '../components/forms/auctioneerFormPolicy';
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

function belongsToAssignment(
  draft: OfflineReportDraft,
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): boolean {
  return draft.type === type &&
    !FINISHED.includes(draft.submissionState || '') &&
    !isArrivalPhotoDraft(draft.formData) &&
    draft.formData?.auctioneerWorkItemId === setup.workItemId &&
    draft.formData?.clientSubmissionId === setup.clientSubmissionId &&
    draft.formData?.contractNo === setup.contract.contractNo;
}

export function matchesIncomingAssignment(
  draft: OfflineReportDraft,
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): boolean {
  return belongsToAssignment(draft, setup, type) && hasValidAuctioneerLotStructure(setup, draft.lots);
}

export function pickSavedIncomingDraft(
  drafts: OfflineReportDraft[],
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): string | undefined {
  let best: OfflineReportDraft | undefined;
  let bestCount = -1;
  let incompatibleCapture = false;
  for (const draft of drafts) {
    if (!belongsToAssignment(draft, setup, type)) continue;
    const count = mediaCount(draft);
    if (!hasValidAuctioneerLotStructure(setup, draft.lots)) {
      if (count > 0) incompatibleCapture = true;
      continue;
    }
    if (!best || count > bestCount || (count === bestCount && Date.parse(draft.updatedAt) > Date.parse(best.updatedAt))) {
      best = draft;
      bestCount = count;
    }
  }
  if (incompatibleCapture && bestCount <= 0) {
    throw new Error('The saved capture no longer matches the Schedule A lots. Open Drafts to review it. Your photos are unchanged.');
  }
  return best?.id;
}

export async function findSavedIncomingDraft(
  setup: AuctioneerWorkItemSetup,
  type: AuctioneerReportType
): Promise<string | undefined> {
  return pickSavedIncomingDraft(await OfflineCaptureStore.listDrafts(type), setup, type);
}
