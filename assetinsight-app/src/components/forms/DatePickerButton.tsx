import React, { useState } from 'react';
import { Modal, Platform, StyleProp, StyleSheet, Text, TouchableOpacity, View, ViewStyle } from 'react-native';
import { Feather } from '@expo/vector-icons';
import DateTimePicker, { DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { textBoxDepth } from './textBoxStyle';

/*
   A date field that opens the device calendar instead of a typed
   YYYY-MM-DD (owner 2026-12-04: Salvage first, then Real estate). The value
   stays a YYYY-MM-DD string on the device's own calendar day: toISOString()
   is UTC, so an evening report in Canada used to show tomorrow's date.
   The form draws its own label above the button.
*/

export const isoDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Noon on that day, so no time zone moves it to the day before or after. */
export const parseDate = (value: string): Date => {
  const [year, month, day] = String(value).split('-').map(Number);
  const parsed = year && month && day ? new Date(year, month - 1, day, 12, 0, 0) : new Date(value);
  return isNaN(parsed.getTime()) ? new Date() : parsed;
};

export const formatDateDisplay = (value: string): string =>
  parseDate(value).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

export default function DatePickerButton({
  label,
  value,
  onChange,
  accentColor = '#DC2626',
  style,
}: {
  /** Read by screen readers and shown as the iOS picker's title. */
  label: string;
  /** YYYY-MM-DD */
  value: string;
  onChange: (value: string) => void;
  /** Colour of the iOS picker's Done. */
  accentColor?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [open, setOpen] = useState(false);
  const change = (event: DateTimePickerEvent, selected?: Date) => {
    if (Platform.OS === 'android') setOpen(false);
    if (event.type === 'set' && selected) onChange(isoDate(selected));
  };
  return (
    <>
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${label}, ${formatDateDisplay(value)}`}
        style={[styles.button, style]}
        onPress={() => setOpen(true)}>
        <Feather name="calendar" size={18} color="#6B7280" />
        <Text style={styles.buttonText} numberOfLines={1}>{formatDateDisplay(value)}</Text>
        <Feather name="chevron-down" size={18} color="#9CA3AF" />
      </TouchableOpacity>
      {open &&
        (Platform.OS === 'ios' ? (
          <Modal transparent animationType="slide" visible onRequestClose={() => setOpen(false)}>
            <View style={styles.modalOverlay}>
              <View style={styles.modalContent}>
                <View style={styles.modalHeader}>
                  <Text style={styles.modalTitle}>{label}</Text>
                  <TouchableOpacity onPress={() => setOpen(false)} accessibilityRole="button">
                    <Text style={[styles.modalDone, { color: accentColor }]}>Done</Text>
                  </TouchableOpacity>
                </View>
                <DateTimePicker value={parseDate(value)} mode="date" display="spinner" onChange={change} />
              </View>
            </View>
          </Modal>
        ) : (
          <DateTimePicker value={parseDate(value)} mode="date" display="default" onChange={change} />
        ))}
    </>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    // Looks like the forms' text boxes.
    ...textBoxDepth,
    borderRadius: 10,
    paddingHorizontal: 12,
    minHeight: 48,
  },
  buttonText: {
    flex: 1,
    fontSize: 15,
    color: '#1F2937',
  },
  modalOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
  },
  modalContent: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 24,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  modalTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#1F2937',
  },
  modalDone: {
    fontSize: 16,
    fontWeight: '600',
  },
});
