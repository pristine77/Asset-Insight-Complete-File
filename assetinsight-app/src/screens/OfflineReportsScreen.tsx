import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';

import AutoSaveService, {
  OfflineDraftType,
  OfflineReportDraft,
} from '../services/autoSaveService';
import OfflineQueueService, { OfflineQueueJob } from '../services/offlineQueueService';
import OfflineCaptureStore from '../services/offlineCaptureStore';
import OfflineCaptureList from '../components/OfflineCaptureList';
import SalvageDraftList from '../components/SalvageDraftList';
import CaptureBackupPanel from '../components/CaptureBackupPanel';
import UploadContinuationPanel from '../components/UploadContinuationPanel';
import ListNumberBadge from '../components/ListNumberBadge';
import { useBackgroundUploads } from '../components/useBackgroundUploads';
import backgroundUploadManager, { describeBackgroundUpload } from '../services/backgroundUploadManager';
import reportDraftService, { isVerifiedCloudBackupOfLocal, ReportDraft } from '../services/reportDraftService';
import DraftSyncService, { withDraftDiscard } from '../services/draftSyncService';
import { assertCloudDraftIdentity, hydrateCloudDraftWithGaps, isVerifiedDraftMedia, type CloudDraftRestore } from '../services/cloudDraftRestore';
import {
  canAttemptDraftCloudSync,
  getDraftCloudSyncMessage,
  isRecoverableDraftCloudError,
} from '../services/draftCloudSyncState';
import api from '../services/api';
import { getAuthOperationEpoch } from '../services/authSessionOperation';
import { getSubmissionError, type ConnectivityStatus } from '../services/connectivityService';
import { isArrivalPhotoDraft } from '../services/arrivalPhotoDraft';
import { videoCountLabel } from '../utils/videoCounts';

type LegacyFormType = 'asset' | 'realEstate';

interface SavedInput {
  _id: string;
  name: string;
  formType: LegacyFormType;
  formData: Record<string, any>;
  isDraft?: boolean;
  createdAt: string;
  updatedAt: string;
}

interface OfflineReportsScreenProps {
  onOpenDrawer: () => void;
  onBack?: () => void;
  onContinueDraft: (draftId: string, type: OfflineDraftType | 'salvage') => void;
  onLoadSavedInput?: (savedInput: SavedInput) => void;
  unreadCount?: number;
  onOpenNotifications?: () => void;
  initialTab?: 'saved' | 'drafts' | 'queue';
}

type UnifiedDraftItem =
  | {
      id: string;
      source: 'local';
      type: OfflineDraftType;
      title: string;
      contractNo: string;
      updatedAt: string;
      status: 'Local' | 'Syncing' | 'Waiting to upload' | 'Cloud saved' | 'Failed';
      counts: { lots: number; images: number; videos: number };
      draft: OfflineReportDraft;
      cloud?: ReportDraft;
    }
  | {
      id: string;
      source: 'cloud';
      type: OfflineDraftType;
      title: string;
      contractNo: string;
      updatedAt: string;
      status: 'Cloud saved' | 'Backup incomplete';
      counts: { lots: number; images: number; videos: number };
      cloud: ReportDraft;
      verifiedMedia: number;
    }
  | {
      id: string;
      source: 'queue';
      type: OfflineDraftType;
      title: string;
      contractNo: string;
      updatedAt: string;
      status: 'Waiting to upload' | 'Uploading' | 'Failed';
      counts: { lots: number; images: number; videos: number };
      job: OfflineQueueJob;
    }
  | {
      id: string;
      source: 'legacySavedInput';
      type: LegacyFormType;
      title: string;
      contractNo: string;
      updatedAt: string;
      status: 'Cloud saved';
      counts: { lots: number; images: number; videos: number };
      savedInput: SavedInput;
    };

const typeConfig = {
  asset: {
    label: 'Asset Report',
    icon: 'package',
    color: '#E11D48',
    soft: '#FFE4E6',
  },
  lotListing: {
    label: 'Lot Listing',
    icon: 'list',
    color: '#7C3AED',
    soft: '#F3E8FF',
  },
  realEstate: {
    label: 'Real Estate',
    icon: 'home',
    color: '#059669',
    soft: '#D1FAE5',
  },
} as const;

const formatDate = (value: string) =>
  new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

const draftKey = (type: string, id?: string | null) => `${type}:${id || ''}`;


const getDraftCounts = (draft: Pick<OfflineReportDraft | ReportDraft, 'lots'> & { media?: any[] }) => {
  let images = 0;
  let videos = 0;
  const lots = Array.isArray(draft.lots) ? draft.lots : [];
  lots.forEach((lot: any) => {
    images += (lot.mainImages?.length || 0) + (lot.extraImages?.length || 0);
    videos += lot.videoFiles?.length || 0;
  });
  if (images === 0 && videos === 0 && Array.isArray(draft.media)) {
    draft.media.forEach((item: any) => {
      const slot = String(item?.slot || '').toLowerCase();
      const mimeType = String(item?.mimeType || item?.type || '').toLowerCase();
      if (slot === 'video' || mimeType.startsWith('video/')) {
        videos += 1;
      } else if (slot === 'main' || slot === 'extra' || mimeType.startsWith('image/')) {
        images += 1;
      }
    });
  }
  return { lots: lots.length, images, videos };
};

const getJobCounts = (job: OfflineQueueJob) => {
  let images = 0;
  let videos = 0;
  const lots = Array.isArray(job.lots) ? job.lots : [];
  lots.forEach((lot) => {
    images += (lot.files?.length || 0) + (lot.extraFiles?.length || 0);
    if (lot.videoFile?.uri) videos += 1;
  });
  return { lots: lots.length, images, videos };
};

const getJobTitle = (job: OfflineQueueJob) => {
  if (job.type === 'asset') {
    return (
      job.details?.client_name ||
      job.details?.contract_no ||
      job.details?.owner_name ||
      'Asset Report'
    );
  }
  return job.details?.contract_no || job.details?.location || 'Lot Listing';
};

const getJobContractNo = (job: OfflineQueueJob) =>
  job.type === 'asset' ? job.details?.contract_no || '-' : job.details?.contract_no || '-';

const isRecoverableQueueError = (job: OfflineQueueJob) =>
  job.lastErrorKind === 'network' ||
  job.lastErrorKind === 'transient_server' ||
  /upload paused|connection was interrupted|network error|network request failed|failed to fetch|timeout/i.test(
    String(job.lastError || '')
  );

const isDraftCloudClean = (draft: OfflineReportDraft, cloud?: ReportDraft) => {
  // Server progress timestamps are not acknowledgements of this local revision.
  if (cloud && !isVerifiedCloudBackupOfLocal(draft, cloud)) return false;
  const syncedAt = draft.cloudSyncedAt;
  if (!syncedAt) return false;
  return new Date(syncedAt).getTime() >= new Date(draft.updatedAt).getTime();
};

// A queued/paused upload retains its exact local snapshot. Cloud backup never
// replaces that snapshot or removes its original media.
const heldByBackgroundUpload = (draftId: string) => Boolean(backgroundUploadManager.statusFor(draftId));

const isEditingBlockedByUpload = (draftId: string) => {
  const transfer = backgroundUploadManager.statusFor(draftId);
  return backgroundUploadManager.isBusy(draftId) &&
    !(transfer?.durable && ['paused', 'attention'].includes(transfer.status));
};

/** Rows per page in the Drafts list. */
export const DRAFTS_PAGE_SIZE = 10;

type DeletePlan = {
  item: UnifiedDraftItem;
  cloudId: string;
  discardRevision?: string;
  localSnapshot?: Pick<OfflineReportDraft, 'ownerId' | 'localRevision' | 'updatedAt'>;
};
/** checkCloudId: a phone draft whose cloud copy is not in the list; ask the server before refusing. */
type DeleteProblem = { title: string; message: string; short: string; checkCloudId?: string } | null;

function draftSelectionRevision(item: UnifiedDraftItem) {
  if (item.source === 'local') {
    return JSON.stringify([item.draft.ownerId, item.draft.localRevision, item.updatedAt,
      item.draft.cloudId, item.cloud?.discardRevision]);
  }
  if (item.source === 'cloud') return item.cloud.discardRevision;
  if (item.source === 'queue') return JSON.stringify([item.updatedAt, item.job.attempts, item.job.nextAttemptAt]);
  return item.updatedAt;
}

/**
 * Checks made before asking to delete. A null problem means the row is not
 * this account's to delete and is skipped without a message.
 */
