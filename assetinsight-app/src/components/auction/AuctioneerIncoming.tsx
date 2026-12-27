import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import UploadContinuationPanel from '../UploadContinuationPanel';
import durableContinuationService from '../../services/durableContinuationService';
import OfflineCaptureStore from '../../services/offlineCaptureStore';
import { findSavedIncomingDraft } from '../../services/savedIncomingDraft';
import { getAuthOperationEpoch } from '../../services/authSessionOperation';
import { auctioneerErrorMessage, auctioneerReopenErrorMessage, auctioneerReopenReason } from '../../services/auctioneerErrors';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useAppTheme, type AppThemeColors } from '../../context/ThemeContext';
import auctioneerService, {
  type ArrivalPhotoRequest,
  type CompletedArrivalPhotoRequest,
  type AuctioneerIncomingItem,
  type AuctioneerClaimType,
  type AuctioneerSalvageSetup,
  type AuctioneerWorkItemSetup,
  isAppraisal,
  isEditableAuctioneerSetup,
  isEditableSalvageSetup,
  isOwnIncomingWork,
} from '../../services/auctioneerService';
import AssetFormSheet from '../forms/AssetFormSheet';
import LotListingFormSheet from '../forms/LotListingFormSheet';
import SalvageFormSheet from '../forms/SalvageFormSheet';
import { openAppraisalSalvageDraft, type OpenedSalvageDraft } from '../../services/salvageDraftStore';
import AuctioneerReopenAction from './AuctioneerReopenAction';
import {
  alsoWithText,
  appraisalReturnText,
  appraisalScope,
  hasValue,
  plural,
  readableCase,
  sameName,
  shortDate,
  staleListText,
} from './incomingText';
import ListNumberBadge from '../ListNumberBadge';

type ChipTone = 'info' | 'warning' | 'violet' | 'success' | 'neutral';

// Each queue tab's share of the row, by the width of its name as drawn
// (Outstanding 218, Completed 178, Arrival Photos 221 on the test phone), so
// all three names shrink alike on a narrow phone; equal thirds left
// "Completed" full size beside a much smaller "Arrival Photos".
const TAB_WEIGHT = { outstanding: 12, completed: 10, arrival: 12 } as const;

/** The status chip on a contract card: blue to start, amber in progress, violet report, green sent. */
function statusChip(item: AuctioneerIncomingItem): { label: string; tone: ChipTone } {
  if (item.lotRemoved) return { label: 'Removed in Auctioneer', tone: 'warning' };
  if (item.lotPushedAgain) return { label: 'Ready to send', tone: 'success' };
  switch (item.status) {
    case 'sent':
      return { label: 'Sent to Auctioneer', tone: 'success' };
    case 'available':
      return { label: 'Available', tone: 'info' };
    case 'claimed':
      return { label: 'Capture in progress', tone: 'warning' };
    case 'abandoned':
      return { label: 'Claim released', tone: 'neutral' };
    default:
      return { label: 'Report created', tone: 'violet' };
  }
}

interface Props {
  refreshVersion?: number;
  onOpenReport: (reportId: string, reportType: AuctioneerClaimType) => void;
}

/*
   An available card's choices. An Appraisal (from Auctioneer 2.0) offers
   Asset Listing and Salvage, never Lot Listing (owner 2026-12-19: "can the add
   Salvage option so user can do salvage report?", "Remove the Lot Listing",
   "Since this report came through Appraisal in A2"). "Salvage is only done by
   one person. No need for merging": an Appraisal pushed to several people
   offers Asset Listing only, so their reports can merge; the server names
   the choices (reportTypes), shown exactly as sent. An older server sends
   none: a legacy Appraisal (selectedReportType salvage) is Salvage only, any
   other Asset only, as the server accepts.
*/
export function incomingChoices(item: AuctioneerIncomingItem): AuctioneerClaimType[] {
  if (!isAppraisal(item)) return ['asset', 'lotListing'];
  const offered = (['asset', 'salvage'] as const).filter((type) => item.reportTypes?.includes(type));
  if (offered.length) return offered;
  return item.selectedReportType === 'salvage' ? ['salvage'] : ['asset'];
}

/** Asks before an Appraisal becomes a Salvage report, which it then stays (2026-12-19). */
function confirmSalvageClaim(contractNo: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Open as Salvage?',
      `Contract ${contractNo} becomes your Salvage report and stays one; it is not merged with other reports.`,
      [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        { text: 'Open as Salvage', onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    );
  });
}

const CHOICE = {
  asset: { label: 'Asset Listing', name: 'Asset', icon: 'file-text' },
  lotListing: { label: 'Lot Listing', name: 'Lot Listing', icon: 'list' },
  salvage: { label: 'Salvage', name: 'Salvage', icon: 'tool' },
} as const;

export function retainAuctioneerAccessRevision(
  item: AuctioneerIncomingItem,
  receiptRevision?: string | number
): AuctioneerIncomingItem {
  return { ...item, accessRevision: item.accessRevision ?? receiptRevision };
}

