/**
 * Jest stand-in for expo-av, whose native module does not exist under Jest
 * ("Cannot find native module 'ExponentAV'"). Jest uses this automatically for
 * every test that imports expo-av; a test's own jest.mock('expo-av', ...) still
 * wins. Added 2026-11-27 when the preview screen started playing lot videos.
 */
import React from 'react';
import { View } from 'react-native';

export const ResizeMode = { CONTAIN: 'contain', COVER: 'cover', STRETCH: 'stretch' } as const;

export function Video(props: { source?: { uri?: string }; testID?: string }) {
  return <View testID={props.testID ?? 'expo-av-video'} accessibilityLabel={props.source?.uri} />;
}

export const Audio = {
  setAudioModeAsync: async () => undefined,
  Sound: { createAsync: async () => ({ sound: { unloadAsync: async () => undefined } }) },
};
