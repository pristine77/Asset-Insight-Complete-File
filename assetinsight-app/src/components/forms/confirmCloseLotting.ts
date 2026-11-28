/**
 * Create Lot & Close asks first (owner, 2026-11-27, circling the button on the
 * phone: "anywhere there is 'Create Lot and Close', a pop up says something
 * like Are you sure you have completed Lotting the Contract?").
 *
 * The Asset and Lot Listing forms call this for Create Lot & Close actions.
 */
import { Alert } from 'react-native';
import { getAuthOperationEpoch } from '../../services/authSessionOperation';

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
  const actorEpoch = getAuthOperationEpoch();
  let settled = false;
  const dismiss = () => { settled = true; };
  Alert.alert(CLOSE_LOTTING_TITLE, closeLottingQuestion(contractNo), [
    { text: CLOSE_LOTTING_CANCEL, style: 'cancel', onPress: dismiss },
    { text: CLOSE_LOTTING_CONFIRM, onPress: () => {
      if (settled) return;
      dismiss();
      if (getAuthOperationEpoch() === actorEpoch) onConfirm();
    } },
  ], { cancelable: true, onDismiss: dismiss });
}
