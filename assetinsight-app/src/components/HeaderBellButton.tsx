import React from 'react';
import { StyleProp, StyleSheet, TouchableOpacity, View, ViewStyle } from 'react-native';
import { Feather } from '@expo/vector-icons';

/*
   The notifications bell in a screen's own header (owner 2026-12-04). It
   replaces the bell that floated over the top-right corner of Incoming,
   Approvals, Releases and Profile, where it covered those headers' Refresh
   and Back buttons. The screen passes its own icon-button style so the bell
   matches the buttons beside it; a red dot marks unread notifications.
*/
export default function HeaderBellButton({
  unreadCount = 0,
  onPress,
  style,
  color,
}: {
  unreadCount?: number;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  color: string;
}) {
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
      onPress={onPress}
      style={style}
      activeOpacity={0.85}>
      <Feather name="bell" size={20} color={color} />
      {unreadCount > 0 ? <View style={styles.dot} /> : null}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  dot: {
    position: 'absolute',
    top: 9,
    right: 9,
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: '#EF4444',
  },
});
