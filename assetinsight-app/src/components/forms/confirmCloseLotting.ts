/**
 * Create Lot & Close asks first (owner, 2026-11-27, circling the button on the
 * phone: "anywhere there is 'Create Lot and Close', a pop up says something
 * like Are you sure you have completed Lotting the Contract?").
 *
 * Close ends this lotting session for the contract, so it is asked; Create Lot
 * & Continue is not. Used by the header buttons (AuctioneerFormHeader) and the
 * bottom buttons of the Asset and Lot Listing forms whenever they read
 * "Create Lot & Close" -- not while they read Resume upload, Save or Send. The
 * website asks the same (assetinsight-client AuctioneerContinueAction).
 */
import { Alert } from 'react-native';

export const CLOSE_LOTTING_TITLE = 'Finished lotting this contract?';
export const CLOSE_LOTTING_CONFIRM = 'Yes, Create Lot & Close';
export const CLOSE_LOTTING_CANCEL = 'No, keep lotting';

export function closeLottingQuestion(contractNo?: string | number | null): string {
  const contract = contractNo === undefined || contractNo === null || String(contractNo).trim() === ''
    ? 'this contract'
    : `Contract ${String(contractNo).trim()}`;
  return `Are you sure you have completed lotting ${contract}? Create Lot & Close sends this lot and closes the form.`;
}

/** Shows the question; `onConfirm` runs only on Yes. */
export function confirmCloseLotting(contractNo: string | number | null | undefined, onConfirm: () => void): void {
  Alert.alert(CLOSE_LOTTING_TITLE, closeLottingQuestion(contractNo), [
    { text: CLOSE_LOTTING_CANCEL, style: 'cancel' },
    { text: CLOSE_LOTTING_CONFIRM, onPress: onConfirm },
  ], { cancelable: true });
}
