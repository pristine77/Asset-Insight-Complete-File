import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useAppTheme } from '../context/ThemeContext';
import { canSaveSalvageDrafts, listSalvageDrafts, removeSalvageDraft, type SalvageDraft } from '../services/salvageDraftStore';

/**
 * Salvage forms kept on this phone (owner 2026-12-23: "It won't let us save the
 * info without pictures"), on the Drafts page beside the other saved work.
 */
export default function SalvageDraftList({ refreshing, onOpen, onCount }: {
  /** Reads the list again each time a page refresh ends. */
  refreshing: boolean;
  onOpen: (id: string) => void;
  onCount: (count: number) => void;
}) {
  const { colors } = useAppTheme();
  const [drafts, setDrafts] = useState<SalvageDraft[]>([]);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const load = useCallback(async () => {
    try {
      const next = canSaveSalvageDrafts() ? await listSalvageDrafts() : [];
      if (!mounted.current) return;
      setDrafts(next);
      setError('');
      onCount(next.length);
    } catch {
      if (mounted.current) setError('Saved Salvage forms could not be read. Pull down to try again.');
    }
  }, [onCount]);
  useEffect(() => { if (!refreshing) void load(); }, [load, refreshing]);

  const discard = (draft: SalvageDraft) => Alert.alert('Discard this Salvage form?',
    'What was entered is removed from this phone. Photos in your gallery are not deleted.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => {
        void removeSalvageDraft(draft.id).then(load).catch(() => { if (mounted.current) setError('That form could not be removed. Try again.'); });
      } },
    ]);

  if (!drafts.length && !error) return null;
  return (
    <View style={styles.section}>
      <Text style={[styles.title, { color: colors.text }]}>Salvage forms · {drafts.length}</Text>
      <Text style={[styles.small, { color: colors.textSecondary }]}>Not uploaded yet. They are only on this phone, so do not uninstall the app before uploading them.</Text>
      {error ? <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text> : null}
      {drafts.map((draft) => {
        const name = [draft.form.fileNumber || 'No file number', draft.form.insuredName].filter((value) => value.trim()).join(' · ');
        const photos = draft.photos.reduce((sum, list) => sum + list.length, 0);
        return (
          <View key={draft.id} style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
            <View style={styles.cardTop}>
              <View style={styles.typeIcon}><Feather name="truck" size={16} color="#DC2626" /></View>
              <View style={styles.cardText}>
                <Text numberOfLines={1} style={[styles.heading, { color: colors.text }]}>{name}</Text>
                <Text style={[styles.small, { color: colors.textSecondary }]}>
                  {draft.auctioneer ? `Contract ${draft.auctioneer.contract.contractNo} · ` : ''}{photos ? `${photos} photo${photos === 1 ? '' : 's'}` : 'No photos yet'}
                </Text>
                <Text style={[styles.small, { color: colors.textMuted }]}>Saved on this phone · {new Date(draft.savedAt).toLocaleString()}</Text>
              </View>
            </View>
            <View style={styles.buttonRow}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Continue ${name}`} onPress={() => onOpen(draft.id)}
                style={[styles.button, styles.primary, { backgroundColor: colors.accent }]}>
                <Text style={[styles.buttonText, { color: colors.accentText }]}>Continue</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Discard ${name}`} onPress={() => discard(draft)}
                style={[styles.button, styles.discard, { borderColor: colors.dangerSoft }]}>
                <Text style={[styles.buttonText, { color: colors.danger }]}>Discard</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8, marginVertical: 12 },
  title: { fontSize: 17, fontWeight: '700' },
  small: { fontSize: 12, lineHeight: 17 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, gap: 8 },
  heading: { fontSize: 15, fontWeight: '600' },
  cardTop: { flexDirection: 'row', gap: 10 },
  cardText: { flex: 1, gap: 2 },
  typeIcon: { width: 32, height: 32, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FEE2E2' },
  buttonRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  button: { minHeight: 44, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: 'transparent', justifyContent: 'center' },
  primary: { flex: 3, alignItems: 'center' },
  discard: { flex: 1.4, alignItems: 'center' },
  buttonText: { fontSize: 13, fontWeight: '600' },
});
