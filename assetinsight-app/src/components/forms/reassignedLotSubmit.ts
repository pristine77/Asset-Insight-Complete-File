import { Alert } from 'react-native';
import AutoSaveService from '../../services/autoSaveService';
import type { AuctioneerLotReassigned } from '../../services/auctioneerErrors';

/**
 * A submit refused because the Auctioneer lot was reassigned in Auctioneer 2.0
 * and handed to someone else (owner, 2026-12-03: Asset Insight "closes their
 * draft for that lot. It tells them 'This lot was reassigned to …'").
 *
 * The form's draft is closed on this phone (AutoSaveService.closeReassignedDraft:
 * hidden from Drafts, no more cloud sync or backup, no file deleted), the
 * person is shown the server's message, and the form closes, because the lot
 * is no longer theirs to finish. Without this the form kept the upload
 * "paused" and offered Resume, which the server would refuse every time.
 *
 * Shared by LotListingFormSheet and AssetFormSheet; `stillCurrent` is the
 * form's own check that the person has not moved on to other work meanwhile,
 * and `close` is its own reset-and-close.
 */
export async function closeFormForReassignedLot(
  reassigned: AuctioneerLotReassigned,
  input: {
    draftId: string;
    ownerId: string | null;
    stillCurrent: () => boolean;
    close: () => void | Promise<void>;
  }
): Promise<void> {
  if (!input.stillCurrent()) return;
  if (input.ownerId) {
    // A local store failure must not keep the form open on a lot that is gone:
    // the next cloud sync meets the same refusal and closes the copy then.
    await AutoSaveService.closeReassignedDraft(input.draftId, {
      ownerId: input.ownerId,
      message: reassigned.message,
    }).catch(() => false);
  }
  if (!input.stillCurrent()) return;
  Alert.alert('Lot reassigned', reassigned.message);
  await input.close();
}