/** Matches the web queue: sent work is Completed; every other state stays Outstanding. */
export default function AuctioneerIncoming({ refreshVersion = 0, onOpenReport }: Props) {
  const { colors, isDark } = useAppTheme();
  const styles = useMemo(() => createStyles(colors, isDark), [colors, isDark]);
  const [items, setItems] = useState<AuctioneerIncomingItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [enabled, setEnabled] = useState(false);
  // Arrival Photos is the third tab (owner, 2026-11-03): lots the office asked
  // this user to photograph on arrival. Read with the contracts, never fatal.
  const [queueTab, setQueueTab] = useState<'outstanding' | 'completed' | 'arrival'>('outstanding');
  const [arrivalRequests, setArrivalRequests] = useState<ArrivalPhotoRequest[]>([]);
  const [arrivalRequest, setArrivalRequest] = useState<ArrivalPhotoRequest | null>(null);
  // Waiting / Completed inside the Arrival Photos tab (owner, 2026-11-04, as on
  // the website): the requests still to photograph, and the ones already sent.
  const [arrivalView, setArrivalView] = useState<'waiting' | 'completed'>('waiting');
  const [completedArrival, setCompletedArrival] = useState<CompletedArrivalPhotoRequest[]>([]);
  const [arrivalErrors, setArrivalErrors] = useState({ waiting: '', completed: '' });
  const [unavailableMessage, setUnavailableMessage] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Set when Auctioneer 2.0 was slow and the server sent its last good list.
  const [staleSince, setStaleSince] = useState('');
  const [permissionRevision, setPermissionRevision] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const [setup, setSetup] = useState<AuctioneerWorkItemSetup | null>(null);
  const [salvageSetup, setSalvageSetup] = useState<AuctioneerSalvageSetup | null>(null);
  const [salvageDraft, setSalvageDraft] = useState<OpenedSalvageDraft | null>(null);
  const [draftId, setDraftId] = useState<string>();
  const readRevision = useRef(0);
  const mounted = useRef(true);
  const claimLock = useRef(false);
  const uncertainReopens = useRef(new Set<string>());
  const receivedRevisions = useRef(new Map<string, string | number>());
  const queueOwner = useRef(OfflineCaptureStore.getOwnerId());
  const queueAuthEpoch = useRef(getAuthOperationEpoch());

  /*
    refresh shows the pull-down spinner. fresh asks the server to read
    Auctioneer 2.0 again rather than reuse its list from the last few seconds:
    only the refresh button, pull-down, Retry and Re-Open do, as on the
    website (2026-12-07: fresh reads took 10–15 s, and closing every form
    forced one, so the phone showed "could not connect" far more often).
  */
  const load = useCallback(async (refresh = false, fresh = refresh) => {
    const revision = ++readRevision.current;
    const owner = OfflineCaptureStore.getOwnerId();
    const authEpoch = getAuthOperationEpoch();
    if (owner !== queueOwner.current || authEpoch !== queueAuthEpoch.current) {
      queueOwner.current = owner;
      queueAuthEpoch.current = authEpoch;
      receivedRevisions.current.clear();
      uncertainReopens.current.clear();
      setItems([]);
      setArrivalRequests([]);
      setCompletedArrival([]);
      setArrivalErrors({ waiting: '', completed: '' });
      setArrivalRequest(null);
      setNotice('');
      setStaleSince('');
    }
    const isCurrent = () =>
      mounted.current &&
      revision === readRevision.current &&
      owner === OfflineCaptureStore.getOwnerId() &&
      authEpoch === getAuthOperationEpoch();
    setError('');
    setPermissionRevision((value) => value + 1);
    if (refresh) setRefreshing(true);
    else setLoading(true);
    try {
      const status = await auctioneerService.getStatus();
      if (!isCurrent()) return false;
      const available = status.enabled && status.configured;
      setEnabled(available);
      setUnavailableMessage(
        !status.enabled
          ? 'Incoming is currently disabled for your account. Contact your administrator.'
          : !status.configured
            ? 'Incoming needs an Auctioneer connection. Contact your administrator to configure it.'
            : ''
      );
      if (!available) {
        setItems([]);
        setArrivalRequests([]);
        setCompletedArrival([]);
        setArrivalErrors({ waiting: '', completed: '' });
        setArrivalRequest(null);
        setStaleSince('');
        return false;
      }
      const [next, arrival, sent] = await Promise.all([
        auctioneerService.getIncoming(fresh),
        // An unreadable arrival list keeps the last one; contracts still load.
        auctioneerService.getArrivalPhotoRequests().then(rows => ({ rows, error: '' }), cause => ({ rows: null, error: auctioneerErrorMessage(cause, 'Could not load waiting arrival photos. Retry to check for updates.') })),
        auctioneerService.getCompletedArrivalPhotoRequests().then(rows => ({ rows, error: '' }), cause => ({ rows: null, error: auctioneerErrorMessage(cause, 'Could not load completed arrival photos. Retry to check for updates.') })),
      ]);
      if (!isCurrent()) return false;
      if (arrival.rows) setArrivalRequests(arrival.rows);
      if (sent.rows) setCompletedArrival(sent.rows);
      setArrivalErrors({ waiting: arrival.error, completed: sent.error });
      setStaleSince(next.staleSince ?? '');
      setItems(next.map((item) => retainAuctioneerAccessRevision(
        item,
        receivedRevisions.current.get(item.contractId)
      )));
      if (!next.staleSince) uncertainReopens.current.clear();
      setPermissionRevision((value) => value + 1);
      return true;
    } catch (cause) {
      if (isCurrent()) {
        setError(
          auctioneerErrorMessage(
            cause,
            'Could not load assigned contracts. Check your connection and retry.'
          )
        );
      }
      return false;
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void load(refreshVersion > 0);
    return () => {
      mounted.current = false;
      readRevision.current += 1;
    };
  }, [load, refreshVersion]);

  const open = useCallback(
    async (item: AuctioneerIncomingItem, reportType: AuctioneerClaimType) => {
      const owner = OfflineCaptureStore.getOwnerId();
      const ownsWork = isOwnIncomingWork(item, owner);
      if (
        claimLock.current ||
        item.status === 'abandoned' ||
        uncertainReopens.current.has(item.contractId) ||
        (item.status !== 'available' && !ownsWork)
      ) return;
      claimLock.current = true;
      const authEpoch = getAuthOperationEpoch();
      const isCurrent = () =>
        mounted.current &&
        OfflineCaptureStore.getOwnerId() === owner &&
        getAuthOperationEpoch() === authEpoch;
      // One tap must not lock an Appraisal as Salvage by mistake (2026-12-19).
      if (reportType === 'salvage' && !ownsWork && !(await confirmSalvageClaim(item.contractNo))) {
        claimLock.current = false;
        return;
      }
      if (!isCurrent()) {
        claimLock.current = false;
        return;
      }
      setOpening(item.cycleKey);
      setError('');
      try {
        if (reportType === 'salvage') {
          // An Appraisal's Salvage report is made in the Salvage form (owner 2026-12-19).
          const salvage = ownsWork && item.workItemId
            ? await auctioneerService.getSalvageSetup(item.workItemId)
            : await auctioneerService.claimSalvage(item.cycleKey);
          if (!isCurrent()) return;
          if (salvage.reportId) onOpenReport(salvage.reportId, 'salvage');
          else if (!isEditableSalvageSetup(salvage)) {
            throw new Error(
              'This work is no longer available for a new capture. Refresh Incoming to check its report.'
            );
          } else {
            // The form this phone saved for the same Appraisal, never an empty one over it (2026-12-23).
            const saved = await openAppraisalSalvageDraft(salvage.workItemId).catch(() => {
              throw new Error('The form saved on this phone could not be read. Close the app, open it again and retry.');
            });
            if (!isCurrent()) return;
            setSalvageDraft(saved);
            setSalvageSetup(salvage);
          }
          return;
        }
        const next = ownsWork && item.workItemId
          ? await auctioneerService.getSetup(item.workItemId)
          : await auctioneerService.claim(item.cycleKey, reportType);
        if (!isCurrent()) return;
        if (next.reportId) onOpenReport(next.reportId, next.reportType);
        else {
          if (!isEditableAuctioneerSetup(next, reportType)) {
            throw new Error(
              'This work is no longer available for a new capture. Refresh Incoming to check its report.'
            );
          }
          // A Continue request's next lot first, else this phone's own saved
          // draft for the assignment; an empty form only when there is neither.
          const savedDraft = owner
            ? (await durableContinuationService.successorDraft(next)) ??
              (await findSavedIncomingDraft(next, reportType))
            : undefined;
          if (!isCurrent()) return;
          setDraftId(savedDraft);
          setSetup(next); // The boundary rechecks claimed/unused state.
        }
      } catch (cause) {
        if (isCurrent()) {
          const message = auctioneerErrorMessage(
            cause,
            'Could not open this contract. Refresh Incoming and try again.'
          );
          // The card may have changed (claimed, or no longer offered): show it
          // as it is now, then the reason (2026-12-19).
          await load(true, false).catch(() => undefined);
          if (isCurrent()) setError(message);
        }
      } finally {
        claimLock.current = false;
        if (isCurrent()) setOpening(null);
      }
    },
    [load, onOpenReport]
  );

  const reopen = useCallback(async (item: AuctioneerIncomingItem, confirmationRecovery: boolean) => {
    if (claimLock.current || (uncertainReopens.current.has(item.contractId) && !confirmationRecovery)) return;
    claimLock.current = true;
    const owner = OfflineCaptureStore.getOwnerId();
    const epoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && owner === OfflineCaptureStore.getOwnerId() && epoch === getAuthOperationEpoch();
    setOpening(item.cycleKey);
    setNotice('');
    setError('');
    let mutationStarted = false;
    try {
      const permission = await auctioneerService.getCapturePermission(item.contractId);
      if (!isCurrent()) return;
      if (confirmationRecovery ? permission.confirmationPending !== true : permission.reopen.allowed !== true) {
        setError(permission.confirmationPending
          ? 'The previous Re-Open needs confirmation. Use Check Re-Open to check its outcome.'
          : auctioneerReopenReason(permission.reopen.reason) || 'This contract is no longer available for Re-Open. Refresh Incoming to check its status.');
        return;
      }
      // Re-check immediately before the mutation; visibility alone never grants capture access.
      uncertainReopens.current.add(item.contractId);
      mutationStarted = true;
      const receipt = await auctioneerService.reopenContract(item.contractId);
      if (!isCurrent()) return;
      receivedRevisions.current.set(item.contractId, receipt.accessRevision);
      setItems((current) => current.map((row) => row.contractId === item.contractId ? { ...row, accessRevision: receipt.accessRevision } : row));
      const refreshed = await load(true);
      if (!isCurrent()) return;
      if (refreshed) {
        setQueueTab('outstanding');
        setNotice(receipt.alreadyOpen
          ? 'This contract is already open. Choose Asset or Lot Listing in Outstanding to add more lots.'
          : 'Contract re-opened. Choose Asset or Lot Listing in Outstanding to add more lots.');
      } else setNotice('Re-Open is confirmed. Refresh Incoming to load the available work.');
    } catch (cause) {
      if (!isCurrent()) return;
      if (mutationStarted) uncertainReopens.current.add(item.contractId);
      setError(auctioneerReopenErrorMessage(cause));
    } finally {
      claimLock.current = false;
      if (isCurrent()) {
        setOpening(null);
        setPermissionRevision((value) => value + 1);
      }
    }
  }, [load]);

  /*
    An Appraisal's approved and released report goes back to Auctioneer 2.0
    when its user sends it (owner 2026-12-05), as on the website; a failed send
    is kept and shown with Retry. Auctioneer files the same PDF once, so
    sending again is always safe.
  */
  const sendAppraisal = useCallback(async (item: AuctioneerIncomingItem) => {
    const state = item.salvageReturn?.state;
    const owner = OfflineCaptureStore.getOwnerId();
    if (
      claimLock.current || !item.workItemId || !isAppraisal(item) ||
      (state !== 'ready' && state !== 'failed') || !isOwnIncomingWork(item, owner)
    ) return;
    claimLock.current = true;
    const epoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && owner === OfflineCaptureStore.getOwnerId() && epoch === getAuthOperationEpoch();
    setOpening(item.cycleKey);
    setNotice('');
    setError('');
    try {
      const result = await auctioneerService.sendAppraisalReport(item.workItemId);
      if (!isCurrent()) return;
      setItems((current) => current.map((row) =>
        row.workItemId === result.workItemId && row.cycleKey === item.cycleKey
          ? { ...row, status: result.status, salvageReturn: result.salvageReturn }
          : row));
      if (result.salvageReturn.state === 'failed') {
        setError(result.salvageReturn.error || 'The report could not be sent to Auctioneer 2.0. Try again.');
      } else if (result.salvageReturn.state === 'sent') {
        setNotice(`Contract ${item.contractNo}: the report was sent to Auctioneer 2.0. It is now under Completed.`);
      }
    } catch (cause) {
      if (isCurrent()) setError(auctioneerErrorMessage(cause, 'The report could not be sent to Auctioneer 2.0. Try again.'));
    } finally {
      claimLock.current = false;
      if (isCurrent()) setOpening(null);
    }
  }, []);

  /*
    A Proposal shared by several people (owner 2026-12-11): each person sends
    their Asset report to the Originator, the salesperson named on it, who
    merges everyone's into one report, gets it approved and sends that one to
    Auctioneer 2.0. "The 'Send to Originator' button will only show when it is
    applicable": the server says when (canSendToOriginator). A person may take
    their report back until the merged report is sent.
  */
  const handOver = useCallback(async (item: AuctioneerIncomingItem, action: 'send' | 'takeBack') => {
    const shared = item.sharedProposal;
    const owner = OfflineCaptureStore.getOwnerId();
    if (
      claimLock.current || !item.workItemId || !shared || shared.originator.isMe ||
      !isOwnIncomingWork(item, owner) ||
      (action === 'send'
        ? shared.canSendToOriginator !== true
        : !shared.sentToOriginator || shared.sentToOriginator.merged === true)
    ) return;
    claimLock.current = true;
    const epoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && owner === OfflineCaptureStore.getOwnerId() && epoch === getAuthOperationEpoch();
    const name = shared.originator.name;
    setOpening(item.cycleKey);
    setNotice('');
    setError('');
    try {
      // The card changes at once; the refresh after it brings the server's own state.
      if (action === 'send') {
        const result = await auctioneerService.sendToOriginator(item.workItemId);
        if (!isCurrent()) return;
        setItems((current) => current.map((row): AuctioneerIncomingItem =>
          row.cycleKey === item.cycleKey && row.sharedProposal
            ? { ...row, sharedProposal: { originator: row.sharedProposal.originator, sentToOriginator: { at: result.sentToOriginator.at } } }
            : row));
        setNotice(`Contract ${item.contractNo}: your report was sent to ${name} to merge.`);
      } else {
        await auctioneerService.takeBackFromOriginator(item.workItemId);
        if (!isCurrent()) return;
        setItems((current) => current.map((row): AuctioneerIncomingItem =>
          row.cycleKey === item.cycleKey && row.sharedProposal
            ? { ...row, sharedProposal: { originator: row.sharedProposal.originator } }
            : row));
        setNotice(`Contract ${item.contractNo}: your report was taken back from ${name}.`);
      }
      await load(true, false);
    } catch (cause) {
      if (isCurrent()) {
        setError(auctioneerErrorMessage(
          cause,
          action === 'send'
            ? `Your report could not be sent to ${name}. Refresh Incoming and try again.`
            : `Your report could not be taken back from ${name}. Refresh Incoming and try again.`
        ));
      }
    } finally {
      claimLock.current = false;
      if (isCurrent()) setOpening(null);
    }
  }, [load]);

  const confirmSendToOriginator = useCallback((item: AuctioneerIncomingItem) => {
    const name = item.sharedProposal?.originator.name;
    if (!name || claimLock.current) return;
    Alert.alert(
      `Send to ${name}?`,
      `${name} merges everyone's reports for contract ${item.contractNo} and sends one report to Auctioneer 2.0. You can take yours back until then.`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Send', onPress: () => void handOver(item, 'send') },
      ]
    );
  }, [handOver]);

  /** A report whose lot the office deleted (owner 2026-12-26). It leaves Incoming only when the user asks. */
  const removeFromIncoming = useCallback(async (item: AuctioneerIncomingItem) => {
    const owner = OfflineCaptureStore.getOwnerId();
    if (claimLock.current || !item.workItemId || !item.lotRemoved || !isOwnIncomingWork(item, owner)) return;
    claimLock.current = true;
    const epoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && owner === OfflineCaptureStore.getOwnerId() && epoch === getAuthOperationEpoch();
    setOpening(item.cycleKey);
    setNotice('');
    setError('');
    try {
      await auctioneerService.removeFromIncoming(item.workItemId);
      if (!isCurrent()) return;
      setItems((current) => current.filter((row) => row.workItemId !== item.workItemId));
      setNotice(`Contract ${item.contractNo} was removed from Incoming. Its report is in My Reports.`);
      await load(true, false);
    } catch (cause) {
      if (isCurrent()) setError(auctioneerErrorMessage(cause, 'This lot could not be removed from Incoming. Please try again.'));
    } finally {
      claimLock.current = false;
      if (isCurrent()) setOpening(null);
    }
  }, [load]);

  const confirmRemoveFromIncoming = useCallback((item: AuctioneerIncomingItem) => {
    if (claimLock.current) return;
    Alert.alert('Remove from Incoming?', 'Your report and photos stay in My Reports.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', onPress: () => void removeFromIncoming(item) },
    ]);
  }, [removeFromIncoming]);

  /*
    The Originator merges their own report, if they captured one, with every
    report sent to them. Merging needs their own work item: when they have not
    claimed the Proposal yet it is claimed as an Asset report first, without
    opening the capture form.
  */
  const mergeReceived = useCallback(async (item: AuctioneerIncomingItem) => {
    const shared = item.sharedProposal;
    const owner = OfflineCaptureStore.getOwnerId();
    const claiming = !item.workItemId;
    if (
      claimLock.current || !shared?.originator.isMe || !shared.received?.length ||
      (claiming ? item.status !== 'available' : !isOwnIncomingWork(item, owner))
    ) return;
    claimLock.current = true;
    const epoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && owner === OfflineCaptureStore.getOwnerId() && epoch === getAuthOperationEpoch();
    setOpening(item.cycleKey);
    setNotice('');
    setError('');
    try {
      const workItemId = item.workItemId || (await auctioneerService.claim(item.cycleKey, 'asset')).workItemId;
      if (!isCurrent()) return;
      const result = await auctioneerService.mergeReceivedReports(workItemId);
      if (!isCurrent()) return;
      const at = new Date().toISOString();
      // As the server leaves it: the merged report is this work item's report now.
      setItems((current) => current.map((row): AuctioneerIncomingItem =>
        row.cycleKey === item.cycleKey && row.sharedProposal?.originator.isMe
          ? {
              ...row,
              workItemId,
              status: 'report_created',
              claimedByMe: true,
              selectedReportType: 'asset',
              sharedProposal: {
                ...row.sharedProposal,
                ...(row.sharedProposal.received
                  ? { received: row.sharedProposal.received.map((entry) => ({ ...entry, merged: true })) }
                  : {}),
                merged: { reportId: result.reportId, at },
              },
            }
          : row));
      setNotice(`Contract ${item.contractNo}: merged report is being prepared.`);
      await load(true, false);
    } catch (cause) {
      if (!isCurrent()) return;
      const message = auctioneerErrorMessage(cause, 'The reports could not be merged. Refresh Incoming and try again.');
      // A claim made before the merge failed stands: show it, then say what went wrong.
      if (claiming) await load(true, false);
      if (isCurrent()) setError(message);
    } finally {
      claimLock.current = false;
      if (isCurrent()) setOpening(null);
    }
  }, [load]);

  // Closing a form or Arrival Photos reloads without a fresh Auctioneer 2.0
  // read: the server rebuilds the rows from its own claims and reports.
  const close = useCallback(() => {
    setSetup(null);
    setDraftId(undefined);
    void load(true, false);
  }, [load]);
  const closeSalvage = useCallback(() => {
    setSalvageSetup(null);
    setSalvageDraft(null);
    void load(true, false);
  }, [load]);
  const closeArrival = useCallback(() => {
    setArrivalRequest(null);
    void load(true, false);
  }, [load]);

  const renderArrivalRequest = useCallback(
    ({ item, index, total }: { item: ArrivalPhotoRequest; index: number; total: number }) => {
      const what = item.description || [item.year, item.make, item.model].filter(Boolean).join(' ');
      return (
        <View style={styles.card} testID="arrival-photo-request">
          <View style={styles.row}>
            <ListNumberBadge index={index} total={total} />
            <Text style={styles.lotTag}>Lot {item.lotNumber || '—'}</Text>
          </View>
          {!!what && <Text style={styles.meta}>{what}</Text>}
          {!!item.serialNumber && <Text style={styles.meta}>S/N {item.serialNumber}</Text>}
          {!!item.contractNumber && <Text style={styles.meta}>Contract {item.contractNumber}</Text>}
          {!!item.consignorName && <Text style={styles.meta}>Consignor: {item.consignorName}</Text>}
          {!!item.location && <Text style={styles.meta}>{item.location}</Text>}
          <View style={styles.row}>
            <Feather name="clock" size={13} color={colors.warning} />
            <Text style={styles.waiting}>
              Requested by {item.requestedBy || 'the office'}
              {item.requestedAt ? ` · ${new Date(item.requestedAt).toLocaleString()}` : ''}
            </Text>
          </View>
          {item.officeOnlyPhotoCount > 0 ? (
            <Text style={styles.meta}>{item.officeOnlyPhotoCount} Office Only photos already</Text>
          ) : null}
          <View style={styles.actions}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={`Take arrival photos for lot ${item.lotNumber || ''}`}
              style={styles.button}
              onPress={() => setArrivalRequest(item)}>
              <Text style={styles.buttonText}>Take photos</Text>
            </TouchableOpacity>
          </View>
        </View>
      );
    },
    [colors.warning, styles]
  );
  // A sent request (owner, 2026-11-04): when, and how many photos, in green.
  const renderCompletedArrival = useCallback(
    ({ item, index, total }: { item: CompletedArrivalPhotoRequest; index: number; total: number }) => {
      const what = item.description || [item.year, item.make, item.model].filter(Boolean).join(' ');
      return (
        <View style={styles.card} testID="completed-arrival-photo-request">
          <View style={styles.row}>
            <ListNumberBadge index={index} total={total} />
            <Text style={styles.lotTag}>Lot {item.lotNumber || '—'}</Text>
            <View style={styles.photoPill} accessibilityLabel={`${item.photoCount} photo${item.photoCount === 1 ? '' : 's'}`}>
              <Feather name="camera" size={12} color={colors.success} />
              <Text style={styles.photoPillText}>{item.photoCount}</Text>
            </View>
          </View>
          {!!what && <Text style={styles.meta}>{what}</Text>}
          {!!item.contractNumber && <Text style={styles.meta}>Contract {item.contractNumber}</Text>}
          {!!item.consignorName && <Text style={styles.meta}>Consignor: {item.consignorName}</Text>}
          <Text style={styles.meta}>Requested by {item.requestedBy || 'the office'}</Text>
          <View style={styles.row}>
            <Feather name="check-circle" size={14} color={colors.success} />
            <Text style={styles.sent}>
              Sent {item.receivedAt ? new Date(item.receivedAt).toLocaleString() : ''}
            </Text>
          </View>
        </View>
      );
    },
    [colors.success, styles]
  );
  const nextForm = useCallback(
    (next: AuctioneerWorkItemSetup) => {
      setSetup(next);
      void load(true, false);
    },
    [load]
  );

  /*
    One contract per card, sized to scan (owner, 2026-12-04: "fix the
    Incoming contract cards"; a card had grown to fill the phone screen).
    The card's number and a coloured status chip on top, then the contract
    number; the customer once (the
    consignor line only when it is someone else); event, location and lots as
    short lines with icons; then the actions. Re-Open shows only when it can
    be used (AuctioneerReopenAction).
  */
  const renderItem = useCallback(
    ({ item, index, total }: { item: AuctioneerIncomingItem; index: number; total: number }) => {
      const busy = opening !== null;
      const claimedElsewhere =
        item.status !== 'available' && !isOwnIncomingWork(item, OfflineCaptureStore.getOwnerId());
      const unavailable = claimedElsewhere || item.status === 'abandoned';
      const status = statusChip(item);
      const appraisal = isAppraisal(item);
      const mine = isOwnIncomingWork(item, OfflineCaptureStore.getOwnerId());
      const salvage = appraisal && item.selectedReportType === 'salvage';
      const returnText = appraisal && mine ? appraisalReturnText(item) : null;
      const returnState = item.salvageReturn?.state;
      const others = appraisal ? alsoWithText(item) : null;
      // owner 2026-12-11: a shared Proposal's Originator and what this person may do about it.
      const shared = unavailable || salvage ? undefined : item.sharedProposal;
      const originatorName = shared?.originator.name ?? '';
      const handover =
        shared && !shared.originator.isMe && mine && item.workItemId
          ? shared.sentToOriginator
            ? { sentAt: shortDate(shared.sentToOriginator.at), merged: shared.sentToOriginator.merged === true }
            : shared.canSendToOriginator === true
              ? { sentAt: null, merged: false }
              : null
          : null;
      const received = shared?.originator.isMe ? shared.received ?? [] : [];
      const mergedReport = shared?.originator.isMe ? shared.merged : undefined;
      const toMerge = received.some((entry) => !entry.merged) || !mergedReport;
      // A person's Asset report goes to the Originator, never straight to Auctioneer 2.0.
      const viaOriginator =
        item.sharedProposal?.originator.isMe === false && (item.selectedReportType ?? 'asset') === 'asset';
      const lots =
        appraisal
          ? appraisalScope(item.lotCount)
          : item.kind === 'scheduleA'
            ? plural(item.lotCount, 'imported lot')
            : item.proposalList
              ? // owner 2026-10-28: lotCount is this user's listed items still to capture.
                `Proposal list · ${item.lotCount} listed ${item.lotCount === 1 ? 'item' : 'items'} to capture`
              : 'New lot capture';
      const details: { icon: React.ComponentProps<typeof Feather>['name']; text: string }[] = [
        ...(hasValue(item.eventTitle) ? [{ icon: 'calendar' as const, text: readableCase(item.eventTitle) }] : []),
        ...(hasValue(item.location) ? [{ icon: 'map-pin' as const, text: item.location }] : []),
        { icon: 'layers', text: lots },
        // owner 2026-12-04: an Appraisal pushed to several people, whose reports merge into one.
        ...(others ? [{ icon: 'users' as const, text: others }] : []),
      ];
      return (
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <ListNumberBadge index={index} total={total} />
            <View style={[styles.chip, styles[`${status.tone}Chip`]]}>
              <View style={[styles.chipDot, styles[`${status.tone}Dot`]]} />
              <Text style={[styles.chipText, styles[`${status.tone}ChipText`]]} numberOfLines={1}>
                {status.label}
              </Text>
            </View>
            {opening === item.cycleKey && (
              <ActivityIndicator
                accessibilityLabel="Opening contract"
                color={colors.accent}
                style={styles.headerEnd}
              />
            )}
          </View>
          <Text style={styles.title}>Contract {item.contractNo}</Text>
          {!!item.customerName && (
            <Text style={styles.customer} numberOfLines={2}>{item.customerName}</Text>
          )}
          {!!item.description && (
            <Text style={styles.description} numberOfLines={3}>
              Description: {readableCase(item.description)}
            </Text>
          )}
          {!!item.consignorName && !sameName(item.consignorName, item.customerName) && (
            <Text style={styles.meta} numberOfLines={2}>Consignor: {item.consignorName}</Text>
          )}
          {!!item.salespersonName && (
            <Text style={styles.meta} numberOfLines={1}>Salesperson: {item.salespersonName}</Text>
          )}
          <View style={styles.details}>
            {details.map((detail) => (
              <View key={detail.icon} style={styles.detailRow}>
                <Feather name={detail.icon} size={14} color={colors.textMuted} style={styles.detailIcon} />
                <Text style={styles.detailText} numberOfLines={2}>{detail.text}</Text>
              </View>
            ))}
          </View>
          {item.lotRemoved ? (
            <View style={[styles.lotNotice, styles.warningChip]} testID="lot-removed">
              <Feather name="alert-triangle" size={16} color={colors.warning} style={styles.detailIcon} />
              <Text style={styles.lotNoticeText}>{item.lotRemoved.message}</Text>
            </View>
          ) : item.lotPushedAgain ? (
            <View style={[styles.lotNotice, styles.infoChip]} testID="lot-pushed-again">
              <Feather name="send" size={16} color={colors.info} style={styles.detailIcon} />
              <Text style={styles.lotNoticeText}>
                The office pushed this lot again. Send your report from My Reports.
              </Text>
            </View>
          ) : null}
          {unavailable ? (
            // owner 2026-12-08: say who has it, e.g. a Proposal shared by adding a person.
            <Text style={styles.unavailable}>
              {claimedElsewhere && item.heldBy?.name
                ? `${item.heldBy.name} is working on this contract, so it cannot be opened here.`
                : 'This work is not available to open.'}
            </Text>
          ) : (
            <View style={styles.actions}>
              {item.status === 'available' ? (
                // Equal choices, as on the website's Report type radio: tinted
                // so a page of available contracts is not a wall of red.
                incomingChoices(item).map((type) => (
                  <TouchableOpacity
                    key={type}
                    accessibilityRole="button"
                    accessibilityLabel={`Open contract ${item.contractNo} as ${CHOICE[type].name}`}
                    accessibilityState={{ disabled: busy }}
                    disabled={busy}
                    style={[styles.choiceButton, busy && styles.disabled]}
                    onPress={() => void open(item, type)}>
                    <Feather name={CHOICE[type].icon} size={16} color={colors.accent} />
                    <Text
                      style={styles.choiceButtonText}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.8}>
                      {CHOICE[type].label}
                    </Text>
                  </TouchableOpacity>
                ))
              ) : (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`Open contract ${item.contractNo}`}
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[styles.button, busy && styles.disabled]}
                  onPress={() => void open(item, salvage ? 'salvage' : item.selectedReportType === 'lotListing' ? 'lotListing' : 'asset')}>
                  <Feather
                    name={item.status === 'claimed' ? 'edit-3' : 'file-text'}
                    size={16}
                    color={colors.accentText}
                  />
                  <Text style={styles.buttonText}>
                    {item.status !== 'claimed' ? 'View report' : salvage ? 'Open Salvage form' : 'Continue capture'}
                  </Text>
                </TouchableOpacity>
              )}
              {item.lotRemoved ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`Remove contract ${item.contractNo} from Incoming`}
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[styles.button, styles.removeButton, busy && styles.disabled]}
                  onPress={() => confirmRemoveFromIncoming(item)}>
                  <Feather name="x" size={16} color={colors.text} />
                  <Text style={[styles.buttonText, styles.removeButtonText]}>Remove from Incoming</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          )}
          {/* A person's card on a shared Proposal: Send to the Originator, or Take back. */}
          {handover ? (
            <View style={styles.handover} testID="send-to-originator">
              {handover.sentAt !== null ? (
                <View style={styles.row}>
                  <Feather name="check-circle" size={14} color={colors.success} />
                  <Text style={styles.handoverLine}>
                    {handover.merged
                      ? `Sent to ${originatorName} · merged`
                      : `Sent to ${originatorName} to merge${handover.sentAt ? ` · ${handover.sentAt}` : ''}`}
                  </Text>
                </View>
              ) : (
                <Text style={styles.handoverText}>
                  {`${originatorName} merges everyone's reports into one for Auctioneer 2.0.`}
                </Text>
              )}
              {/* Once the Originator's merged report has it, it can no longer be taken back. */}
              {handover.merged ? null : (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={
                    handover.sentAt !== null
                      ? `Take back the report for contract ${item.contractNo} from ${originatorName}`
                      : `Send the report for contract ${item.contractNo} to ${originatorName}`
                  }
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[handover.sentAt !== null ? styles.choiceButton : styles.button, busy && styles.disabled]}
                  onPress={() =>
                    handover.sentAt !== null ? void handOver(item, 'takeBack') : confirmSendToOriginator(item)
                  }>
                  <Feather
                    name={handover.sentAt !== null ? 'corner-up-left' : 'send'}
                    size={16}
                    color={handover.sentAt !== null ? colors.accent : colors.accentText}
                  />
                  <Text
                    style={handover.sentAt !== null ? styles.choiceButtonText : styles.buttonText}
                    numberOfLines={1}>
                    {handover.sentAt !== null ? 'Take back' : `Send to ${originatorName}`}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          ) : null}
          {/* The Originator's card: the reports sent to them, and Merge. */}
          {received.length ? (
            <View style={styles.handover} testID="originator-received">
              <Text style={styles.handoverHeading}>Sent to you to merge</Text>
              {received.map((entry) => {
                const sentAt = shortDate(entry.at);
                return (
                  <View key={entry.workItemId} style={styles.row}>
                    <Feather
                      name={entry.merged ? 'check-circle' : 'file-text'}
                      size={14}
                      color={entry.merged ? colors.success : colors.textMuted}
                    />
                    <Text style={styles.handoverLine} numberOfLines={1}>
                      {`${entry.fromName}${sentAt ? ` · ${sentAt}` : ''}`}
                    </Text>
                    {entry.merged ? <Text style={styles.mergedTag}>Merged</Text> : null}
                  </View>
                );
              })}
              {toMerge ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`${mergedReport ? 'Merge again' : 'Merge'} the reports sent to you for contract ${item.contractNo} into one report`}
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[styles.button, busy && styles.disabled]}
                  onPress={() => void mergeReceived(item)}>
                  <Feather name="git-merge" size={16} color={colors.accentText} />
                  <Text style={styles.buttonText}>{mergedReport ? 'Merge again' : 'Merge into one report'}</Text>
                </TouchableOpacity>
              ) : mergedReport ? (
                <>
                  <View style={styles.row}>
                    <Feather name="check-circle" size={14} color={colors.success} />
                    <Text style={styles.mergedReady}>Merged report ready</Text>
                  </View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`Open the merged report for contract ${item.contractNo}`}
                    accessibilityState={{ disabled: busy }}
                    disabled={busy}
                    style={[styles.choiceButton, busy && styles.disabled]}
                    onPress={() => onOpenReport(mergedReport.reportId, 'asset')}>
                    <Feather name="file-text" size={16} color={colors.accent} />
                    <Text style={styles.choiceButtonText}>Open</Text>
                  </TouchableOpacity>
                </>
              ) : null}
            </View>
          ) : null}
          {returnText ? (
            <View
              style={[styles.appraisalReturn, returnState === 'failed' && styles.appraisalReturnFailed]}
              accessibilityRole={returnState === 'failed' ? 'alert' : 'text'}
              testID="appraisal-return">
              <Text style={styles.appraisalReturnText}>{returnText}</Text>
              {!viaOriginator && (returnState === 'ready' || returnState === 'failed') ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`${returnState === 'ready' ? 'Send' : 'Retry sending'} the report for contract ${item.contractNo} to Auctioneer 2.0`}
                  accessibilityState={{ disabled: busy }}
                  disabled={busy}
                  style={[returnState === 'ready' ? styles.button : styles.choiceButton, busy && styles.disabled]}
                  onPress={() => void sendAppraisal(item)}>
                  <Feather
                    name={returnState === 'ready' ? 'send' : 'refresh-cw'}
                    size={16}
                    color={returnState === 'ready' ? colors.accentText : colors.accent}
                  />
                  <Text style={returnState === 'ready' ? styles.buttonText : styles.choiceButtonText}>
                    {returnState === 'ready' ? 'Send to Auctioneer 2.0' : 'Retry sending to Auctioneer'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
          {/* Re-Open is for lot capture; an Appraisal has no lots (as on the website). */}
          {appraisal || item.lotRemoved ? null : (
            <AuctioneerReopenAction
              key={`${item.contractId}:${permissionRevision}`}
              contractId={item.contractId}
              contractNo={item.contractNo}
              busy={busy}
              blocked={uncertainReopens.current.has(item.contractId)}
              onlyWhenOffered={item.status !== 'sent'}
              onReopen={(recovery) => void reopen(item, recovery)}
            />
          )}
        </View>
      );
    },
    [
      colors.accent,
      colors.accentText,
      colors.info,
      colors.success,
      colors.text,
      colors.textMuted,
      colors.warning,
      confirmRemoveFromIncoming,
      confirmSendToOriginator,
      handOver,
      mergeReceived,
      onOpenReport,
      open,
      opening,
      permissionRevision,
      reopen,
      sendAppraisal,
      styles,
    ]
  );

  const completedItems = items.filter((item) => item.status === 'sent');
  const outstandingItems = items.filter((item) => item.status !== 'sent');
  const visibleItems = queueTab === 'completed' ? completedItems : outstandingItems;
  const showingArrival = queueTab === 'arrival';
  const showingSent = showingArrival && arrivalView === 'completed';
  const listData: (AuctioneerIncomingItem | ArrivalPhotoRequest | CompletedArrivalPhotoRequest)[] =
    enabled ? (showingSent ? completedArrival : showingArrival ? arrivalRequests : visibleItems) : [];

  return (
    <View style={styles.container}>
      <FlatList<AuctioneerIncomingItem | ArrivalPhotoRequest | CompletedArrivalPhotoRequest>
        data={listData}
        keyExtractor={(item) =>
          'receivedAt' in item
            ? `sent-${item.requestId}`
            : 'requestId' in item
              ? `arrival-${item.requestId}`
              : item.workItemId || item.cycleKey
        }
        renderItem={({ item, index }) =>
          'receivedAt' in item
            ? renderCompletedArrival({ item, index, total: listData.length })
            : 'requestId' in item
              ? renderArrivalRequest({ item, index, total: listData.length })
              : renderItem({ item, index, total: listData.length })
        }
        contentContainerStyle={styles.content}
        initialNumToRender={8}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void load(true)}
            tintColor={colors.accent}
          />
        }
        ListHeaderComponent={
          <View style={styles.intro}>
            <Text style={styles.heading}>Assigned contract queue</Text>
            <Text style={styles.meta}>
              Open an Asset or Lot Listing, or a Salvage report for an Appraisal. Create Lot &
              Continue keeps this contract for your next report.
            </Text>
            <View style={styles.tabs} accessibilityRole="tablist">
              {(['outstanding', 'completed', 'arrival'] as const).map((tab) => {
                const selected = queueTab === tab;
                const count =
                  tab === 'outstanding'
                    ? outstandingItems.length
                    : tab === 'completed'
                      ? completedItems.length
                      : arrivalRequests.length;
                return (
                  <TouchableOpacity
                    key={tab}
                    accessibilityRole="tab"
                    accessibilityLabel={`${
                      tab === 'arrival'
                        ? 'Arrival photo requests'
                        : `${tab === 'outstanding' ? 'Outstanding' : 'Completed'} contracts`
                    }, ${count}`}
                    accessibilityState={{ selected }}
                    onPress={() => setQueueTab(tab)}
                    style={[
                      styles.tab,
                      styles[`${tab}Tab`],
                      { flexGrow: TAB_WEIGHT[tab] },
                      selected && styles.selectedTab,
                      selected && styles[`${tab}TabSelected`],
                    ]}>
                    {/*
                      One segmented row (2026-12-04): the name on one line that
                      shrinks to fit, so it is never split mid-word ("Outsta /
                      nding", owner's screenshot, 2026-11-04), and the count in a
                      pill under it. The three boxes had been nearly 100 high.
                    */}
                    <Text
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.75}
                      style={[styles.tabText, styles[`${tab}TabText`]]}>
                      {tab === 'outstanding' ? 'Outstanding' : tab === 'completed' ? 'Completed' : 'Arrival Photos'}
                    </Text>
                    <Text
                      style={[
                        styles.tabCount,
                        styles[`${tab}TabCount`],
                        selected && styles[`${tab}TabCountSelected`],
                      ]}>
                      {count}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {/*
              Waiting / Completed as one row of two equal halves (owner,
              2026-11-04, phone screenshot: "arrange this"). The camera and the
              words "Arrival photos" before them pushed Completed onto a second
              line on a phone; the selected tab above already names the list,
              so the row holds only the two choices.
            */}
            {showingArrival ? (
              <View style={styles.arrivalBar} accessibilityRole="tablist">
                {(['waiting', 'completed'] as const).map((view) => {
                  const selected = arrivalView === view;
                  const count = view === 'waiting' ? arrivalRequests.length : completedArrival.length;
                  return (
                    <TouchableOpacity
                      key={view}
                      accessibilityRole="tab"
                      accessibilityLabel={`${view === 'waiting' ? 'Waiting' : 'Completed'} arrival photo requests, ${count}`}
                      accessibilityState={{ selected }}
                      onPress={() => setArrivalView(view)}
                      style={[styles.subTab, selected && styles.subTabSelected]}>
                      <Text
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.8}
                        style={[styles.subTabText, selected && styles.subTabTextSelected]}>
                        {view === 'waiting' ? 'Waiting' : 'Completed'}
                      </Text>
                      <Text style={view === 'waiting' ? styles.countWaiting : styles.countDone}>{count}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            ) : null}
            {showingArrival && !!arrivalErrors[arrivalView] && (
              <View accessibilityLiveRegion="polite" style={styles.error}>
                <Text style={styles.errorText}>{arrivalErrors[arrivalView]}</Text>
                {(showingSent ? completedArrival : arrivalRequests).length > 0 && (
                  <Text style={styles.meta}>Showing the last loaded arrival photos. Retry to check for updates.</Text>
                )}
                <TouchableOpacity accessibilityRole="button"
                  accessibilityLabel={`Retry ${arrivalView} arrival photos`} style={styles.retry}
                  disabled={refreshing} onPress={() => void load(true)}>
                  <Text style={styles.buttonText}>Retry</Text>
                </TouchableOpacity>
              </View>
            )}
            {!!notice && <Text accessibilityLiveRegion="polite" style={styles.meta}>{notice}</Text>}
            {!!staleSince && !error && (
              <Text accessibilityLiveRegion="polite" style={styles.meta}>{staleListText(staleSince)}</Text>
            )}
            {!!error && (
              <View accessibilityLiveRegion="polite" style={styles.error}>
                <Text style={styles.errorText}>{error}</Text>
                {items.length > 0 && (
                  <Text style={styles.meta}>
                    Showing the last loaded contracts. Retry to check for updates.
                  </Text>
                )}
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Retry assigned contracts"
                  style={styles.retry}
                  onPress={() => void load(true)}>
                  <Text style={styles.buttonText}>Retry</Text>
                </TouchableOpacity>
              </View>
            )}
            <UploadContinuationPanel
              onOpen={(id, _type, next) => {
                setDraftId(id);
                setSetup(next);
              }}
            />
          </View>
        }
        ListEmptyComponent={
          loading ? (
            <ActivityIndicator
              accessibilityLabel="Loading assigned contracts"
              color={colors.accent}
            />
          ) : !error && !(showingArrival && arrivalErrors[arrivalView]) ? (
            <Text style={styles.meta}>
              {enabled
                ? showingSent
                  ? "No arrival photos sent yet. Once you send a request's photos, it moves here."
                  : showingArrival
                  ? 'No arrival photo requests. When the office asks you to photograph a lot that has arrived, it is listed here.'
                  : queueTab === 'completed'
                  ? 'No reports have been sent to Auctioneer yet. Completed shows sent work, not contract closure.'
                  : 'No outstanding contracts are waiting. Pull down to refresh.'
                : unavailableMessage}
            </Text>
          ) : null
        }
      />
      {setup?.reportType === 'asset' && (
        <AssetFormSheet
          visible
          onClose={close}
          onSuccess={close}
          auctioneer={setup}
          draftIdToLoad={draftId}
          onAuctioneerSetupChange={nextForm}
        />
      )}
      {setup?.reportType === 'lotListing' && (
        <LotListingFormSheet
          visible
          onClose={close}
          onSuccess={close}
          auctioneer={setup}
          draftIdToLoad={draftId}
          onAuctioneerSetupChange={nextForm}
        />
      )}
      {salvageSetup ? (
        <SalvageFormSheet
          visible
          auctioneer={salvageSetup}
          savedDraft={salvageDraft}
          onClose={closeSalvage}
          onSuccess={(reportId) => {
            closeSalvage();
            if (reportId) onOpenReport(reportId, 'salvage');
          }}
        />
      ) : null}
      {arrivalRequest && !setup ? (
        <LotListingFormSheet
          visible
          arrivalRequest={arrivalRequest}
          onClose={closeArrival}
          onSuccess={() => {
            setArrivalView('completed');
            closeArrival();
          }}
        />
      ) : null}
    </View>
  );
}

/*
  Arrival photos' colours (owner, 2026-11-04: "Add a little color to the UI",
  as on the website). Violet marks arrival photos; amber is waiting and green is
  sent, from the theme's warning and success colours. Violet has its own value
  in each theme.
*/
const createStyles = (colors: AppThemeColors, isDark = false) =>
  StyleSheet.create({
    // One row that never wraps: two halves of equal width on the violet track.
    arrivalBar: {
      flexDirection: 'row',
      alignItems: 'stretch',
      gap: 4,
      padding: 4,
      borderRadius: 10,
      backgroundColor: isDark ? 'rgba(139, 92, 246, 0.14)' : '#F5F3FF',
    },
    // The border is always there (clear when not selected), so picking a
    // half does not nudge the row by a pixel.
    subTab: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 6,
      minHeight: 40,
      paddingHorizontal: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    subTabSelected: { backgroundColor: colors.surface, borderColor: colors.border },
    subTabText: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: colors.textSecondary },
    subTabTextSelected: { color: colors.text },
    countWaiting: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.warning,
      backgroundColor: colors.warningSoft,
      borderRadius: 999,
      paddingHorizontal: 7,
      overflow: 'hidden',
    },
    countDone: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.success,
      backgroundColor: colors.successSoft,
      borderRadius: 999,
      paddingHorizontal: 7,
      overflow: 'hidden',
    },
    lotTag: {
      fontSize: 15,
      fontWeight: '800',
      color: isDark ? '#DDD6FE' : '#5B21B6',
      backgroundColor: isDark ? 'rgba(139, 92, 246, 0.18)' : '#EDE9FE',
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 2,
      overflow: 'hidden',
    },
    waiting: { flex: 1, fontSize: 12, fontWeight: '700', color: colors.warning },
    sent: { flex: 1, fontSize: 13, fontWeight: '700', color: colors.success },
    photoPill: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      marginLeft: 'auto',
      paddingHorizontal: 9,
      paddingVertical: 2,
      borderRadius: 999,
      backgroundColor: colors.successSoft,
    },
    photoPillText: { fontSize: 13, fontWeight: '800', color: colors.success },
    container: { flex: 1 },
    content: { padding: 16, paddingBottom: 32, width: '100%', maxWidth: 920, alignSelf: 'center' },
    intro: { gap: 8, marginBottom: 16 },
    heading: { fontSize: 17, fontWeight: '700', color: colors.text },
    /*
      Three tabs, each with its own light colour (owner, 2026-12-04: "add a
      nice light color on the three tabs"): rose for Outstanding, green for
      Completed and violet for Arrival Photos, the colours the cards and the
      arrival list already use. Every tab has a border in its colour so it
      reads sharp on the page (owner, 2026-12-05: "border it so they are
      sharper"); the chosen tab gets a stronger, thicker border, a lift and a
      solid count.
    */
    tabs: { flexDirection: 'row', gap: 6, marginVertical: 6 },
    tab: {
      flexBasis: 0,
      minHeight: 52,
      paddingVertical: 6,
      paddingHorizontal: 4,
      justifyContent: 'center',
      alignItems: 'center',
      gap: 3,
      borderRadius: 10,
      borderWidth: 1.5,
    },
    selectedTab: { borderWidth: 2, boxShadow: '0px 2px 5px rgba(17, 24, 39, 0.16)' },
    tabText: { fontSize: 12.5, fontWeight: '700', textAlign: 'center' },
    tabCount: {
      minWidth: 22,
      paddingHorizontal: 7,
      borderRadius: 999,
      overflow: 'hidden',
      fontSize: 11,
      lineHeight: 16,
      fontWeight: '800',
      textAlign: 'center',
      backgroundColor: isDark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(255, 255, 255, 0.85)',
    },
    outstandingTab: {
      backgroundColor: isDark ? colors.accentSoft : '#FFEDF0',
      borderColor: isDark ? 'rgba(251, 79, 114, 0.5)' : '#F4A3B4',
    },
    outstandingTabSelected: { borderColor: colors.accent },
    outstandingTabText: { color: isDark ? '#FDA4AF' : '#BE123C' },
    outstandingTabCount: { color: isDark ? '#FDA4AF' : '#BE123C' },
    outstandingTabCountSelected: { color: '#FFFFFF', backgroundColor: colors.accent },
    completedTab: {
      backgroundColor: isDark ? colors.successSoft : '#E2F6EC',
      borderColor: isDark ? 'rgba(74, 211, 162, 0.45)' : '#8FD5B3',
    },
    completedTabSelected: { borderColor: colors.success },
    completedTabText: { color: isDark ? '#6EE7B7' : '#047857' },
    completedTabCount: { color: isDark ? '#6EE7B7' : '#047857' },
    completedTabCountSelected: { color: '#FFFFFF', backgroundColor: isDark ? '#059669' : colors.success },
    arrivalTab: {
      backgroundColor: isDark ? 'rgba(139, 92, 246, 0.16)' : '#ECE7FE',
      borderColor: isDark ? 'rgba(167, 139, 250, 0.5)' : '#BFAEF8',
    },
    arrivalTabSelected: { borderColor: isDark ? '#A78BFA' : '#7C3AED' },
    arrivalTabText: { color: isDark ? '#DDD6FE' : '#6D28D9' },
    arrivalTabCount: { color: isDark ? '#DDD6FE' : '#6D28D9' },
    arrivalTabCountSelected: { color: '#FFFFFF', backgroundColor: '#7C3AED' },
    card: {
      padding: 14,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      backgroundColor: colors.surface,
      marginBottom: 12,
      gap: 6,
      boxShadow: isDark ? undefined : '0px 2px 6px rgba(17, 24, 39, 0.06)',
    },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    // The status chip sits above the contract number on every card: beside
    // it, a long chip ("Capture in progress") cut the number short on a
    // phone ("Contract 825…", 2026-12-04).
    cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    headerEnd: { marginLeft: 'auto' },
    title: { fontSize: 17, fontWeight: '800', color: colors.text },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      flexShrink: 1,
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: 999,
    },
    chipDot: { width: 7, height: 7, borderRadius: 4 },
    chipText: { flexShrink: 1, fontSize: 12, fontWeight: '700' },
    infoChip: { backgroundColor: colors.infoSoft },
    infoDot: { backgroundColor: colors.info },
    infoChipText: { color: colors.info },
    warningChip: { backgroundColor: colors.warningSoft },
    warningDot: { backgroundColor: colors.warning },
    warningChipText: { color: colors.warning },
    violetChip: { backgroundColor: isDark ? 'rgba(139, 92, 246, 0.18)' : '#EDE9FE' },
    violetDot: { backgroundColor: isDark ? '#C4B5FD' : '#7C3AED' },
    violetChipText: { color: isDark ? '#DDD6FE' : '#5B21B6' },
    successChip: { backgroundColor: colors.successSoft },
    successDot: { backgroundColor: colors.success },
    successChipText: { color: colors.success },
    neutralChip: { backgroundColor: colors.surfaceMuted },
    neutralDot: { backgroundColor: colors.textMuted },
    neutralChipText: { color: colors.textSecondary },
    customer: { fontSize: 15, lineHeight: 21, fontWeight: '600', color: colors.text },
    description: { fontSize: 13, lineHeight: 19, color: colors.text },
    meta: { fontSize: 13, lineHeight: 20, color: colors.textSecondary },
    details: { gap: 4, marginTop: 2 },
    detailRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    detailIcon: { marginTop: 2 },
    detailText: { flex: 1, fontSize: 13, lineHeight: 18, color: colors.textSecondary },
    unavailable: { fontSize: 13, lineHeight: 19, fontWeight: '600', color: colors.textMuted, marginTop: 4 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
    button: {
      flexGrow: 1,
      minWidth: 116,
      minHeight: 44,
      flexDirection: 'row',
      gap: 8,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 11,
      paddingHorizontal: 14,
      borderRadius: 10,
      backgroundColor: colors.accent,
    },
    buttonText: { fontSize: 14, fontWeight: '700', color: colors.accentText, textAlign: 'center' },
    choiceButton: {
      flexGrow: 1,
      flexBasis: 0,
      minWidth: 116,
      minHeight: 44,
      flexDirection: 'row',
      gap: 6,
      justifyContent: 'center',
      alignItems: 'center',
      paddingVertical: 10,
      paddingHorizontal: 8,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.accent,
      backgroundColor: colors.accentSoft,
    },
    choiceButtonText: { flexShrink: 1, fontSize: 14, fontWeight: '700', color: colors.accent },
    disabled: { opacity: 0.55 },
    // The office deleted the lot, or pushed it again (owner 2026-12-26).
    lotNotice: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, marginTop: 6, padding: 10, borderRadius: 10 },
    lotNoticeText: { flex: 1, fontSize: 14, lineHeight: 20, fontWeight: '600', color: colors.text },
    removeButton: { borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surface },
    removeButtonText: { color: colors.text },
    // An Appraisal's report on its way back to Auctioneer 2.0 (Send / Retry).
    appraisalReturn: { gap: 8, marginTop: 6, padding: 10, borderRadius: 10, backgroundColor: colors.surfaceMuted },
    appraisalReturnFailed: { backgroundColor: colors.dangerSoft },
    appraisalReturnText: { fontSize: 13, lineHeight: 19, color: colors.text },
    // A shared Proposal (owner 2026-12-11): Send to / Take back from the Originator, and what they received.
    handover: { gap: 8, marginTop: 6, padding: 10, borderRadius: 10, backgroundColor: colors.surfaceMuted },
    handoverHeading: { fontSize: 13, fontWeight: '700', color: colors.text },
    handoverText: { fontSize: 13, lineHeight: 19, color: colors.text },
    handoverLine: { flex: 1, fontSize: 13, lineHeight: 19, color: colors.text },
    mergedTag: {
      fontSize: 12,
      fontWeight: '700',
      color: colors.success,
      backgroundColor: colors.successSoft,
      borderRadius: 999,
      paddingHorizontal: 7,
      overflow: 'hidden',
    },
    mergedReady: { flex: 1, fontSize: 13, fontWeight: '700', color: colors.success },
    error: { padding: 12, backgroundColor: colors.dangerSoft, borderRadius: 8, gap: 10 },
    errorText: { color: colors.danger, fontSize: 13, lineHeight: 20 },
    retry: {
      alignSelf: 'flex-start',
      minHeight: 44,
      justifyContent: 'center',
      padding: 12,
      borderRadius: 8,
      backgroundColor: colors.accent,
    },
  });