const planDraftDelete = (
  item: UnifiedDraftItem,
  owner: string | null,
): { plan: DeletePlan } | { problem: DeleteProblem } => {
  if (item.source === 'local' && item.draft.ownerId !== owner) return { problem: null };
  if (item.status === 'Syncing' || item.status === 'Uploading' ||
    (item.source === 'local' && backgroundUploadManager.isBusy(item.draft.id))) {
    return { problem: {
      title: 'Uploading in the background',
      message: 'This draft is uploading in the background. Pause it from the upload bar before deleting it.',
      short: 'uploading in the background',
    } };
  }
  const cloud = item.source === 'cloud' || item.source === 'local' ? item.cloud : undefined;
  const cloudId = item.source === 'cloud' ? item.cloud.id || item.cloud._id || ''
    : item.source === 'local' ? item.draft.cloudId || cloud?.id || cloud?._id || '' : '';
  const cloudOwner = typeof cloud?.user === 'string' ? cloud.user : cloud?.user?._id;
  if (cloudOwner && cloudOwner !== owner) return { problem: null };
  const discardRevision = cloud?.discardRevision;
  if ((item.source === 'cloud' || cloudId) &&
    (!cloudId || !cloud || (cloud.id || cloud._id) !== cloudId ||
      typeof discardRevision !== 'string' || !/^[a-f0-9]{64}$/.test(discardRevision))) {
    return { problem: {
      title: 'Refresh Drafts',
      message: 'Refresh Drafts before deleting this saved draft. Your photos are unchanged.',
      short: 'needs a refresh',
      ...(item.source === 'local' && cloudId && !cloud ? { checkCloudId: cloudId } : {}),
    } };
  }
  const localSnapshot = item.source === 'local' ? {
    ownerId: item.draft.ownerId, localRevision: item.draft.localRevision, updatedAt: item.draft.updatedAt,
  } : undefined;
  return { plan: { item, cloudId, discardRevision, localSnapshot } };
};

/**
 * planDraftDelete, but a phone draft whose cloud copy is missing from the list
 * is checked with the server instead of asking for a refresh that cannot help.
 * Gone (404): only the phone copy is deleted, as for a draft never backed up.
 * Still there: both are deleted against the revision just read.
 * Owner, 2026-12-17 (NB93571): the server removes a draft's cloud copy once its
 * upload makes a report, and the phone copy then asked to Refresh Drafts forever.
 */
const planDraftDeleteChecked = async (
  item: UnifiedDraftItem,
  owner: string | null,
): Promise<{ plan: DeletePlan; cloudCopyGone?: boolean } | { problem: DeleteProblem }> => {
  const planned = planDraftDelete(item, owner);
  const cloudId = 'problem' in planned ? planned.problem?.checkCloudId : undefined;
  if (!cloudId || item.source !== 'local') return planned;
  try {
    const cloud = await reportDraftService.get(cloudId);
    return planDraftDelete({ ...item, cloud }, owner);
  } catch (error: any) {
    if (error?.response?.status === 404) {
      return { cloudCopyGone: true, plan: { item, cloudId: '', localSnapshot: {
        ownerId: item.draft.ownerId, localRevision: item.draft.localRevision, updatedAt: item.draft.updatedAt,
      } } };
    }
    return { problem: {
      title: 'Could not check the cloud copy',
      message: 'Asset Insight could not reach the server to check this draft\'s cloud copy. Check your connection and try again. Your photos are unchanged.',
      short: 'cloud copy could not be checked',
    } };
  }
};

/**
 * Deletes one planned row: the cloud copy first (against the revision shown),
 * then the unchanged local snapshot. Resolves false when it stopped without
 * deleting (account changed, an upload started); throws when deletion failed.
 * The caller reloads the list.
 */
const runDraftDelete = async (
  { item, cloudId, discardRevision, localSnapshot }: DeletePlan,
  isCurrent: () => boolean,
  inFlight: Set<string>,
): Promise<boolean> => {
  if (!isCurrent() || inFlight.has(item.id)) return false;
  inFlight.add(item.id);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('The signed-in account changed. Your local draft is unchanged.');
  };
  try {
    if (item.source === 'local') {
      const owner = localSnapshot?.ownerId;
      if (!owner) return false;
      return await withDraftDiscard(owner, item.draft.id, async () => {
        if (backgroundUploadManager.isBusy(item.draft.id)) return false;
        const current = await AutoSaveService.getDraft(item.draft.id);
        if (!isCurrent() || backgroundUploadManager.isBusy(item.draft.id)) return false;
        if (!current || current.ownerId !== localSnapshot?.ownerId ||
          current.localRevision !== localSnapshot?.localRevision || current.updatedAt !== localSnapshot?.updatedAt ||
          current.cloudId !== item.draft.cloudId) {
          throw new Error('This draft changed. Refresh Drafts and review it before deleting.');
        }
        if (cloudId) {
          await reportDraftService.delete(cloudId, { intent: 'discard', baseRevision: discardRevision! });
          if (!isCurrent() || backgroundUploadManager.isBusy(item.draft.id)) return false;
        }
        await AutoSaveService.deleteDraft(item.draft.id, { snapshot: localSnapshot!, assertCurrent: () => {
          assertCurrent();
          if (backgroundUploadManager.isBusy(item.draft.id)) {
            throw new Error('This draft started uploading. Wait for it to finish before deleting.');
          }
        } });
        if (!isCurrent()) return false;
        // A paused transfer is forgotten only after the exact draft is discarded.
        backgroundUploadManager.forget(item.draft.id);
        return true;
      });
    } else if (cloudId) {
      await reportDraftService.delete(cloudId, { intent: 'discard', baseRevision: discardRevision! });
    } else if (item.source === 'queue') {
      await OfflineQueueService.deleteJob(item.job.id, { snapshot: item.job, assertCurrent });
    } else if (item.source === 'legacySavedInput') {
      await api.delete(`/saved-inputs/${encodeURIComponent(item.savedInput._id)}`, { skipAuthRefreshReplay: true });
    }
    return isCurrent();
  } finally {
    inFlight.delete(item.id);
  }
};

/**
 * Owner 2026-12-10: a backup cut short opens only when the user says so,
 * knowing what is missing and where the rest may still be.
 */
function confirmOpenWithMissing({ missing, total, lots }: CloudDraftRestore): Promise<boolean> {
  const noun = lots.some(lot => lot.videoFiles.length > 0) ? 'media files' : 'photos';
  const kept = total - missing;
  return new Promise((resolve) => Alert.alert(
    `Some ${noun} never reached the cloud`,
    `${missing} of ${total} ${noun} in this draft ${missing === 1 ? 'was' : 'were'} never backed up. If the phone that took them still lists this draft under Drafts, open it there and tap Sync All instead.\n\n` +
      `Or open it here: every lot and the ${kept} backed-up ${kept === 1 ? 'file comes' : 'files come'} back, and each missing one is marked in its lot. Retake it or add it from the gallery, then remove the marker. The report can't be submitted while anything is marked missing.`,
    [
      { text: 'Cancel', style: 'cancel', onPress: () => resolve(false) },
      { text: 'Open anyway', onPress: () => resolve(true) },
    ],
    { cancelable: true, onDismiss: () => resolve(false) },
  ));
}

