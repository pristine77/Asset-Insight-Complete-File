import { Alert } from 'react-native';

/**
 * Owner, 2026-12-10: switching a draft back to Online starts its cloud backup.
 * Until then an Offline draft lived only on the phone until Submit, and deleting
 * the app lost it (contract 826105).
 *
 * An Online draft is saved only under a contract number, so captured work needs
 * one before it leaves Offline, or its later edits would stop being saved. A draft
 * opened from a saved Offline capture says what will upload first; switching new
 * work back and forth in the same form stays one tap.
 */
export function confirmLeaveOffline({ contractNo, photos, videos, savedOffline, onConfirm }: {
  contractNo: string;
  photos: number;
  videos: number;
  /** The form opened a saved Offline capture (its review mode). */
  savedOffline: boolean;
  onConfirm: () => void;
}): void {
  const hasFiles = photos > 0 || videos > 0;
  if (!hasFiles && !savedOffline) {
    onConfirm();
    return;
  }
  if (!contractNo.trim()) {
    Alert.alert(
      'Contract Number Required',
      'Enter a contract number before switching to Online. Until then this draft stays Offline, on this phone only.'
    );
    return;
  }
  if (!hasFiles || !savedOffline) {
    onConfirm();
    return;
  }
  const files = [
    photos ? `${photos} ${photos === 1 ? 'photo' : 'photos'}` : '',
    videos ? `${videos} ${videos === 1 ? 'video' : 'videos'}` : '',
  ].filter(Boolean).join(' and ');
  Alert.alert(
    'Back up this draft?',
    `Its ${files} will upload to the cloud in the background while the app is open and connected, using mobile data when there is no Wi-Fi. This does not submit the report.`,
    [
      { text: 'Stay Offline', style: 'cancel' },
      { text: 'Go Online', onPress: onConfirm },
    ],
    { cancelable: true }
  );
}
