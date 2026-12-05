import React from 'react';
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useAppTheme } from '../context/ThemeContext';

/**
 * An item's place in its list, 1 to n, as a small dark circle (owner,
 * 2026-12-04/05: "number the files in incoming", then "add numbering to all
 * tasks in the App and Web"). Screen readers hear "3 of 15".
 */
export default function ListNumberBadge({
  index,
  total,
  style,
}: {
  /** Zero-based position in the list as shown. */
  index: number;
  total: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, isDark } = useAppTheme();
  return (
    <View
      style={[styles.badge, { backgroundColor: isDark ? colors.borderStrong : colors.graphite }, style]}
      accessible
      accessibilityLabel={`${index + 1} of ${total}`}>
      <Text style={styles.text}>{index + 1}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    minWidth: 28,
    height: 28,
    paddingHorizontal: 7,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  text: { fontSize: 13, fontWeight: '800', color: '#FFFFFF' },
});