const OfflineReportsScreen = ({
  onOpenDrawer,
  onContinueDraft,
  onLoadSavedInput,
  unreadCount = 0,
  onOpenNotifications,
}: OfflineReportsScreenProps) => {
  const [savedInputs, setSavedInputs] = useState<SavedInput[]>([]);
  const [drafts, setDrafts] = useState<OfflineReportDraft[]>([]);
  const [cloudDrafts, setCloudDrafts] = useState<ReportDraft[]>([]);
  const [jobs, setJobs] = useState<OfflineQueueJob[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectivityStatus>('unknown');
  const online = connectionStatus === 'online';
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncingDraftIds, setSyncingDraftIds] = useState<Set<string>>(new Set());
  const [sendingIds, setSendingIds] = useState<Set<string>>(new Set());
  const openingDraft = useRef(false);
  const [openingCloudId, setOpeningCloudId] = useState<string | null>(null);
  const mounted = useRef(true);
  const loadRevision = useRef(0);
  const loadsInFlight = useRef(0);
  const localActorEpoch = useRef<number | null>(null);
  const loadedActorEpoch = useRef<number | null>(null);
  const deletingItems = useRef(new Set<string>());
  // Rows whose missing cloud copy is being checked before the delete question.
  const checkingDelete = useRef(new Set<string>());
  const bulkConfirmation = useRef(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Map<string, string | undefined>>(() => new Map());
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [page, setPage] = useState(0);
  const scrollRef = useRef<ScrollView>(null);
  // Salvage forms saved on this phone, listed on their own (2026-12-23).
  const [salvageDrafts, setSalvageDrafts] = useState(0);
  const listTopY = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; loadRevision.current += 1; };
  }, []);
  // Re-renders with every background upload change, so each card shows its
  // live status (services/backgroundUploadManager.ts).
  useBackgroundUploads();
  const [storageSummary, setStorageSummary] = useState<{
    bytes: number;
    formatted: string;
    drafts: number;
    images: number;
    videos: number;
    availableBytes?: number;
    availableFormatted?: string;
    totalBytes?: number;
    totalFormatted?: string;
  } | null>(null);

  const syncOneDraft = useCallback(async (draft: OfflineReportDraft, force = false) => {
    const owner = OfflineCaptureStore.getOwnerId();
    if (!owner || draft.ownerId !== owner) return;
    const actorEpoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && OfflineCaptureStore.getOwnerId() === owner && getAuthOperationEpoch() === actorEpoch;
    if (!canAttemptDraftCloudSync(draft, { force }) || heldByBackgroundUpload(draft.id)) return;
    setSyncingDraftIds((prev) => new Set(prev).add(draft.id));
    try {
      const result = await DraftSyncService.syncDraft(draft, { force });
      if (!isCurrent()) return;
      if (result.status === 'skipped') return;
      if (result.status === 'reassigned') {
        // Its Auctioneer lot went to someone else and this copy is closed
        // (owner, 2026-12-03). It leaves the list now, as it would on the next
        // refresh, and the person is told why it went.
        setDrafts((prev) => prev.filter((item) => item.id !== draft.id));
        setCloudDrafts((prev) => prev.filter((item) => item.type !== draft.type || (
          item.clientDraftId !== draft.id && (!draft.cloudId || (item.id || item._id) !== draft.cloudId)
        )));
        Alert.alert('Lot reassigned', result.message);
        return;
      }
      if (result.status === 'failed') {
        const latest = await AutoSaveService.getDraft(draft.id);
        if (latest && isCurrent()) {
          setDrafts((prev) => prev.map((item) => (item.id === latest.id ? latest : item)));
        }
        return;
      }

      const cloud = result.cloud;
      const current = await AutoSaveService.getDraft(draft.id);
      if (!current || !isCurrent()) return;
      // Sync acknowledgement updates metadata only. Even a complete cloud copy
      // must not replace device originals, current edits or an upload checkpoint.
      setDrafts((prev) => prev.map((item) => (item.id === current.id ? current : item)));
      setCloudDrafts((prev) => {
        const key = draftKey(cloud.type, cloud.clientDraftId || cloud.id || cloud._id);
        const others = prev.filter((item) => draftKey(item.type, item.clientDraftId || item.id || item._id) !== key);
        return [cloud, ...others].sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        );
      });
    } catch {
      // DraftSyncService persists classified failures. This guard protects the
      // screen from a local snapshot/update failure without exposing raw Axios text.
      if (!isCurrent()) return;
      const latest = await AutoSaveService.getDraft(draft.id).catch(() => null);
      if (latest && isCurrent()) {
        setDrafts((prev) => prev.map((item) => (item.id === latest.id ? latest : item)));
      }
    } finally {
      if (!isCurrent()) return;
      setSyncingDraftIds((prev) => {
        const next = new Set(prev);
        next.delete(draft.id);
        return next;
      });
    }
  }, []);

  const loadData = useCallback(async (syncAfterLoad = true) => {
    const owner = OfflineCaptureStore.getOwnerId();
    const actorEpoch = getAuthOperationEpoch();
    const revision = ++loadRevision.current;
    const isCurrent = () => mounted.current && !!owner &&
      OfflineCaptureStore.getOwnerId() === owner && getAuthOperationEpoch() === actorEpoch && revision === loadRevision.current;
    loadsInFlight.current += 1;
    try {
    const [nextDrafts, nextJobs] = await Promise.all([
      OfflineCaptureStore.listSummaries().then(async (summaries) => {
        const online = summaries.filter((draft) => draft.captureMode !== 'offline' && !draft.manualSubmissionRequired);
        const drafts: OfflineReportDraft[] = [];
        for (const summary of online) { const draft = await AutoSaveService.getDraft(summary.id); if (draft) drafts.push(draft); }
        return drafts;
      }),
      OfflineQueueService.getJobs(),
    ]);
    if (!isCurrent()) return;
    if (localActorEpoch.current !== actorEpoch) {
      // A new session has no usable remote list until its own fetch finishes.
      loadedActorEpoch.current = null;
      setCloudDrafts([]);
      setSavedInputs([]);
      setStorageSummary(null);
      setConnectionStatus('unknown');
      setSyncingDraftIds(new Set());
      setSelecting(false);
      setSelected(new Map());
      setPage(0);
    }
    localActorEpoch.current = actorEpoch;
    setDrafts(nextDrafts);
    setJobs(nextJobs);
    const connectivity = await OfflineQueueService.getConnectivityStatus();
    if (!isCurrent()) return;

    let nextSavedInputs: SavedInput[] = [];
    if (connectivity.status === 'online') {
      if (!isCurrent()) return;
      try {
        const { data } = await api.get('/saved-inputs');
        nextSavedInputs = (data.data || []).filter((item: SavedInput) => !item.isDraft);
      } catch {
        nextSavedInputs = [];
      }
    }

    let nextCloudDrafts: ReportDraft[] = [];
    if (connectivity.status === 'online') {
      if (!isCurrent()) return;
      try {
        nextCloudDrafts = await reportDraftService.list();
      } catch {
        nextCloudDrafts = [];
      }
    }

    if (!isCurrent()) return;
    loadedActorEpoch.current = actorEpoch;
    // A local edit or queue notification may have arrived during the network reads.
    // The remote list supplies only cloud rows; it never republishes the older local snapshot.
    setSavedInputs(nextSavedInputs);
    setCloudDrafts(nextCloudDrafts);
    setConnectionStatus(connectivity.status);
    const queueCounts = nextJobs.reduce(
      (sum, job) => {
        const counts = getJobCounts(job);
        return {
          images: sum.images + counts.images,
          videos: sum.videos + counts.videos,
        };
      },
      { images: 0, videos: 0 }
    );

    void AutoSaveService.getLocalStorageSummary(
      nextJobs.flatMap((job) => job.fileUris || []),
      queueCounts
    )
      .then((value) => { if (isCurrent()) setStorageSummary(value); })
      .catch(() => undefined);

    if (connectivity.status === 'online' && syncAfterLoad) {
      // The form can be edited while the remote list loads. Skip superseded
      // snapshots here; the normal sync pass reads the new revision.
      const currentRevisions = new Map((await OfflineCaptureStore.listSummaries()).map(row => [row.id, row.localRevision]));
      const cloudByKey = new Map(
        nextCloudDrafts.map((draft) => [
          draftKey(draft.type, draft.clientDraftId || draft.id || draft._id),
          draft,
        ])
      );
      for (const draft of nextDrafts) {
        if (!isCurrent()) return;
        if (!currentRevisions.has(draft.id) || currentRevisions.get(draft.id) !== draft.localRevision) continue;
        const cloud = cloudByKey.get(draftKey(draft.type, draft.id));
        if (!isDraftCloudClean(draft, cloud)) {
          void syncOneDraft(draft);
        }
      }
    }
    } finally {
      loadsInFlight.current -= 1;
    }
  }, [syncOneDraft]);

  useEffect(() => {
    let mounted = true;
    const start = async () => {
      try {
        await loadData();
      } finally {
        if (mounted) setLoading(false);
      }
    };

    void start();
    const unsubscribe = OfflineQueueService.subscribe((nextJobs) => {
      setJobs(
        [...nextJobs].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
      );
    });
    const timer = setInterval(() => {
      // Do not invalidate a slow full-media restore every fifteen seconds.
      if (loadsInFlight.current === 0) void loadData().catch(() => undefined);
    }, 15000);

    return () => {
      mounted = false;
      unsubscribe();
      clearInterval(timer);
    };
  }, [loadData]);

  // A draft accepted in the background leaves the list at once.
  useEffect(() => backgroundUploadManager.onAccepted(() => { void loadData(false); }), [loadData]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await loadData();
    } finally {
      setRefreshing(false);
    }
  }, [loadData]);

  const cloudByKey = useMemo(() => {
    const map = new Map<string, ReportDraft>();
    for (const draft of cloudDrafts) {
      map.set(draftKey(draft.type, draft.clientDraftId || draft.id || draft._id), draft);
    }
    return map;
  }, [cloudDrafts]);

  const items = useMemo<UnifiedDraftItem[]>(() => {
    const localKeys = new Set<string>();
    const merged: UnifiedDraftItem[] = [];

    for (const draft of drafts) {
      const key = draftKey(draft.type, draft.id);
      localKeys.add(key);
      const cloud = cloudByKey.get(key);
      const status: UnifiedDraftItem['status'] = syncingDraftIds.has(draft.id)
        ? 'Syncing'
        : draft.cloudSyncError
          ? isRecoverableDraftCloudError(draft)
            ? 'Waiting to upload'
            : 'Failed'
          : isDraftCloudClean(draft, cloud)
            ? 'Cloud saved'
            : 'Local';

      merged.push({
        id: `local:${draft.id}`,
        source: 'local',
        type: draft.type,
        title: draft.title,
        contractNo: draft.contractNo || draft.formData.contractNo || '-',
        updatedAt: draft.updatedAt,
        status,
        counts: getDraftCounts(draft),
        draft,
        cloud,
      });
    }

    for (const cloud of cloudDrafts) {
      const key = draftKey(cloud.type, cloud.clientDraftId || cloud.id || cloud._id);
      if (localKeys.has(key)) continue;
      const verifiedMedia = Array.isArray(cloud.media)
        ? cloud.media.reduce((n, item) => n + Number(isVerifiedDraftMedia(item)), 0) : 0;
      merged.push({
        id: `cloud:${cloud.id || cloud._id}`,
        source: 'cloud',
        type: cloud.type,
        title: cloud.title || cloud.contractNo,
        contractNo: cloud.contractNo,
        updatedAt: cloud.updatedAt,
        status: cloud.storageMode !== 'local_media' && Array.isArray(cloud.media) && verifiedMedia === cloud.media.length
          ? 'Cloud saved' : 'Backup incomplete',
        counts: getDraftCounts(cloud),
        cloud,
        verifiedMedia,
      });
    }

    for (const job of jobs) {
      const recoverableQueueError = isRecoverableQueueError(job);
      merged.push({
        id: `queue:${job.id}`,
        source: 'queue',
        type: job.type,
        title: getJobTitle(job),
        contractNo: getJobContractNo(job),
        updatedAt: job.createdAt,
        status: sendingIds.has(job.id)
          ? 'Uploading'
          : job.lastError && !recoverableQueueError
            ? 'Failed'
            : 'Waiting to upload',
        counts: getJobCounts(job),
        job,
      });
    }

    for (const savedInput of savedInputs) {
      merged.push({
        id: `legacy:${savedInput._id}`,
        source: 'legacySavedInput',
        type: savedInput.formType,
        title: savedInput.name,
        contractNo: savedInput.formData?.contractNo || savedInput.formData?.property_details?.address || '-',
        updatedAt: savedInput.updatedAt || savedInput.createdAt,
        status: 'Cloud saved',
        counts: { lots: 0, images: 0, videos: 0 },
        savedInput,
      });
    }

    return merged.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }, [cloudByKey, cloudDrafts, drafts, jobs, savedInputs, sendingIds, syncingDraftIds]);

  const totals = useMemo(() => {
    const media = drafts.reduce(
      (sum, draft) => {
        const counts = getDraftCounts(draft);
        return {
          images: sum.images + counts.images,
          videos: sum.videos + counts.videos,
        };
      },
      { images: 0, videos: 0 }
    );

    return {
      total: items.length,
      local: items.filter(
        (item) => item.status === 'Local' || item.status === 'Waiting to upload'
      ).length,
      queued: jobs.length,
      images: media.images,
      videos: media.videos,
    };
  }, [drafts, items, jobs.length]);

  const unsyncedDrafts = useMemo(
    () => drafts.filter((draft) => !isDraftCloudClean(draft, cloudByKey.get(draftKey(draft.type, draft.id)))),
    [cloudByKey, drafts]
  );

  const syncAll = useCallback(async () => {
    if (!online || syncing || unsyncedDrafts.length === 0) return;
    setSyncing(true);
    try {
      for (const draft of unsyncedDrafts) {
        await syncOneDraft(draft, true);
      }
      await loadData(false);
    } finally {
      setSyncing(false);
    }
  }, [loadData, online, syncOneDraft, syncing, unsyncedDrafts]);

  const sendQueued = useCallback(async (job: OfflineQueueJob) => {
    if (!online) {
      Alert.alert(
        connectionStatus === 'offline' ? 'No Internet Connection' : 'Server Unavailable',
        connectionStatus === 'offline'
          ? 'Upload paused on this device. Connect and tap Resume upload; it will not submit automatically.'
          : 'Internet may be available, but the server cannot be reached right now. The report remains safely queued.'
      );
      return;
    }
    setSendingIds((prev) => new Set(prev).add(job.id));
    try {
      const result = await OfflineQueueService.retryJob(job.id);
      await loadData(false);
      Alert.alert(
        result.status === 'submitted'
          ? 'Upload Sent'
          : result.status === 'waiting'
            ? 'Upload Waiting'
            : 'Upload Needs Attention',
        result.message
      );
    } finally {
      setSendingIds((prev) => {
        const next = new Set(prev);
        next.delete(job.id);
        return next;
      });
    }
  }, [connectionStatus, loadData, online]);

  const sendAll = useCallback(async () => {
    if (!online || jobs.length === 0 || syncing) return;
    setSyncing(true);
    try {
      await OfflineQueueService.retryAll();
      await loadData(false);
    } finally {
      setSyncing(false);
    }
  }, [jobs.length, loadData, online, syncing]);

  const cleanCompletedStorage = useCallback(async () => {
    try {
      const activeUris = jobs.flatMap((job) => job.fileUris || []);
      const deletedBytes = await AutoSaveService.cleanupOrphanedMedia(activeUris);
      const queueCounts = jobs.reduce(
        (sum, job) => {
          const counts = getJobCounts(job);
          return {
            images: sum.images + counts.images,
            videos: sum.videos + counts.videos,
          };
        },
        { images: 0, videos: 0 }
      );
      const nextSummary = await AutoSaveService.getLocalStorageSummary(activeUris, queueCounts);
      setStorageSummary(nextSummary);
      const mb = deletedBytes / (1024 * 1024);
      Alert.alert(
        'Storage cleaned',
        deletedBytes > 0
          ? `Freed about ${mb >= 1 ? mb.toFixed(0) : '<1'} MB of completed or orphaned report media.`
          : 'No completed or orphaned report media was safe to remove.'
      );
    } catch (error: any) {
      Alert.alert('Cleanup failed', error?.message || 'Unable to clean local report media.');
    }
  }, [jobs]);

  const submitLocalDraft = useCallback((draft: OfflineReportDraft) => {
    // Every draft uses the canonical form's complete settings, validation, and
    // same-ID upload flow. Opening this screen never submits or clears a draft.
    if (draft.ownerId !== OfflineCaptureStore.getOwnerId() || localActorEpoch.current !== getAuthOperationEpoch()) return;
    if (isEditingBlockedByUpload(draft.id)) {
      Alert.alert('Uploading in the background', 'This draft is uploading in the background. Pause it from the upload bar to edit it, or continue when the upload finishes.');
      return;
    }
    onContinueDraft(draft.id, draft.type);
  }, [onContinueDraft]);

  const continueCloudDraft = useCallback(async (listed: ReportDraft) => {
    if (openingDraft.current) return;
    const ownerId = OfflineCaptureStore.getOwnerId();
    const actorEpoch = getAuthOperationEpoch();
    const cloudId = listed.id || listed._id || '';
    const listedOwner = typeof listed.user === 'string' ? listed.user : listed.user?._id;
    if (!ownerId || !cloudId || (listedOwner && listedOwner !== ownerId) || loadedActorEpoch.current !== actorEpoch) return;
    const isCurrent = () => mounted.current && OfflineCaptureStore.getOwnerId() === ownerId && getAuthOperationEpoch() === actorEpoch;
    const localId = listed.clientDraftId || `cloud-${cloudId}`;
    const checkCanOpen = (draft: OfflineReportDraft) => {
      if (!isCurrent() || draft.ownerId !== ownerId || draft.type !== listed.type) {
        throw new Error('The signed-in account changed. Reopen drafts from the owner account.');
      }
      if (draft.id !== localId || (draft.cloudId && draft.cloudId !== cloudId)) {
        throw new Error('The phone copy belongs to a different draft. Refresh Drafts and open the matching saved copy.');
      }
      if (['accepted', 'submitted', 'discarded'].includes(draft.submissionState || '')) {
        throw new Error('This draft is no longer editable. Check Reports or Previews; its saved media has not been changed.');
      }
      if (isEditingBlockedByUpload(draft.id)) {
        throw new Error('This draft is uploading in the background. Pause it from the upload bar before opening it.');
      }
    };
    const openLocalIfPresent = async () => {
      if (!isCurrent()) return false;
      const local = await AutoSaveService.getDraft(localId);
      if (!isCurrent() || !local) return false;
      checkCanOpen(local);
      onContinueDraft(local.id, local.type);
      return true;
    };
    openingDraft.current = true;
    setOpeningCloudId(cloudId);
    try {
      // A local draft wins even if the list shows a newer cloud timestamp.
      // Progress timestamps and partially uploaded manifests are not newer edits.
      if (await openLocalIfPresent() || !isCurrent()) return;
      if (heldByBackgroundUpload(localId)) {
        throw new Error('This saved upload is still held on this device. Open it from the upload bar; its original files have not been replaced.');
      }
      const detail = await reportDraftService.get(cloudId).then(
        (cloud) => ({ ok: true as const, cloud }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      if (!isCurrent()) return;
      // A device save during the request wins even if the cloud fetch failed
      // or its backup still has missing receipts.
      if (await openLocalIfPresent() || !isCurrent()) return;
      if (heldByBackgroundUpload(localId)) {
        throw new Error('An upload now holds this draft. Keep its originals and open it from the upload bar.');
      }
      if (!detail.ok) throw detail.error;
      const cloud = detail.cloud;
      const restored = hydrateCloudDraftWithGaps(cloud, {
        cloudId, clientDraftId: listed.clientDraftId, type: listed.type,
        revision: listed.revision, ownerId,
      });
      if (restored.missing) {
        if (!(await confirmOpenWithMissing(restored)) || !isCurrent()) return;
        // A save on this phone while the question was open still wins.
        if (await openLocalIfPresent() || !isCurrent()) return;
        if (heldByBackgroundUpload(localId)) {
          throw new Error('An upload now holds this draft. Keep its originals and open it from the upload bar.');
        }
        // Another device can finish uploading or edit the draft while the
        // confirmation is open. Check the snapshot before creating a local
        // copy, since that copy takes priority over the cloud thereafter.
        const refreshed = await reportDraftService.get(cloudId).then(
          (cloud) => ({ ok: true as const, cloud }),
          (error: unknown) => ({ ok: false as const, error }),
        );
        if (!isCurrent() || await openLocalIfPresent() || !isCurrent()) return;
        if (heldByBackgroundUpload(localId)) {
          throw new Error('An upload now holds this draft. Keep its originals and open it from the upload bar.');
        }
        if (!refreshed.ok) throw refreshed.error;
        const latest = refreshed.cloud;
        assertCloudDraftIdentity(latest, { cloudId, clientDraftId: cloud.clientDraftId, ownerId, type: cloud.type });
        if (latest.revision !== cloud.revision || latest.updatedAt !== cloud.updatedAt ||
            latest.discardRevision !== cloud.discardRevision) {
          throw new Error('The cloud draft changed while you were reviewing it. Refresh Drafts and open the latest copy.');
        }
      }
      const lots = restored.lots;
      let local: OfflineReportDraft;
      try {
        local = await AutoSaveService.saveCloudDraftSnapshot({
          ownerId, id: localId, cloudId, type: cloud.type, title: cloud.title,
          contractNo: cloud.contractNo, normalizedContractNo: cloud.normalizedContractNo,
          formData: cloud.formData, lots, activeLotIdx: cloud.activeLotIdx || 0,
          createdAt: cloud.createdAt, updatedAt: cloud.updatedAt,
        });
      } catch (error) {
        // SQLite's create-only transaction can lose the race to a device save.
        if (await openLocalIfPresent() || !isCurrent()) return;
        throw error;
      }
      if (!isCurrent()) return;
      checkCanOpen(local);
      onContinueDraft(local.id, local.type);
    } catch (error) {
      if (!isCurrent()) return;
      const feedback = getSubmissionError(error, 'Retry opening the draft');
      Alert.alert('Draft could not be opened', feedback.message);
    } finally {
      openingDraft.current = false;
      if (mounted.current) setOpeningCloudId(null);
    }
  }, [onContinueDraft]);

  /** The signed-in account at the moment of asking, and a check that it still is. */
  const captureActor = useCallback(() => {
    const owner = OfflineCaptureStore.getOwnerId();
    const actorEpoch = getAuthOperationEpoch();
    const isCurrent = () => mounted.current && !!owner && OfflineCaptureStore.getOwnerId() === owner &&
      getAuthOperationEpoch() === actorEpoch && loadedActorEpoch.current === actorEpoch;
    return { owner, isCurrent };
  }, []);

  const deleteItem = useCallback(async (item: UnifiedDraftItem) => {
    const { owner, isCurrent } = captureActor();
    if (!isCurrent() || checkingDelete.current.has(item.id)) return;
    checkingDelete.current.add(item.id);
    let planned: Awaited<ReturnType<typeof planDraftDeleteChecked>>;
    try {
      planned = await planDraftDeleteChecked(item, owner);
    } finally {
      checkingDelete.current.delete(item.id);
    }
    if (!isCurrent()) return;
    if ('problem' in planned) {
      if (planned.problem) Alert.alert(planned.problem.title, planned.problem.message);
      return;
    }
    const title = item.title || 'draft';
    const question = planned.cloudCopyGone
      ? `Delete "${title}"? Its cloud copy was already removed, so this deletes the copy on this phone.`
      : `Delete "${title}"?`;
    Alert.alert('Delete Draft', question, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            if (!(await runDraftDelete(planned.plan, isCurrent, deletingItems.current))) return;
            if (isCurrent()) await loadData(false);
          } catch (error: any) {
            if (isCurrent()) Alert.alert('Draft could not be deleted', error?.response?.data?.message || error?.message || 'Refresh Drafts before trying again. Your local photos are unchanged.');
          }
        },
      },
    ]);
  }, [captureActor, loadData]);

  // A draft the background upload line is sending, or a list loaded for a
  // previous sign-in, cannot be deleted, so it cannot be selected either.
  const canSelect = (item: UnifiedDraftItem) => {
    if (item.source === 'legacySavedInput' || loadedActorEpoch.current !== getAuthOperationEpoch()) return false;
    const planned = planDraftDelete(item, OfflineCaptureStore.getOwnerId());
    // A missing cloud copy is checked with the server when the delete runs.
    return 'plan' in planned || Boolean(planned.problem?.checkCloudId);
  };

  // Selection authorizes only the revision the user saw, including off-page rows.
  useEffect(() => {
    setSelected((current) => {
      if (current.size === 0) return current;
      const revisions = new Map(items.map((item) => [item.id, draftSelectionRevision(item)]));
      const next = new Map([...current].filter(([id, revision]) => revisions.has(id) && revisions.get(id) === revision));
      return next.size === current.size ? current : next;
    });
  }, [items]);

  const pageCount = Math.max(1, Math.ceil(items.length / DRAFTS_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageStart = currentPage * DRAFTS_PAGE_SIZE;
  const pageItems = items.slice(pageStart, pageStart + DRAFTS_PAGE_SIZE);
  const selectablePage = pageItems.filter(canSelect);
  const isSelected = (item: UnifiedDraftItem) => selected.has(item.id) && selected.get(item.id) === draftSelectionRevision(item);
  const pageAllSelected = selectablePage.length > 0 && selectablePage.every(isSelected);
  const pageSomeSelected = selectablePage.some(isSelected);

  const goToPage = (next: number) => {
    setPage(Math.max(0, Math.min(next, pageCount - 1)));
    scrollRef.current?.scrollTo({ y: Math.max(0, listTopY.current - 8), animated: true });
  };

  const toggleSelected = (item: UnifiedDraftItem) => {
    setSelected((current) => {
      const next = new Map(current);
      const revision = draftSelectionRevision(item);
      if (next.has(item.id) && next.get(item.id) === revision) next.delete(item.id);
      else next.set(item.id, revision);
      return next;
    });
  };

  // "Select all" acts on the page in view; picks on other pages are kept.
  const togglePage = () => {
    setSelected((current) => {
      const next = new Map(current);
      for (const item of selectablePage) {
        if (pageAllSelected) next.delete(item.id);
        else next.set(item.id, draftSelectionRevision(item));
      }
      return next;
    });
  };

  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Map());
  };

  const deleteSelected = useCallback(() => {
    const { owner, isCurrent } = captureActor();
    if (!isCurrent() || bulkConfirmation.current) return;
    const chosen = items.filter((item) => item.source !== 'legacySavedInput' && selected.has(item.id) &&
      selected.get(item.id) === draftSelectionRevision(item));
    if (chosen.length === 0) return;
    const count = chosen.length;
    bulkConfirmation.current = true;
    let awaitingConfirmation = true;
    const cancel = () => {
      if (!awaitingConfirmation) return;
      awaitingConfirmation = false;
      bulkConfirmation.current = false;
    };
    Alert.alert('Delete Drafts', `Delete ${count} selected ${count === 1 ? 'draft' : 'drafts'}? This cannot be undone.`, [
      { text: 'Cancel', style: 'cancel', onPress: cancel },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          if (!awaitingConfirmation) return;
          if (!isCurrent()) { cancel(); return; }
          awaitingConfirmation = false;
          setBulkDeleting(true);
          let deleted = 0;
          const notDeleted: string[] = [];
          try {
            // One at a time through the same checks as a single Delete; a
            // refused draft stays listed and selected, the rest continue.
            for (const item of chosen) {
              if (!isCurrent()) return;
              const label = item.title || item.contractNo || 'Draft';
              const planned = await planDraftDeleteChecked(item, owner);
              if (!isCurrent()) return;
              if ('problem' in planned) {
                notDeleted.push(`${label}: ${planned.problem?.short || 'belongs to another account'}`);
                continue;
              }
              try {
                if (await runDraftDelete(planned.plan, isCurrent, deletingItems.current)) deleted += 1;
                else if (isCurrent()) notDeleted.push(`${label}: changed or started uploading`);
                else return;
              } catch {
                if (!isCurrent()) return;
                notDeleted.push(`${label}: deletion could not be confirmed`);
              }
            }
          } finally {
            try {
              if (isCurrent()) await loadData(false).catch(() => undefined);
            } finally {
              bulkConfirmation.current = false;
              if (mounted.current) setBulkDeleting(false);
            }
          }
          if (!isCurrent()) return;
          if (notDeleted.length > 0) {
            const shown = notDeleted.slice(0, 5).map((line) => `• ${line}`).join('\n');
            Alert.alert(
              deleted > 0 ? `${deleted} deleted, ${notDeleted.length} need attention` : 'Drafts need attention',
              `${shown}${notDeleted.length > 5 ? `\n• and ${notDeleted.length - 5} more` : ''}\n\nRefresh Drafts and review the remaining items before trying again.`
            );
          } else {
            setSelecting(false);
            setSelected(new Map());
          }
        },
      },
    ]);
  }, [captureActor, items, loadData, selected]);

  const renderMeta = (counts: { lots: number; images: number; videos: number }, showVideos: boolean) => (
    <View style={styles.metaRow}>
      <View style={styles.metaPill}>
        <Feather name="layers" size={13} color="#64748B" />
        <Text style={styles.metaText}>{counts.lots} lots</Text>
      </View>
      <View style={styles.metaPill}>
        <Feather name="image" size={13} color="#64748B" />
        <Text style={styles.metaText}>{counts.images} images</Text>
      </View>
      {showVideos ? (
        <View style={styles.metaPill}>
          <Feather name="video" size={13} color="#64748B" />
          <Text style={styles.metaText}>{videoCountLabel(counts.videos)}</Text>
        </View>
      ) : null}
    </View>
  );

  const statusStyle = (status: UnifiedDraftItem['status']) => {
    if (status === 'Cloud saved') return { bg: '#D1FAE5', color: '#059669' };
    if (status === 'Backup incomplete') return { bg: '#FEF3C7', color: '#92400E' };
    if (status === 'Failed') return { bg: '#FEE2E2', color: '#DC2626' };
    if (status === 'Syncing' || status === 'Uploading') return { bg: '#DBEAFE', color: '#2563EB' };
    if (status === 'Waiting to upload') return { bg: '#FEF3C7', color: '#B45309' };
    return { bg: '#F1F5F9', color: '#475569' };
  };

  // indexOnPage: the item's place on this page; its number counts on from the
  // pages before (page 2 starts at 11), out of every draft listed.
  const renderItem = (item: UnifiedDraftItem, indexOnPage: number) => {
    const cfg = typeConfig[item.type];
    const status = statusStyle(item.status);
    const recoverableQueueError =
      item.source === 'queue' && isRecoverableQueueError(item.job);
    const recoverableDraftError =
      item.source === 'local' && isRecoverableDraftCloudError(item.draft);
    const busy =
      item.status === 'Syncing' ||
      item.status === 'Uploading' ||
      (item.source === 'local' && sendingIds.has(item.draft.id)) ||
      (item.source === 'queue' && sendingIds.has(item.job.id));
    // Live status from the background upload line; a draft it is sending or
    // holding in line cannot be deleted (the bar's Pause comes first).
    const background = item.source === 'local' ? backgroundUploadManager.statusFor(item.draft.id) : undefined;
    const uploadingInBackground = item.source === 'local' && backgroundUploadManager.isBusy(item.draft.id);
    const deleteDisabled = uploadingInBackground || loadedActorEpoch.current !== getAuthOperationEpoch();
    const selectionChecked = isSelected(item);
    const selectable = canSelect(item);
    const draft = item.source === 'local' ? item.draft : item.source === 'cloud' ? item.cloud : undefined;

    const details = (
      <>
        <View style={styles.cardHeader}>
          {selecting ? (
            <View style={styles.checkIcon}>
              <Feather
                name={selectionChecked ? 'check-square' : 'square'}
                size={22}
                color={selectionChecked ? '#E11D48' : '#94A3B8'}
              />
            </View>
          ) : null}
          {/* The draft's number in the list, on the icon's corner (owner, 2026-12-05). */}
          <View>
            <View style={[styles.typeIcon, { backgroundColor: cfg.soft }]}>
              <Feather name={cfg.icon as any} size={18} color={cfg.color} />
            </View>
            <ListNumberBadge index={pageStart + indexOnPage} total={items.length} style={styles.typeIconNumber} />
          </View>
          <View style={styles.cardTitleWrap}>
            <Text style={styles.cardTitle} numberOfLines={1}>
              {item.title}
            </Text>
            <Text style={styles.cardSubtitle}>
              {cfg.label} - {formatDate(item.updatedAt)}
            </Text>
          </View>
          <View style={[styles.statusBadge, { backgroundColor: status.bg }]}>
            <Text style={[styles.statusText, { color: status.color }]}>{item.status}</Text>
          </View>
        </View>

        <Text style={styles.contractText}>Contract: {item.contractNo || '-'}</Text>
        {renderMeta(item.counts, !isArrivalPhotoDraft(draft?.formData))}

        {background ? (
          <View style={[styles.errorBox, background.status === 'attention' ? styles.retryBox : styles.backgroundBox]}>
            <Feather
              name={background.status === 'attention' ? 'alert-triangle' : 'upload-cloud'}
              size={14}
              color={background.status === 'attention' ? '#B45309' : '#2563EB'}
            />
            <Text
              style={[styles.errorText, background.status === 'attention' ? styles.retryText : styles.backgroundText]}
              accessibilityLiveRegion="polite"
            >
              Background upload: {describeBackgroundUpload(background)}
            </Text>
          </View>
        ) : null}

        {item.source === 'cloud' && item.status === 'Backup incomplete' ? (
          <View style={[styles.errorBox, styles.retryBox]}>
            <Text style={[styles.errorText, styles.retryText]}>
              {item.cloud.storageMode === 'local_media' || !Array.isArray(item.cloud.media)
                ? 'Open the saved draft on the original phone to access its photos.'
                : `${item.verifiedMedia} of ${item.cloud.media.length} media files verified in the cloud. If the phone that took them still lists this draft, open it there and tap Sync All to finish the backup. Or tap Continue to open it here with the missing ones marked.`}
            </Text>
          </View>
        ) : null}

        {item.source === 'local' && item.draft.cloudSyncError ? (
          <View style={[styles.errorBox, recoverableDraftError && styles.retryBox]}>
            <Feather
              name={recoverableDraftError ? 'wifi-off' : 'alert-triangle'}
              size={14}
              color={recoverableDraftError ? '#B45309' : '#DC2626'}
            />
            <Text
              style={[styles.errorText, recoverableDraftError && styles.retryText]}
              numberOfLines={3}
            >
              {getDraftCloudSyncMessage(item.draft)}
            </Text>
          </View>
        ) : null}

        {item.source === 'queue' && item.job.lastError ? (
          <View style={[styles.errorBox, recoverableQueueError && styles.retryBox]}>
            <Feather
              name={recoverableQueueError ? "wifi-off" : "alert-triangle"}
              size={14}
              color={recoverableQueueError ? "#B45309" : "#DC2626"}
            />
            <Text
              style={[styles.errorText, recoverableQueueError && styles.retryText]}
              numberOfLines={3}
            >
              {item.job.lastError}
            </Text>
          </View>
        ) : null}

        {item.source === 'queue' && !item.job.lastError && !online ? (
          <View style={[styles.errorBox, styles.retryBox]}>
            <Feather
              name={connectionStatus === 'offline' ? 'wifi-off' : 'alert-circle'}
              size={14}
              color="#B45309"
            />
            <Text style={[styles.errorText, styles.retryText]} numberOfLines={3}>
              {connectionStatus === 'offline'
                ? 'Waiting for internet. This report remains on this device. Connect and tap Resume upload.'
                : 'The server cannot be reached. Your report remains on this device; tap Resume upload when ready.'}
            </Text>
          </View>
        ) : null}
      </>
    );

    if (selecting) {
      const label = item.title || item.contractNo || 'draft';
      return (
        <TouchableOpacity
          key={item.id}
          style={[styles.card, selectionChecked && styles.cardSelected, !selectable && styles.actionDisabled]}
          onPress={() => toggleSelected(item)}
          disabled={!selectable || bulkDeleting}
          activeOpacity={0.85}
          accessibilityRole="checkbox"
          accessibilityLabel={`Select ${label}`}
          accessibilityState={{ checked: selectionChecked, disabled: !selectable || bulkDeleting }}
        >
          {details}
          {!selectable ? (
            <Text style={styles.cannotSelectText}>
              {uploadingInBackground
                ? 'Uploading in the background; pause it from the upload bar to delete.'
                : item.source === 'legacySavedInput'
                  ? 'Delete this saved input individually.'
                  : item.status === 'Syncing' || item.status === 'Uploading'
                    ? 'Wait for this draft to finish syncing or uploading.'
                    : 'Refresh Drafts to select this draft.'}
            </Text>
          ) : null}
        </TouchableOpacity>
      );
    }

    return (
      <View key={item.id} style={styles.card}>
        {details}
        <View style={styles.actions}>
          {item.source === 'local' ? (
            <>
              <TouchableOpacity
                style={[styles.primaryAction, { backgroundColor: cfg.color }]}
                onPress={() => submitLocalDraft(item.draft)}
                activeOpacity={0.88}
              >
                <Feather name="edit-3" size={15} color="#FFFFFF" />
                <Text style={styles.primaryActionText}>Continue</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.secondaryAction, busy && styles.actionDisabled]}
                onPress={() => submitLocalDraft(item.draft)}
                disabled={busy}
              >
                {busy ? (
                  <ActivityIndicator size="small" color="#2563EB" />
                ) : (
                  <Feather name="send" size={15} color="#2563EB" />
                )}
                <Text style={styles.sendText}>Submit</Text>
              </TouchableOpacity>
            </>
          ) : item.source === 'cloud' ? (
            <TouchableOpacity
              style={[styles.primaryAction, { backgroundColor: cfg.color }]}
              onPress={() => { void continueCloudDraft(item.cloud); }}
              disabled={openingCloudId !== null}
              accessibilityRole="button"
              accessibilityLabel={openingCloudId === (item.cloud.id || item.cloud._id) ? 'Opening draft' : 'Continue'}
              accessibilityState={{ disabled: openingCloudId !== null, busy: openingCloudId === (item.cloud.id || item.cloud._id) }}
              activeOpacity={0.88}
            >
              {openingCloudId === (item.cloud.id || item.cloud._id)
                ? <ActivityIndicator size="small" color="#FFFFFF" />
                : <Feather name="download-cloud" size={15} color="#FFFFFF" />}
              <Text style={styles.primaryActionText}>{openingCloudId === (item.cloud.id || item.cloud._id) ? 'Opening…' : 'Continue'}</Text>
            </TouchableOpacity>
          ) : item.source === 'queue' ? (
            <TouchableOpacity
              style={[styles.primaryAction, { backgroundColor: online ? cfg.color : '#94A3B8' }]}
              onPress={() => sendQueued(item.job)}
              activeOpacity={0.88}
              disabled={!online || busy}
            >
              {busy ? (
                <ActivityIndicator size="small" color="#FFFFFF" />
              ) : (
                <Feather name="upload-cloud" size={15} color="#FFFFFF" />
              )}
              <Text style={styles.primaryActionText}>Send</Text>
            </TouchableOpacity>
          ) : (
            <TouchableOpacity
              style={[styles.primaryAction, { backgroundColor: cfg.color }]}
              onPress={() => onLoadSavedInput?.(item.savedInput)}
              activeOpacity={0.88}
            >
              <Feather name="file-text" size={15} color="#FFFFFF" />
              <Text style={styles.primaryActionText}>Load</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.secondaryAction, deleteDisabled && styles.actionDisabled]}
            onPress={() => deleteItem(item)}
            disabled={deleteDisabled}
            accessibilityRole="button"
            accessibilityState={{ disabled: deleteDisabled }}
          >
            <Feather name="trash-2" size={15} color="#DC2626" />
            <Text style={styles.deleteText}>Delete</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const showSyncAll = online && !selecting && unsyncedDrafts.length > 0;
  const showSendReady = online && !selecting && jobs.length > 0;
  const connectionLabel = connectionStatus === 'online'
    ? 'Online'
    : connectionStatus === 'offline'
      ? 'Offline'
      : connectionStatus === 'server_unreachable'
        ? 'Server unavailable'
        : 'Checking connection';
  const connectionWarning = connectionStatus === 'server_unreachable' || connectionStatus === 'unknown';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* A slim top bar replaced the tall red header (2026-10-26), so saved
          captures show on the first screen. */}
      <View style={styles.topBar}>
        <TouchableOpacity onPress={onOpenDrawer} style={styles.iconBtn} accessibilityRole="button" accessibilityLabel="Open menu">
          <Feather name="menu" size={22} color="#111827" />
        </TouchableOpacity>
        <Text style={styles.topBarTitle}>Drafts</Text>
        <View
          style={[
            styles.onlineBadge,
            online
              ? styles.onlineBadgeOk
              : connectionWarning
                ? styles.onlineBadgeWarn
                : styles.onlineBadgeOff,
          ]}
        >
          <Feather
            name={(online ? 'wifi' : connectionWarning ? 'alert-circle' : 'wifi-off') as any}
            size={12}
            color={online ? '#07875F' : connectionWarning ? '#B76408' : '#D62F3F'}
          />
          <Text
            style={[
              styles.onlineText,
              !online && (connectionWarning ? styles.onlineTextWarn : styles.onlineTextOff),
            ]}
          >
            {connectionLabel}
          </Text>
        </View>
        {onOpenNotifications ? (
          <TouchableOpacity onPress={onOpenNotifications} style={styles.iconBtn} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="Notifications">
            <Feather name="bell" size={20} color="#111827" />
            {unreadCount > 0 ? (
              <View style={styles.notifBadge}>
                <Text style={styles.notifBadgeText}>{unreadCount > 99 ? '99+' : unreadCount}</Text>
              </View>
            ) : null}
          </TouchableOpacity>
        ) : null}
      </View>
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#E11D48" />
        }
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.pageCaption}>
          Offline captures stay on this device until you submit. Only counts and status sync automatically.
        </Text>

        <View style={styles.summaryCard}>
          <View style={styles.summaryRow}>
            <View style={styles.summaryStats}>
              {([[totals.total + salvageDrafts, 'Drafts'], [totals.local + salvageDrafts, 'Local'], [totals.queued, 'Queued']] as const).map(([value, label]) => (
                <Text key={label} style={styles.summaryValue}>
                  {value}{'\n'}<Text style={styles.summaryLabel}>{label}</Text>
                </Text>
              ))}
            </View>
            {showSyncAll ? (
              <TouchableOpacity
                style={[styles.summaryAction, syncing && styles.actionDisabled]}
                onPress={syncAll}
                disabled={syncing}
              >
                {syncing ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Feather name="cloud" size={15} color="#FFFFFF" />}
                <Text style={styles.summaryActionText}>Sync All</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {showSendReady ? (
            <TouchableOpacity
              style={[styles.summaryAction, styles.summaryActionGreen, syncing && styles.actionDisabled]}
              onPress={sendAll}
              disabled={syncing}
            >
              {syncing ? <ActivityIndicator size="small" color="#FFFFFF" /> : <Feather name="upload-cloud" size={15} color="#FFFFFF" />}
              <Text style={styles.summaryActionText}>Send Ready</Text>
            </TouchableOpacity>
          ) : null}
          {storageSummary ? (
            <View style={styles.storageRow}>
              <Feather name="hard-drive" size={14} color="#7C8798" />
              <Text style={styles.storageValue}>
                {storageSummary.formatted} used - {storageSummary.images} images
                {storageSummary.videos ? `, ${storageSummary.videos} videos` : ''}
                {storageSummary.availableFormatted ? ` · ${storageSummary.availableFormatted} free` : ''}
              </Text>
              <TouchableOpacity
                style={styles.cleanBtn}
                onPress={cleanCompletedStorage}
                activeOpacity={0.85}
              >
                <Text style={styles.cleanBtnText}>Free up</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>

        <CaptureBackupPanel />
        <UploadContinuationPanel onOpen={onContinueDraft} />
        <OfflineCaptureList onOpen={onContinueDraft} />
        <SalvageDraftList refreshing={refreshing} onCount={setSalvageDrafts} onOpen={(id) => onContinueDraft(id, 'salvage')} />
        {loading && items.length === 0 ? (
          <View style={styles.loadingState}>
            <ActivityIndicator size="large" color="#E11D48" />
          </View>
        ) : items.length === 0 ? salvageDrafts > 0 ? null : (
          <View style={styles.emptyState}>
            <View style={styles.emptyIcon}>
              <Feather name="file-plus" size={30} color="#E11D48" />
            </View>
            <Text style={styles.emptyTitle}>No drafts yet</Text>
            <Text style={styles.emptyText}>
              Start a report while online or offline. Saved work will appear here in one list.
            </Text>
          </View>
        ) : (
          <>
            <View
              style={styles.listHeader}
              onLayout={(event) => { listTopY.current = event.nativeEvent.layout.y; }}
            >
              {selecting ? (
                <>
                  <TouchableOpacity
                    style={styles.selectAllBtn}
                    onPress={togglePage}
                    disabled={bulkDeleting || selectablePage.length === 0}
                    accessibilityRole="checkbox"
                    accessibilityLabel={pageCount > 1 ? 'Select page' : 'Select all'}
                    // Yes/no only: on Android a 'mixed' state's spoken "mixed"
                    // outlived the change to checked (seen on the S24, 2026-11-26).
                    // The live "N selected" count reports partial selections.
                    accessibilityState={{
                      checked: pageAllSelected,
                      disabled: bulkDeleting || selectablePage.length === 0,
                    }}
                  >
                    <Feather
                      name={pageAllSelected ? 'check-square' : pageSomeSelected ? 'minus-square' : 'square'}
                      size={20}
                      color={pageSomeSelected ? '#E11D48' : '#64748B'}
                    />
                    <Text style={styles.selectAllText}>{pageCount > 1 ? 'Select page' : 'Select all'}</Text>
                  </TouchableOpacity>
                  <Text style={styles.selectedCount} accessibilityLiveRegion="polite">
                    {selected.size} selected
                  </Text>
                  <View style={styles.listHeaderActions}>
                    <TouchableOpacity
                      style={[styles.headerBtn, bulkDeleting && styles.actionDisabled]}
                      onPress={stopSelecting}
                      disabled={bulkDeleting}
                      accessibilityRole="button"
                    >
                      <Text style={styles.headerBtnText}>Cancel</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.headerBtn, styles.bulkDeleteBtn, (bulkDeleting || selected.size === 0) && styles.actionDisabled]}
                      onPress={deleteSelected}
                      disabled={bulkDeleting || selected.size === 0}
                      accessibilityRole="button"
                      accessibilityLabel={selected.size > 0 ? `Delete ${selected.size} selected` : 'Delete selected'}
                      accessibilityState={{ disabled: bulkDeleting || selected.size === 0, busy: bulkDeleting }}
                    >
                      {bulkDeleting
                        ? <ActivityIndicator size="small" color="#FFFFFF" />
                        : <Feather name="trash-2" size={15} color="#FFFFFF" />}
                      <Text style={styles.bulkDeleteText}>
                        {bulkDeleting ? 'Deleting…' : `Delete${selected.size > 0 ? ` (${selected.size})` : ''}`}
                      </Text>
                    </TouchableOpacity>
                  </View>
                </>
              ) : (
                <>
                  <Text style={styles.listHeaderTitle}>
                    {items.length} {items.length === 1 ? 'draft' : 'drafts'}
                  </Text>
                  <TouchableOpacity
                    style={styles.headerBtn}
                    onPress={() => setSelecting(true)}
                    accessibilityRole="button"
                    accessibilityLabel="Select drafts"
                  >
                    <Feather name="check-square" size={15} color="#334155" />
                    <Text style={styles.headerBtnText}>Select</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
            <View style={styles.list}>{pageItems.map(renderItem)}</View>
            {pageCount > 1 ? (
              <View style={styles.pager}>
                <TouchableOpacity
                  style={[styles.pagerBtn, currentPage === 0 && styles.pagerBtnDisabled]}
                  onPress={() => goToPage(currentPage - 1)}
                  disabled={currentPage === 0}
                  accessibilityRole="button"
                  accessibilityLabel="Previous page"
                  accessibilityState={{ disabled: currentPage === 0 }}
                >
                  <Feather name="chevron-left" size={18} color="#334155" />
                  <Text style={styles.pagerBtnText}>Prev</Text>
                </TouchableOpacity>
                <View style={styles.pagerStatus} accessibilityLiveRegion="polite">
                  <Text style={styles.pagerStatusText}>Page {currentPage + 1} of {pageCount}</Text>
                  <Text style={styles.pagerRangeText}>
                    {pageStart + 1}-{Math.min(pageStart + DRAFTS_PAGE_SIZE, items.length)} of {items.length}
                  </Text>
                </View>
                <TouchableOpacity
                  style={[styles.pagerBtn, currentPage >= pageCount - 1 && styles.pagerBtnDisabled]}
                  onPress={() => goToPage(currentPage + 1)}
                  disabled={currentPage >= pageCount - 1}
                  accessibilityRole="button"
                  accessibilityLabel="Next page"
                  accessibilityState={{ disabled: currentPage >= pageCount - 1 }}
                >
                  <Text style={styles.pagerBtnText}>Next</Text>
                  <Feather name="chevron-right" size={18} color="#334155" />
                </TouchableOpacity>
              </View>
            ) : null}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F8FAFC',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 12,
    paddingBottom: 36,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: '#FFFFFF',
    borderBottomWidth: 1,
    borderBottomColor: '#E0E5EC',
  },
  iconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  topBarTitle: {
    flex: 1,
    color: '#111827',
    fontSize: 19,
    fontWeight: '700',
  },
  notifBadge: {
    position: 'absolute',
    top: 4,
    right: 2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: '#E11D48',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 4,
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  notifBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
    textAlign: 'center',
  },
  onlineBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 999,
    paddingHorizontal: 9,
    minHeight: 26,
    gap: 4,
  },
  onlineBadgeOk: {
    backgroundColor: '#E6F7F0',
  },
  onlineBadgeOff: {
    backgroundColor: '#FFF0F1',
  },
  onlineBadgeWarn: {
    backgroundColor: '#FFF4DB',
  },
  onlineText: {
    color: '#07875F',
    fontSize: 12,
    fontWeight: '700',
  },
  onlineTextOff: {
    color: '#D62F3F',
  },
  onlineTextWarn: {
    color: '#B76408',
  },
  pageCaption: {
    color: '#475569',
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 8,
    marginHorizontal: 2,
  },
  summaryCard: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E0E5EC',
    padding: 12,
    gap: 10,
    marginBottom: 4,
  },
  summaryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  summaryStats: {
    flex: 1,
    flexDirection: 'row',
    columnGap: 18,
  },
  summaryValue: {
    color: '#111827',
    fontSize: 18,
    lineHeight: 22,
    fontWeight: '700',
  },
  summaryLabel: {
    color: '#475569',
    fontSize: 12,
    fontWeight: '500',
  },
  summaryAction: {
    minHeight: 38,
    borderRadius: 10,
    paddingHorizontal: 12,
    backgroundColor: '#2563EB',
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 6,
  },
  summaryActionGreen: {
    backgroundColor: '#0F766E',
  },
  summaryActionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '700',
  },
  storageRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#E0E5EC',
    paddingTop: 8,
  },
  storageValue: {
    flex: 1,
    color: '#475569',
    fontSize: 12,
  },
  cleanBtn: {
    minHeight: 32,
    paddingHorizontal: 6,
    justifyContent: 'center',
  },
  cleanBtnText: {
    color: '#E11D48',
    fontSize: 12,
    fontWeight: '700',
  },
  loadingState: {
    paddingVertical: 60,
  },
  emptyState: {
    marginTop: 24,
    alignItems: 'center',
    borderRadius: 24,
    backgroundColor: '#FFFFFF',
    padding: 28,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 22,
    backgroundColor: '#FFE4E6',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    color: '#0F172A',
    fontSize: 18,
    fontWeight: '900',
  },
  emptyText: {
    marginTop: 8,
    color: '#64748B',
    textAlign: 'center',
    lineHeight: 21,
  },
  list: {
    marginTop: 4,
    gap: 14,
  },
  card: {
    borderRadius: 22,
    backgroundColor: '#FFFFFF',
    padding: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOpacity: 0.06,
    shadowOffset: { width: 0, height: 8 },
    shadowRadius: 16,
    elevation: 3,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  typeIcon: {
    width: 42,
    height: 42,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  typeIconNumber: { position: 'absolute', top: -9, left: -9, borderWidth: 2, borderColor: '#FFFFFF' },
  cardTitleWrap: {
    flex: 1,
    minWidth: 0,
  },
  cardTitle: {
    color: '#0F172A',
    fontSize: 16,
    fontWeight: '900',
  },
  cardSubtitle: {
    marginTop: 3,
    color: '#64748B',
    fontSize: 12,
    fontWeight: '600',
  },
  statusBadge: {
    maxWidth: 112,
    borderRadius: 999,
    paddingHorizontal: 9,
    paddingVertical: 5,
  },
  statusText: {
    fontSize: 11,
    fontWeight: '900',
  },
  contractText: {
    marginTop: 12,
    color: '#334155',
    fontSize: 13,
    fontWeight: '800',
  },
  metaRow: {
    marginTop: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  metaPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 999,
    backgroundColor: '#F1F5F9',
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  metaText: {
    color: '#64748B',
    fontSize: 12,
    fontWeight: '800',
  },
  errorBox: {
    marginTop: 12,
    borderRadius: 14,
    backgroundColor: '#FEF2F2',
    padding: 10,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  errorText: {
    flex: 1,
    color: '#B91C1C',
    fontSize: 12,
    lineHeight: 17,
  },
  retryBox: {
    backgroundColor: '#FFFBEB',
  },
  retryText: {
    color: '#92400E',
  },
  backgroundBox: {
    backgroundColor: '#EFF6FF',
  },
  backgroundText: {
    color: '#1D4ED8',
  },
  actions: {
    marginTop: 14,
    flexDirection: 'row',
    gap: 10,
  },
  primaryAction: {
    flex: 1,
    minHeight: 44,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 7,
  },
  primaryActionText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
  },
  secondaryAction: {
    minHeight: 44,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 7,
    backgroundColor: '#FFFFFF',
  },
  sendText: {
    color: '#2563EB',
    fontSize: 13,
    fontWeight: '900',
  },
  deleteText: {
    color: '#DC2626',
    fontSize: 13,
    fontWeight: '900',
  },
  actionDisabled: {
    opacity: 0.65,
  },
  listHeader: {
    marginTop: 10,
    marginBottom: 4,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    rowGap: 8,
    columnGap: 10,
  },
  listHeaderTitle: {
    flex: 1,
    color: '#334155',
    fontSize: 13,
    fontWeight: '800',
  },
  listHeaderActions: {
    marginLeft: 'auto',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  headerBtn: {
    minHeight: 40,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  headerBtnText: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '800',
  },
  selectAllBtn: {
    minHeight: 40,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  selectAllText: {
    color: '#0F172A',
    fontSize: 13,
    fontWeight: '800',
  },
  selectedCount: {
    color: '#64748B',
    fontSize: 13,
    fontWeight: '700',
  },
  bulkDeleteBtn: {
    borderColor: '#DC2626',
    backgroundColor: '#DC2626',
  },
  bulkDeleteText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '900',
  },
  checkIcon: {
    marginRight: 10,
  },
  cardSelected: {
    borderColor: '#E11D48',
    backgroundColor: '#FFF1F3',
  },
  cannotSelectText: {
    marginTop: 10,
    color: '#92400E',
    fontSize: 12,
    fontWeight: '700',
  },
  pager: {
    marginTop: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  pagerBtn: {
    minHeight: 44,
    minWidth: 88,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#CBD5E1',
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  pagerBtnDisabled: {
    opacity: 0.4,
  },
  pagerBtnText: {
    color: '#334155',
    fontSize: 13,
    fontWeight: '800',
  },
  pagerStatus: {
    flexShrink: 1,
    alignItems: 'center',
  },
  pagerStatusText: {
    color: '#0F172A',
    fontSize: 13,
    fontWeight: '800',
    textAlign: 'center',
  },
  pagerRangeText: {
    marginTop: 2,
    color: '#64748B',
    fontSize: 11,
    fontWeight: '600',
    textAlign: 'center',
  },
});

export default OfflineReportsScreen;
