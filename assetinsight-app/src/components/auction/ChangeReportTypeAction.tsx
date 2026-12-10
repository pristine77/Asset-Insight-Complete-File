import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useAppTheme } from '../../context/ThemeContext';
import auctioneerDeliveryService, {
  changeableReportTarget,
  type AuctioneerDeliverySummary,
  type ReportTypeChangeResult,
} from '../../services/auctioneerDeliveryService';

interface Props {
  delivery: AuctioneerDeliverySummary;
  onChanged: (result: ReportTypeChangeResult) => void;
}

/*
   Change report type (owner, 2026-12-09): a job claimed as the wrong type is
   copied into the other one, which opens at Preview. Offered until Send; the
   server checks that again. Amber so a wrong type is easy to spot.
*/
export default function ChangeReportTypeAction({ delivery, onChanged }: Props) {
  const { colors } = useAppTheme();
  const [busy, setBusy] = useState(false);
  const flight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const target = changeableReportTarget(delivery);
  if (!target) return null;
  const label = target === 'lotListing' ? 'Change to Lot Listing' : 'Change to Asset report';
  const job = delivery.contractNo ? `contract ${delivery.contractNo}` : 'this job';

  const run = async () => {
    if (flight.current) return;
    flight.current = true;
    setBusy(true);
    try {
      const result = await auctioneerDeliveryService.changeReportType(delivery);
      if (!mounted.current) return;
      onChanged(result);
    } catch (error) {
      if (!mounted.current) return;
      Alert.alert(
        'Report type not changed',
        error instanceof Error && error.message
          ? error.message
          : 'The report type change could not be confirmed. Refresh Reports to check the report before trying again.'
      );
    } finally {
      flight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const confirm = () => {
    if (flight.current) return;
    Alert.alert(
      target === 'lotListing' ? 'Change to a Lot Listing?' : 'Change to an Asset report?',
      target === 'lotListing'
        ? `The Asset report for ${job} becomes a Lot Listing. Its lots, lot numbers, condition report, photos and videos are copied. The new Lot Listing opens at Preview: check it, then tap Save. The Asset report's valuation write-up is not copied, and the Asset report is set aside.`
        : `The Lot Listing for ${job} becomes an Asset report. Its lots, lot numbers, condition report, photos and videos are copied. The new Asset report opens at Preview: fill in the appraisal details, then tap Save to submit it for approval. It can be sent to Auctioneer once it is approved and released. The Lot Listing is set aside.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: label, onPress: () => void run() },
      ]
    );
  };

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`${label}: ${delivery.contractNo || 'this job'}`}
      accessibilityHint="Picked the wrong report type when claiming? Copies this report into the other type. Allowed until you press Send."
      accessibilityState={{ disabled: busy, busy }}
      disabled={busy}
      activeOpacity={0.75}
      onPress={confirm}
      style={[styles.button, { borderColor: colors.warning, backgroundColor: colors.warningSoft }]}>
      {busy ? (
        <ActivityIndicator size="small" color={colors.warning} />
      ) : (
        <Feather name="repeat" size={16} color={colors.warning} />
      )}
      <Text style={[styles.text, { color: colors.text }]}>{busy ? 'Changing…' : label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    marginTop: 8,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 8,
    borderWidth: 1.5,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  text: { fontSize: 14, lineHeight: 20, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
});
