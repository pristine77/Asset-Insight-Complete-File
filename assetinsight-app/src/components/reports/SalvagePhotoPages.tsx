import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';

const PAGE_SIZE = 20;

/** Limit live images/inputs without changing the index used by captions and evidence. */
export default function SalvagePhotoPages({ photos, label, renderPhoto }: {
  photos: string[];
  label: string;
  renderPhoto: (uri: string, index: number) => React.ReactNode;
}) {
  const { colors } = useAppTheme();
  const [page, setPage] = useState(0);
  const count = Math.ceil(photos.length / PAGE_SIZE);
  const selected = Math.max(0, Math.min(page, count - 1));
  const offset = selected * PAGE_SIZE;
  return (
    <>
      {count > 1 && (
        <ScrollView horizontal keyboardShouldPersistTaps="handled" style={styles.pages}>
          {Array.from({ length: count }, (_, i) => {
            const range = `${i * PAGE_SIZE + 1}–${Math.min((i + 1) * PAGE_SIZE, photos.length)}`;
            return (
              <TouchableOpacity
                key={i}
                accessibilityRole="button"
                accessibilityLabel={`${label} photo range ${range}`}
                accessibilityState={{ selected: selected === i }}
                style={[styles.page, { borderColor: selected === i ? colors.accent : colors.border }]}
                onPress={() => setPage(i)}>
                <Text style={{ color: selected === i ? colors.accent : colors.text }}>{range}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      )}
      {photos.slice(offset, offset + PAGE_SIZE).map((uri, i) => renderPhoto(uri, i + offset))}
    </>
  );
}

const styles = StyleSheet.create({
  pages: { flexGrow: 0, marginVertical: 8 },
  page: { minHeight: 44, justifyContent: 'center', marginRight: 8, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1 },
});
