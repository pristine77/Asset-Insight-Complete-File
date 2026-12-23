import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Image,
  Alert,
  Modal,
  ActivityIndicator,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { ImageAdjustments, MixedLot, CaptureMode, PhotoFile } from './CameraCapture';
import LotImageEditor from './LotImageEditor';
import { ImageEditService } from '../../services/imageEditService';
import { getAuthOperationEpoch } from '../../services/authSessionOperation';
import {
  getPhotoDisplayUri,
  normalizePhotoFile,
  withSavedPhotoEdits,
  withoutPhotoEdits,
} from '../../utils/photoFileUtils';
import { alertStartedUploadMedia } from './startedUploadMedia';
import { countFormLotVideos } from '../../utils/videoCounts';

interface ImageInfo {
  uri: string;
  width: number;
  height: number;
  size: number;
}

export type LotMode = CaptureMode;

interface LotManagerProps {
  lots: MixedLot[];
  setLots: React.Dispatch<React.SetStateAction<MixedLot[]>>;
  activeLotIdx: number;
  setActiveLotIdx: React.Dispatch<React.SetStateAction<number>>;
  onOpenCamera: (lotIdx: number) => void;
  onCreateLot: () => number;
  hideSummary?: boolean; // Hide the internal summary bar (when parent has its own)
  embedded?: boolean; // The listing form already owns the vertical scroll/keyboard viewport.
  lockedStructure?: boolean; // Schedule A preserves its upstream lot order and grouping.
  /**
   * An assigned lot on a contract with an "Unknown Number of Lots" (owner
   * 2026-12-23): Add Lot stays although the assigned lot is locked, and only
   * the added lots can be deleted. Every lot is still one Bundle lot.
   */
  canAddToLocked?: boolean;
  addedLots?: boolean[];
  sourceLabels?: string[];
  // A short tag beside each source lot's label, e.g. "Several lots" for a
  // Schedule A item that may get more lots (owner 2026-10-28).
  sourceTags?: (string | undefined)[];
  // A second line under each lot's label, e.g. a listed item's serial number.
  sourceDetails?: (string | undefined)[];
  // owner 2026-10-28: lots that capture a listed Proposal item. Each stays one
  // Bundle lot (the mode is locked), and removing one from the form leaves the
  // item to capture in Auctioneer.
  listedItemLots?: boolean[];
  /**
   * Arrival Photos (owner, 2026-11-04, as on the website: "no need to create
   * more lot. Just A camera option needed", then "Show the three options").
   * The form holds one lot of its own; this shows its three mode options, the
   * Camera and Upload photos buttons and the photos taken. No Add Lot or cover.
   */
  photosOnly?: boolean;
  /** Invalidates an open picker when the form or Arrival request changes. */
  photoPickerContextKey?: string;
  photoPickerDisabled?: boolean;
  startedUploadMediaLocked?: boolean;
}

const MAX_ASSET_LOT_PHOTOS = 200;
const MAX_ARRIVAL_PHOTOS = 60;
const MAX_ARRIVAL_PHOTO_BYTES = 20 * 1024 * 1024;
const MAX_ARRIVAL_TOTAL_BYTES = 100 * 1024 * 1024;
const knownPhotoSize = (size?: number | null) =>
  typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 0;

const photoCapacity = (lots: MixedLot[], lot: MixedLot, photosOnly: boolean) => Math.max(0,
  photosOnly
    ? MAX_ARRIVAL_PHOTOS - lots.reduce((total, item) => total + item.files.length + item.extraFiles.length, 0)
    : MAX_ASSET_LOT_PHOTOS - lot.files.length - lot.extraFiles.length
);

const allowedPickerPhotos = (lots: MixedLot[], lot: MixedLot, files: PhotoFile[], photosOnly: boolean) => {
  const remaining = photoCapacity(lots, lot, photosOnly);
  if (!photosOnly) return files.slice(0, remaining);
  let bytes = lots.reduce((total, item) => total + [...item.files, ...item.extraFiles]
    .reduce((sum, file) => sum + knownPhotoSize(file.size), 0), 0);
  const accepted: PhotoFile[] = [];
  for (const file of files) {
    const size = knownPhotoSize(file.size);
    if (accepted.length >= remaining || size > MAX_ARRIVAL_PHOTO_BYTES ||
      (size > 0 && bytes + size > MAX_ARRIVAL_TOTAL_BYTES)) continue;
    // Unknown picker metadata is not evidence of an oversized file. Keep it
    // locally; the existing multipart send still validates the actual bytes.
    accepted.push(file);
    bytes += size;
  }
  return accepted;
};

const MODE_INFO = {
  single_lot: {
    label: 'Bundle',
    desc: 'All images = 1 lot',
    icon: 'package',
    color: '#8B5CF6',
  },
  per_item: {
    label: 'Per Item',
    desc: 'Software identifies items',
    icon: 'grid',
    color: '#2563EB',
  },
  per_photo: {
    label: 'Per Photo',
    desc: '1 image = 1 item',
    icon: 'image',
    color: '#059669',
  },
};

const LotManager = ({
  lots,
  setLots,
  activeLotIdx,
  setActiveLotIdx,
  onOpenCamera,
  onCreateLot,
  hideSummary = false,
  embedded = false,
  lockedStructure = false,
  canAddToLocked = false,
  addedLots,
  sourceLabels,
  sourceTags,
  sourceDetails,
  listedItemLots,
  photosOnly = false,
  photoPickerContextKey = '',
  photoPickerDisabled = false,
  startedUploadMediaLocked = false,
}: LotManagerProps) => {
  const [expandedLot, setExpandedLot] = useState<number | null>(
    activeLotIdx >= 0 ? activeLotIdx : null
  );
  const [viewerVisible, setViewerVisible] = useState(false);
  const [selectedImage, setSelectedImage] = useState<ImageInfo | null>(null);
  const [loadingImageInfo, setLoadingImageInfo] = useState(false);
  const [viewerLotIdx, setViewerLotIdx] = useState<number | null>(null);
  const [viewerImgIdx, setViewerImgIdx] = useState(0);
  const [editorVisible, setEditorVisible] = useState(false);
  const editClipboardRef = useRef<ImageAdjustments | null>(null);
  const lotsRef = useRef(lots);
  lotsRef.current = lots;
  // These actions can delete an edited file before setLots runs. Recheck at
  // confirmation time in case the upload started while a dialog was open.
  const mediaLockedRef = useRef(startedUploadMediaLocked);
  mediaLockedRef.current = startedUploadMediaLocked;
  const pickerMountedRef = useRef(true);
  const pickerBusyRef = useRef(false);
  const [pickingPhotos, setPickingPhotos] = useState(false);
  const pickerContext = `${photoPickerContextKey}:${photosOnly}:${photoPickerDisabled}`;
  const pickerContextRef = useRef({ key: pickerContext, epoch: 0 });
  if (pickerContextRef.current.key !== pickerContext) {
    pickerContextRef.current = { key: pickerContext, epoch: pickerContextRef.current.epoch + 1 };
  }
  useEffect(() => {
    pickerMountedRef.current = true;
    return () => { pickerMountedRef.current = false; pickerContextRef.current.epoch += 1; };
  }, []);

  const viewerFiles = useMemo(() => {
    if (viewerLotIdx === null) return [];
    const lot = lots[viewerLotIdx];
    return Array.isArray(lot?.files) ? lot.files : [];
  }, [lots, viewerLotIdx]);

  const currentViewerPhoto = useMemo(() => {
    if (viewerLotIdx === null) return null;
    return viewerFiles[viewerImgIdx] ?? null;
  }, [viewerFiles, viewerImgIdx, viewerLotIdx]);

  const resolveViewerUri = useCallback(
    (lotIdx: number, imgIdx: number) => {
      const lot = lots[lotIdx];
      const file = lot?.files?.[imgIdx];
      return file && !isMissingMedia(file) ? getPhotoDisplayUri(file) : undefined;
    },
    [lots]
  );

  const loadImageInfo = useCallback(async (uri: string) => {
    setLoadingImageInfo(true);
    console.log('[LotManager] Loading image info for:', uri?.slice(-50));

    try {
      // Get dimensions using Image.getSize with timeout
      const dimensions = await Promise.race([
        new Promise<{ width: number; height: number }>((resolve, reject) => {
          Image.getSize(
            uri,
            (width, height) => {
              console.log('[LotManager] Image.getSize success:', width, 'x', height);
              resolve({ width, height });
            },
            (error) => {
              console.log('[LotManager] Image.getSize error:', error);
              reject(error);
            }
          );
        }),
        new Promise<{ width: number; height: number }>((_, reject) =>
          setTimeout(() => reject(new Error('Timeout')), 5000)
        ),
      ]).catch((err) => {
        console.log('[LotManager] Dimensions fetch failed:', err);
        return { width: 0, height: 0 };
      });

      let fileSize = 0;
      // Keep Android MediaStore content:// references intact. Only bare paths
      // need a file:// scheme; prepending it to a content URI makes it invalid.
      const fileInfoUri = uri.startsWith('/') ? `file://${uri}` : uri;
      try {
        const fileInfo = await FileSystem.getInfoAsync(fileInfoUri);
        if (fileInfo.exists && 'size' in fileInfo && fileInfo.size) {
          fileSize = fileInfo.size;
        }
      } catch {
        // Some providers do not expose a size; the photo can still be displayed.
      }

      if (fileSize === 0) {
        console.log('[LotManager] Could not get file size for:', uri.slice(-30));
      }

      const result = {
        uri,
        width: dimensions.width,
        height: dimensions.height,
        size: fileSize,
      };
      console.log('[LotManager] Final image info:', result.width, 'x', result.height, 'size:', result.size);
      setSelectedImage(result);
    } catch (error) {
      console.error('[LotManager] Error getting image info:', error);
      setSelectedImage({ uri, width: 0, height: 0, size: 0 });
    } finally {
      setLoadingImageInfo(false);
    }
  }, []);

  const openImageViewer = useCallback(
    async (lotIdx: number, imgIdx: number) => {
      const uri = resolveViewerUri(lotIdx, imgIdx);
      if (!uri) return;
      setViewerLotIdx(lotIdx);
      setViewerImgIdx(imgIdx);
      setViewerVisible(true);
      await loadImageInfo(uri);
    },
    [loadImageInfo, resolveViewerUri]
  );

  const goToViewerImage = useCallback(
    async (nextIdx: number) => {
      if (viewerLotIdx === null) return;
      const total = viewerFiles.length;
      if (total <= 0) return;
      const clamped = Math.max(0, Math.min(nextIdx, total - 1));
      const uri = resolveViewerUri(viewerLotIdx, clamped);
      if (!uri) return;
      setViewerImgIdx(clamped);
      await loadImageInfo(uri);
    },
    [viewerLotIdx, viewerFiles.length, resolveViewerUri, loadImageInfo]
  );

  const closeImageViewer = useCallback(() => {
    setViewerVisible(false);
    setEditorVisible(false);
    setSelectedImage(null);
    setViewerLotIdx(null);
    setViewerImgIdx(0);
  }, []);

  const updateLotPhoto = useCallback(
    (lotIdx: number, imgIdx: number, updater: (photo: PhotoFile) => PhotoFile) => {
      setLots((prev) => {
        const updated = [...prev];
        const lot = updated[lotIdx];
        if (!lot?.files?.[imgIdx]) return prev;

        const files = [...lot.files];
        files[imgIdx] = normalizePhotoFile(updater(files[imgIdx]));
        updated[lotIdx] = { ...lot, files };
        return updated;
      });
    },
    [setLots]
  );

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return 'Unknown';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  const setLotMode = (idx: number, mode: LotMode) => {
    if (lockedStructure || listedItemLots?.[idx]) return;
    setLots((prev) => {
      const updated = [...prev];
      const lot = updated[idx];
      if (lot.mode && lot.mode !== mode && lot.files.length > 0) {
        Alert.alert('Warning', 'Cannot change mode after images are added');
        return prev;
      }
      updated[idx] = { ...lot, mode };
      return updated;
    });
  };

  const removeLot = (idx: number) => {
    const listedLabel = listedItemLots?.[idx] ? sourceLabels?.[idx] || `Lot ${idx + 1}` : undefined;
    Alert.alert('Delete Lot', listedLabel
      ? `Remove ${listedLabel} from this form? It stays to capture in Auctioneer, and you can add it back from Proposal items.`
      : `Are you sure you want to delete ${addedLots?.[idx] && sourceLabels?.[idx] || `Lot ${idx + 1}`}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          setLots((prev) => prev.filter((_, i) => i !== idx));
          if (activeLotIdx >= lots.length - 1) {
            setActiveLotIdx(Math.max(0, lots.length - 2));
          }
          if (expandedLot === idx) {
            setExpandedLot(null);
          }
        },
      },
    ]);
  };

  const removeImage = useCallback(
    async (lotIdx: number, imgIdx: number) => {
      if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
      const target = lots[lotIdx]?.files?.[imgIdx];
      await ImageEditService.deleteEditedImage(target?.editedUri);

      setLots((prev) => {
        const updated = [...prev];
        const lot = updated[lotIdx];
        const files = lot.files.filter((_, i) => i !== imgIdx);
        const coverIndex = Math.max(0, Math.min(files.length - 1, lot.coverIndex));
        updated[lotIdx] = { ...lot, files, coverIndex };
        return updated;
      });
    },
    [lots, setLots]
  );

  const deleteCurrentViewerImage = useCallback(() => {
    if (viewerLotIdx === null) return;
    
    if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
    Alert.alert('Delete Image', 'Are you sure you want to delete this image?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          const currentIdx = viewerImgIdx;
          const totalFiles = viewerFiles.length;
          
          // Remove the image
          void removeImage(viewerLotIdx, currentIdx);
          
          // If this was the last image, close the viewer
          if (totalFiles <= 1) {
            closeImageViewer();
          } else if (currentIdx >= totalFiles - 1) {
            // If we deleted the last image, go to previous
            goToViewerImage(currentIdx - 1);
          } else {
            // Stay at same index (next image will slide in)
            goToViewerImage(currentIdx);
          }
        },
      },
    ]);
  }, [closeImageViewer, goToViewerImage, removeImage, viewerFiles.length, viewerImgIdx, viewerLotIdx]);

  const setCoverImage = (lotIdx: number, imgIdx: number) => {
    setLots((prev) => {
      const updated = [...prev];
      updated[lotIdx] = { ...updated[lotIdx], coverIndex: imgIdx };
      return updated;
    });
  };

  const removeVideo = (lot: MixedLot, label: string) => {
    if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
    const video = lot.videoFile;
    if (!video) return;
    const missing = isMissingMedia(video);
    if (!missing && !video.uri) return;
    const message = missing
      ? `Remove the missing video marker from ${label}?`
      : `Remove this video from ${label}? The original stays on this device.`;
    Alert.alert('Remove video?', message, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => {
        // Resolve the stable lot after confirmation: reordering or replacing a
        // clip while the dialog is open must not remove a different attachment.
        setLots(previous => previous.map(candidate =>
          candidate.id === lot.id && (missing ? candidate.videoFile === video : candidate.videoFile?.uri === video.uri)
            ? { ...candidate, videoFile: undefined }
            : candidate
        ));
      } },
    ]);
  };

  const removeMissingPhoto = (lot: MixedLot, file: PhotoFile, slot: 'files' | 'extraFiles') => {
    if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
    Alert.alert('Remove missing photo?', 'This removes the marker from this draft. You can add the original again if you find it.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => {
        setLots(previous => previous.map(candidate => {
          if (candidate.id !== lot.id) return candidate;
          const index = candidate[slot].indexOf(file);
          if (index < 0 || !isMissingMedia(candidate[slot][index])) return candidate;
          const photos = candidate[slot].filter((_, position) => position !== index);
          const photoCount = candidate.files.length + candidate.extraFiles.length - 1;
          const removedPosition = slot === 'files' ? index : candidate.files.length + index;
          const coverIndex = Math.max(0, Math.min(photoCount - 1, candidate.coverIndex - Number(removedPosition < candidate.coverIndex)));
          return { ...candidate, [slot]: photos, coverIndex };
        }));
      } },
    ]);
  };

  const renderMissingExtraPhotos = (lot: MixedLot, label: string) => {
    const markers = lot.extraFiles.map((file, index) => ({ file, index })).filter(({ file }) => isMissingMedia(file));
    if (!markers.length) return null;
    return (
      <View style={styles.imageGrid}>
        {markers.map(({ file, index }) => (
          <TouchableOpacity key={index} style={styles.imageItem} onPress={explainMissingPhoto}
            accessibilityLabel={`${label}, report-only photo ${index + 1} missing`}>
            <MissingPhotoThumb />
            <View style={styles.imageOverlay}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Remove missing report-only photo ${index + 1} from ${label}`}
                style={[styles.imageBtn, styles.imageBtnDelete]} onPress={(event) => {
                  event.stopPropagation();
                  removeMissingPhoto(lot, file, 'extraFiles');
                }}>
                <Feather name="x" size={14} color="#fff" />
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        ))}
      </View>
    );
  };

  const pickImages = async (lotIdx: number) => {
    if (photoPickerDisabled || pickerBusyRef.current || !pickerMountedRef.current) return;
    const lot = lots[lotIdx];
    if (!lot || lotsRef.current[lotIdx] !== lot) return;
    if (!lot.mode) {
      Alert.alert('Select Mode', 'Please select a mode for this lot first');
      return;
    }
    const remaining = photoCapacity(lotsRef.current, lot, photosOnly);
    if (remaining <= 0) {
      Alert.alert(
        'Photo Limit Reached',
        photosOnly ? 'Arrival Photos accepts up to 60 photos in one send. Remove photos before adding more.' :
          `Lot ${lotIdx + 1} already has ${MAX_ASSET_LOT_PHOTOS} photos. Delete photos before adding more.`
      );
      return;
    }
    const contextAtOpen = pickerContextRef.current.epoch;
    const actorAtOpen = getAuthOperationEpoch();
    const isCurrent = () => pickerMountedRef.current && pickerContextRef.current.epoch === contextAtOpen &&
      getAuthOperationEpoch() === actorAtOpen;
    // Appended camera photos are kept; removal/replacement of the original lot
    // or its attachments makes a delayed picker result stale.
    const matchesOriginal = (candidate: MixedLot) => candidate.id === lot.id && candidate.mode === lot.mode &&
      lot.files.every((file, index) => candidate.files[index] === file) &&
      lot.extraFiles.every((file, index) => candidate.extraFiles[index] === file);
    pickerBusyRef.current = true;
    setPickingPhotos(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        // Return picks in the order they were tapped; the picker numbers them 1, 2, 3.
        orderedSelection: true,
        selectionLimit: remaining,
        quality: 1,
      });

      if (!isCurrent()) return;
      if (!result.canceled && result.assets.length > 0) {
        const currentLot = lotsRef.current.find(matchesOriginal);
        if (!currentLot) return;
        const pickedFiles = result.assets.map((asset, idx) =>
          normalizePhotoFile({
            uri: asset.uri,
            originalUri: asset.uri,
            name: asset.fileName || `image-${Date.now()}-${idx}.jpg`,
            type: asset.mimeType || 'image/jpeg',
            ...(photosOnly && knownPhotoSize(asset.fileSize) ? { size: asset.fileSize! } : {}),
          })
        );
        const newFiles = allowedPickerPhotos(lotsRef.current, currentLot, pickedFiles, photosOnly);
        if (newFiles.length < pickedFiles.length) {
          Alert.alert('Some Photos Skipped', photosOnly
            ? 'Arrival Photos allows 60 photos, up to 20 MiB each and 100 MiB total. Photos exceeding these limits were not added. Files with unknown sizes are checked when sending.'
            : `Only ${photoCapacity(lotsRef.current, currentLot, false)} more photo(s) can be added to this capture.`);
        }
        if (!newFiles.length) return;

        setLots((prev) => {
          if (!isCurrent()) return prev;
          const currentIndex = prev.findIndex(matchesOriginal);
          if (currentIndex < 0) return prev;
          const current = prev[currentIndex];
          const accepted = allowedPickerPhotos(prev, current, newFiles, photosOnly);
          if (!accepted.length) return prev;
          const updated = [...prev];
          updated[currentIndex] = {
            ...current,
            files: [...current.files, ...accepted],
          };
          return updated;
        });
      }
    } catch (e) {
      if (isCurrent()) console.error('Image picker error:', e);
    } finally {
      pickerBusyRef.current = false;
      if (pickerMountedRef.current) setPickingPhotos(false);
    }
  };

  const openEditor = useCallback(() => {
    if (!currentViewerPhoto) return;
    if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
    setEditorVisible(true);
  }, [currentViewerPhoto]);

  const handleCopyEdits = useCallback((adjustments: ImageAdjustments) => {
    editClipboardRef.current = adjustments;
  }, []);

  const handleEditorSave = useCallback(
    async ({ adjustments, editedUri }: { adjustments?: ImageAdjustments; editedUri?: string | null }) => {
      if (viewerLotIdx === null || !currentViewerPhoto) return;

      if (mediaLockedRef.current) { alertStartedUploadMedia(); return; }
      const previousEditedUri = currentViewerPhoto.editedUri;

      if (!adjustments || !editedUri) {
        await ImageEditService.deleteEditedImage(previousEditedUri);
        updateLotPhoto(viewerLotIdx, viewerImgIdx, (photo) => withoutPhotoEdits(photo));
        await loadImageInfo(currentViewerPhoto.originalUri ?? currentViewerPhoto.uri);
        setEditorVisible(false);
        return;
      }

      if (previousEditedUri && previousEditedUri !== editedUri) {
        await ImageEditService.deleteEditedImage(previousEditedUri);
      }

      const nextPhoto = withSavedPhotoEdits(currentViewerPhoto, adjustments, editedUri);
      updateLotPhoto(viewerLotIdx, viewerImgIdx, () => nextPhoto);
      await loadImageInfo(getPhotoDisplayUri(nextPhoto));
      setEditorVisible(false);
    },
    [
      currentViewerPhoto,
      loadImageInfo,
      updateLotPhoto,
      viewerImgIdx,
      viewerLotIdx,
    ]
  );

  const handleOpenCamera = (lotIdx: number) => {
    // Camera now handles lot creation and mode selection internally
    onOpenCamera(lotIdx >= 0 ? lotIdx : 0);
  };

  const openCameraDirectly = () => {
    // Open camera - it will auto-create lot if needed
    onOpenCamera(activeLotIdx >= 0 ? activeLotIdx : 0);
  };

  const renderModeButtons = (lot: MixedLot, idx: number, modeLocked: boolean) => (
    <View style={styles.modeGrid}>
      {(Object.keys(MODE_INFO) as LotMode[]).map((mode) => {
        const info = MODE_INFO[mode];
        const isSelected = lot.mode === mode;
        return (
          <TouchableOpacity
            key={mode}
            disabled={modeLocked}
            accessibilityRole="radio"
            accessibilityState={{ selected: isSelected, disabled: modeLocked }}
            style={[
              styles.modeBtn,
              isSelected && { backgroundColor: info.color + '20', borderColor: info.color },
            ]}
            onPress={() => setLotMode(idx, mode)}>
            <Feather
              name={info.icon as any}
              size={20}
              color={isSelected ? info.color : '#6B7280'}
            />
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.modeBtnLabel, isSelected && { color: info.color }]}>
              {info.label}
            </Text>
            <Text style={styles.modeBtnDesc}>{info.desc}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );

  const renderLotCard = (lot: MixedLot, idx: number) => {
    const isExpanded = expandedLot === idx;
    const isActive = activeLotIdx === idx;
    const modeInfo = lot.mode ? MODE_INFO[lot.mode] : null;
    const lotLabel = sourceLabels?.[idx] || `Lot ${lot.lotNumber || idx + 1}`;
    const lotTag = sourceTags?.[idx];
    const lotDetail = sourceDetails?.[idx];
    const modeLocked = lockedStructure || Boolean(listedItemLots?.[idx]);

    return (
      <View key={lot.id} style={[styles.lotCard, isActive && styles.lotCardActive]}>
        {/* Lot Header */}
        <TouchableOpacity
          style={styles.lotHeader}
          onPress={() => {
            setExpandedLot(isExpanded ? null : idx);
            setActiveLotIdx(idx);
          }}>
          <View style={styles.lotHeaderLeft}>
            <View style={[styles.lotNumber, isActive && styles.lotNumberActive]}>
              <Text style={[styles.lotNumberText, isActive && styles.lotNumberTextActive]}>
                {idx + 1}
              </Text>
            </View>
            <View>
              <View style={styles.lotTitleRow}>
                <Text style={styles.lotTitle}>{lotLabel}</Text>
                {lotTag ? <Text style={styles.lotTag}>{lotTag}</Text> : null}
              </View>
              {lotDetail ? <Text style={styles.lotSubtitle}>{lotDetail}</Text> : null}
              <Text style={styles.lotSubtitle}>
                {lot.files.length} image{lot.files.length !== 1 ? 's' : ''}
                {lot.videoFile ? ' • 1 video' : ''}
                {modeInfo && ` • ${modeInfo.label}`}
              </Text>
            </View>
          </View>
          <View style={styles.lotHeaderRight}>
            {(!lockedStructure || addedLots?.[idx]) && !photosOnly ? <TouchableOpacity accessibilityLabel={addedLots?.[idx] ? `Delete ${lotLabel}` : undefined} onPress={() => removeLot(idx)} style={styles.deleteBtn}>
              <Feather name="trash-2" size={18} color="#EF4444" />
            </TouchableOpacity> : null}
            <Feather name={isExpanded ? 'chevron-up' : 'chevron-down'} size={24} color="#6B7280" />
          </View>
        </TouchableOpacity>

        {/* Expanded Content */}
        {isExpanded && (
          <View style={styles.lotContent}>
            {/* Mode Selection */}
            <Text style={styles.modeLabel}>{lockedStructure ? canAddToLocked || addedLots?.[idx] ? 'One lot · Bundle grouping is locked' : 'Schedule A · Bundle grouping is locked' : modeLocked ? 'Listed item · one lot, Bundle grouping is locked' : 'Select Mode:'}</Text>
            {renderModeButtons(lot, idx, modeLocked)}

            {lot.mode === 'single_lot' && (
              <View style={styles.bundleGuidance} accessibilityRole="text">
                <Feather name="info" size={16} color="#075985" />
                <Text style={styles.bundleGuidanceText}>
                  Make the lot-number card the first main photo. Bundle lots numbered 1000 or
                  higher analyze only the first 5 photos. All photos remain included.
                </Text>
              </View>
            )}

            {/* Image Actions */}
            <View style={styles.imageActions}>
              <TouchableOpacity
                style={[styles.actionBtn, styles.cameraBtn]}
                onPress={() => handleOpenCamera(idx)}>
                <Feather name="camera" size={20} color="#fff" />
                <Text style={styles.actionBtnText}>Camera</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.actionBtn, styles.galleryBtn]}
                disabled={pickingPhotos || photoPickerDisabled}
                accessibilityRole="button"
                accessibilityLabel={photosOnly ? `Upload arrival photos to ${lotLabel}` : `Gallery for ${lotLabel}`}
                accessibilityState={{ disabled: pickingPhotos || photoPickerDisabled }}
                onPress={() => pickImages(idx)}>
                <Feather name="image" size={20} color="#7C3AED" />
                <Text numberOfLines={photosOnly ? 2 : undefined} style={[styles.actionBtnText, styles.galleryBtnText, photosOnly && styles.arrivalUploadText]}>{photosOnly ? 'Upload photos' : 'Gallery'}</Text>
              </TouchableOpacity>
            </View>

            {lot.videoFile ? (
              <View style={styles.videoAttachment} accessibilityRole="summary" accessibilityLabel={`${lotLabel}, ${isMissingMedia(lot.videoFile) ? 'missing video' : '1 video attached'}: ${lot.videoFile.name}`}>
                <Feather name="video" size={20} color="#374151" />
                <View style={styles.videoDetails}>
                  <Text style={styles.videoName} numberOfLines={2}>{lot.videoFile.name}</Text>
                  <Text style={styles.videoNote}>
                    {isMissingMedia(lot.videoFile) ? 'Missing video. Remove this marker before submitting.' : photosOnly ? 'Video is kept on this device and will not be sent. Remove this attachment before sending photos.' : `${lot.videoFile.size ? `${formatFileSize(lot.videoFile.size)} · ` : ''}Included in media ZIP`}
                  </Text>
                </View>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`Remove video from ${lotLabel}`}
                  style={styles.videoRemove}
                  onPress={() => removeVideo(lot, lotLabel)}>
                  <Feather name="trash-2" size={20} color="#DC2626" />
                </TouchableOpacity>
              </View>
            ) : null}

            {/* Image Grid */}
            {lot.files.length > 0 && (
              <View style={styles.imageGrid}>
                {lot.files.map((file, imgIdx) => (
                  <TouchableOpacity
                    key={`${lot.id}-${imgIdx}`}
                    style={styles.imageItem}
                    onPress={() => isMissingMedia(file) ? explainMissingPhoto() : openImageViewer(idx, imgIdx)}
                    accessibilityLabel={isMissingMedia(file) ? `${lotLabel}, photo ${imgIdx + 1} missing` : undefined}
                    activeOpacity={0.8}>
                    {isMissingMedia(file) ? <MissingPhotoThumb /> : <Image source={{ uri: getPhotoDisplayUri(file) }} style={styles.imageThumb} />}
                    {lot.coverIndex === imgIdx && (
                      <View style={styles.coverBadge}>
                        <Feather name="star" size={12} color="#fff" />
                      </View>
                    )}
                    {file.adjustments && (
                      <View style={styles.editedBadge}>
                        <Feather name="sliders" size={12} color="#fff" />
                      </View>
                    )}
                    <View style={styles.imageOverlay}>
                      <TouchableOpacity
                        style={styles.imageBtn}
                        onPress={(e) => {
                          e.stopPropagation();
                          setCoverImage(idx, imgIdx);
                        }}>
                        <Feather name="star" size={14} color="#fff" />
                      </TouchableOpacity>
                      <TouchableOpacity
                        accessibilityRole={isMissingMedia(file) ? 'button' : undefined}
                        accessibilityLabel={isMissingMedia(file) ? `Remove missing photo ${imgIdx + 1} from ${lotLabel}` : undefined}
                        style={[styles.imageBtn, styles.imageBtnDelete]}
                        onPress={(e) => {
                          e.stopPropagation();
                          if (isMissingMedia(file)) removeMissingPhoto(lot, file, 'files');
                          else void removeImage(idx, imgIdx);
                        }}>
                        <Feather name="x" size={14} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  </TouchableOpacity>
                ))}
              </View>
            )}

            {renderMissingExtraPhotos(lot, lotLabel)}

            {/* Empty State */}
            {lot.files.length === 0 && !lot.extraFiles.length && lot.mode && (
              <View style={styles.emptyState}>
                <Feather name="image" size={40} color="#D1D5DB" />
                <Text style={styles.emptyText}>No images yet</Text>
                <Text style={styles.emptySubtext}>Use Camera or Gallery to add images</Text>
              </View>
            )}
          </View>
        )}
      </View>
    );
  };

  /*
    Arrival Photos: the form's one lot, shown as the section itself. While a
    restored older capture holds more than one lot, the ordinary list is kept,
    so no photo is ever out of sight.
  */
  const showArrivalPanel = photosOnly && lots.length <= 1;
  const arrivalLot = showArrivalPanel ? lots[0] : undefined;
  const arrivalTaken = (arrivalLot?.files.length ?? 0) + (arrivalLot?.extraFiles.length ?? 0);
  const availableArrivalExtras = arrivalLot?.extraFiles.filter(file => !isMissingMedia(file)).length ?? 0;
  const arrivalPanel = (
    <View style={styles.arrivalPanel} testID="arrival-camera-panel">
      <View style={styles.arrivalHeader}>
        <Feather name="camera" size={16} color="#6D28D9" />
        <Text style={styles.arrivalTitle}>Arrival Photos</Text>
        <Text style={styles.arrivalCount}>
          {arrivalTaken} {arrivalTaken === 1 ? 'photo' : 'photos'} taken
        </Text>
      </View>
      <Text style={styles.arrivalHelp}>
        {"Copied to the lot's Office Only section in Auctioneer with the watermark. Nothing is analysed."}
      </Text>
      {arrivalLot ? (
        <>
          <Text style={styles.modeLabel}>Select Mode:</Text>
          {renderModeButtons(arrivalLot, 0, false)}
          {!arrivalLot.mode ? (
            <Text style={styles.arrivalModeHint}>Select a mode to enable Camera or Upload photos.</Text>
          ) : null}
          <View style={styles.imageActions}>
            <TouchableOpacity
              testID="arrival-camera-button"
              accessibilityRole="button"
              accessibilityLabel="Open the camera for the arrival photos"
              accessibilityState={{ disabled: !arrivalLot.mode }}
              disabled={!arrivalLot.mode}
              style={[styles.actionBtn, styles.cameraBtn, !arrivalLot.mode && styles.arrivalCameraBtnDisabled]}
              onPress={() => handleOpenCamera(0)}>
              <Feather name="camera" size={20} color="#fff" />
              <Text style={styles.actionBtnText}>Camera</Text>
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="Upload arrival photos"
              accessibilityState={{ disabled: !arrivalLot.mode || pickingPhotos || photoPickerDisabled }}
              disabled={!arrivalLot.mode || pickingPhotos || photoPickerDisabled}
              style={[styles.actionBtn, styles.galleryBtn, (!arrivalLot.mode || pickingPhotos || photoPickerDisabled) && styles.arrivalCameraBtnDisabled]}
              onPress={() => pickImages(0)}>
              <Feather name="image" size={20} color="#7C3AED" />
              <Text numberOfLines={2} style={[styles.actionBtnText, styles.galleryBtnText, styles.arrivalUploadText]}>Upload photos</Text>
            </TouchableOpacity>
          </View>
          {arrivalLot.videoFile ? (
            <View style={styles.videoAttachment} accessibilityRole="summary" accessibilityLabel={`Arrival capture, video not sent: ${arrivalLot.videoFile.name}`}>
              <Feather name="video" size={20} color="#374151" />
              <View style={styles.videoDetails}>
                <Text style={styles.videoName}>{arrivalLot.videoFile.name}</Text>
                <Text style={styles.videoNote}>{isMissingMedia(arrivalLot.videoFile) ? 'Missing video. Remove this marker before sending photos.' : 'Video is kept on this device and will not be sent. Remove this attachment before sending photos.'}</Text>
              </View>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel="Remove video from Arrival capture"
                style={styles.videoRemove} onPress={() => removeVideo(arrivalLot, 'Arrival capture')}>
                <Feather name="trash-2" size={20} color="#DC2626" />
              </TouchableOpacity>
            </View>
          ) : null}
          {arrivalLot.files.length > 0 ? (
            <View style={styles.imageGrid}>
              {arrivalLot.files.map((file, imgIdx) => (
                <TouchableOpacity
                  key={`${arrivalLot.id}-${imgIdx}`}
                  style={styles.imageItem}
                  onPress={() => isMissingMedia(file) ? explainMissingPhoto() : openImageViewer(0, imgIdx)}
                  accessibilityLabel={isMissingMedia(file) ? `Arrival photo ${imgIdx + 1} missing` : undefined}
                  activeOpacity={0.8}>
                  {isMissingMedia(file) ? <MissingPhotoThumb /> : <Image source={{ uri: getPhotoDisplayUri(file) }} style={styles.imageThumb} />}
                  <View style={styles.imageOverlay}>
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`Remove arrival photo ${imgIdx + 1}`}
                      style={[styles.imageBtn, styles.imageBtnDelete]}
                      onPress={(e) => {
                        e.stopPropagation();
                        if (isMissingMedia(file)) removeMissingPhoto(arrivalLot, file, 'files');
                        else void removeImage(0, imgIdx);
                      }}>
                      <Feather name="x" size={14} color="#fff" />
                    </TouchableOpacity>
                  </View>
                </TouchableOpacity>
              ))}
            </View>
          ) : null}
          {renderMissingExtraPhotos(arrivalLot, 'Arrival capture')}
          {availableArrivalExtras > 0 ? (
            <Text style={styles.arrivalHelp}>
              + {availableArrivalExtras} extra {availableArrivalExtras === 1 ? 'photo' : 'photos'} from the camera, sent with these.
            </Text>
          ) : null}
          {arrivalTaken === 0 && arrivalLot.mode ? (
            <View style={styles.emptyState}>
              <Feather name="camera" size={40} color="#C4B5FD" />
              <Text style={styles.emptyText}>No photos yet</Text>
              <Text style={styles.emptySubtext}>Use Camera or Upload photos to add arrival photos.</Text>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.container, embedded && styles.embeddedContainer]}>
      {showArrivalPanel ? arrivalPanel : (
      <>
      {/* Open Camera Button - Main Action */}
      <TouchableOpacity style={styles.openCameraBtn} onPress={openCameraDirectly}>
        <Feather name="camera" size={24} color="#fff" />
        <Text style={styles.openCameraBtnText}>Open Camera</Text>
        <Text style={styles.openCameraBtnSubtext}>Capture photos for all lots</Text>
      </TouchableOpacity>

      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Image Lots</Text>
        {(!lockedStructure || canAddToLocked) && !photosOnly ? <TouchableOpacity
          style={styles.addLotBtn}
          onPress={() => {
            const newIdx = onCreateLot();
            if (newIdx < 0) return;
            setExpandedLot(newIdx);
          }}>
          <Feather name="plus" size={16} color="#fff" />
          <Text style={styles.addLotBtnText}>Add Lot</Text>
        </TouchableOpacity> : null}
      </View>

      {/* Lots List */}
      <ScrollView
        scrollEnabled={!embedded}
        nestedScrollEnabled={!embedded}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        style={[styles.lotsList, embedded && styles.embeddedContainer]}
        contentContainerStyle={[styles.lotsListContent, embedded && styles.embeddedContent]}
        showsVerticalScrollIndicator={false}>
        {lots.length === 0 ? (
          <View style={styles.noLotsState}>
            <Feather name="layers" size={48} color="#D1D5DB" />
            <Text style={styles.noLotsTitle}>No Lots Yet</Text>
            <Text style={styles.noLotsText}>
              Create a lot to start adding images for your appraisal
            </Text>
            <TouchableOpacity
              style={styles.createFirstBtn}
              onPress={() => {
                const newIdx = onCreateLot();
                if (newIdx < 0) return;
                setExpandedLot(newIdx);
              }}>
              <Feather name="plus" size={20} color="#fff" />
              <Text style={styles.createFirstBtnText}>Create First Lot</Text>
            </TouchableOpacity>
          </View>
        ) : (
          lots.map((lot, idx) => renderLotCard(lot, idx))
        )}
      </ScrollView>

      {/* Summary */}
      {lots.length > 0 && !hideSummary && (
        <View style={styles.summary}>
          <View style={styles.summaryItem}>
            <Text style={styles.summaryValue}>{lots.length}</Text>
            <Text style={styles.summaryLabel}>Lots</Text>
          </View>
          <View style={styles.summaryDivider} />
          <View style={styles.summaryItem}>
            <Text style={styles.summaryValue}>
              {lots.reduce((sum, lot) => sum + lot.files.length, 0)}
            </Text>
            <Text style={styles.summaryLabel}>Images</Text>
          </View>
          {/* Owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add Video".
              Arrival photos send no video, so that mode keeps Lots and Images only. */}
          {!photosOnly ? (
            <>
              <View style={styles.summaryDivider} />
              <View style={styles.summaryItem} testID="lot-manager-video-count">
                <Text style={styles.summaryValue}>{countFormLotVideos(lots)}</Text>
                <Text style={styles.summaryLabel}>Videos</Text>
              </View>
            </>
          ) : null}
        </View>
      )}
      </>
      )}

      {/* Full-Screen Image Viewer Modal */}
      <Modal
        visible={viewerVisible}
        transparent={true}
        animationType="fade"
        onRequestClose={closeImageViewer}
        statusBarTranslucent>
        <TouchableOpacity
          style={styles.viewerContainer}
          activeOpacity={1}
          onPress={closeImageViewer}>
          {/* Top Bar with Close and Delete */}
          <View style={styles.viewerTopBar}>
            <TouchableOpacity
              style={styles.viewerCloseBtn}
              onPress={closeImageViewer}
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
              <Feather name="x" size={24} color="#fff" />
            </TouchableOpacity>

            {viewerLotIdx !== null && viewerFiles.length > 0 && (
              <View style={styles.viewerCounter}>
                <Text style={styles.viewerCounterText}>
                  {viewerImgIdx + 1}/{viewerFiles.length}
                </Text>
              </View>
            )}

            <View style={styles.viewerActions}>
              <TouchableOpacity
                style={styles.viewerEditBtn}
                onPress={openEditor}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Feather name="edit-3" size={18} color="#F8FAFC" />
                <Text style={styles.viewerEditBtnText}>Edit</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.viewerDeleteBtn}
                onPress={deleteCurrentViewerImage}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Feather name="trash-2" size={22} color="#EF4444" />
              </TouchableOpacity>
            </View>
          </View>

          {currentViewerPhoto?.adjustments && (
            <View style={styles.viewerEditStatus}>
              <Feather name="sliders" size={14} color="#FCD34D" />
              <Text style={styles.viewerEditStatusText}>Edited image</Text>
            </View>
          )}

          {/* Image */}
          {selectedImage && (
            <TouchableOpacity
              style={styles.viewerImageFrame}
              activeOpacity={1}
              onPress={(e) => e.stopPropagation()}>
              <Image
                source={{ uri: selectedImage.uri }}
                style={styles.viewerImage}
                resizeMode="contain"
              />
            </TouchableOpacity>
          )}

          {viewerLotIdx !== null && viewerFiles.length > 1 && (
            <>
              <TouchableOpacity
                style={[
                  styles.viewerNavBtn,
                  styles.viewerNavLeft,
                  viewerImgIdx <= 0 && styles.viewerNavBtnDisabled,
                ]}
                disabled={viewerImgIdx <= 0}
                onPress={(e) => {
                  e.stopPropagation();
                  goToViewerImage(viewerImgIdx - 1);
                }}>
                <Feather name="chevron-left" size={28} color="#fff" />
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.viewerNavBtn,
                  styles.viewerNavRight,
                  viewerImgIdx >= viewerFiles.length - 1 && styles.viewerNavBtnDisabled,
                ]}
                disabled={viewerImgIdx >= viewerFiles.length - 1}
                onPress={(e) => {
                  e.stopPropagation();
                  goToViewerImage(viewerImgIdx + 1);
                }}>
                <Feather name="chevron-right" size={28} color="#fff" />
              </TouchableOpacity>
            </>
          )}

          {/* Loading indicator */}
          {loadingImageInfo && (
            <View style={styles.viewerLoading}>
              <ActivityIndicator size="large" color="#fff" />
            </View>
          )}

          {/* Image Info Footer */}
          {selectedImage && !loadingImageInfo && (
            <TouchableOpacity
              style={styles.viewerInfoBar}
              activeOpacity={1}
              onPress={(e) => e.stopPropagation()}>
              <View style={styles.viewerInfoItem}>
                <Feather name="maximize-2" size={14} color="rgba(255,255,255,0.7)" />
                <Text style={styles.viewerInfoLabel}>Resolution</Text>
                <Text style={styles.viewerInfoValue}>
                  {selectedImage.width > 0 
                    ? `${selectedImage.width} × ${selectedImage.height}` 
                    : 'Unavailable'}
                </Text>
              </View>
              <View style={styles.viewerInfoDivider} />
              <View style={styles.viewerInfoItem}>
                <Feather name="hard-drive" size={14} color="rgba(255,255,255,0.7)" />
                <Text style={styles.viewerInfoLabel}>Size</Text>
                <Text style={styles.viewerInfoValue}>
                  {selectedImage.size > 0 ? formatFileSize(selectedImage.size) : 'Unavailable'}
                </Text>
              </View>
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </Modal>

      <LotImageEditor
        visible={editorVisible}
        photo={currentViewerPhoto}
        lotId={viewerLotIdx !== null ? lots[viewerLotIdx]?.id ?? null : null}
        canPaste={Boolean(editClipboardRef.current)}
        pastedAdjustments={editClipboardRef.current}
        onClose={() => setEditorVisible(false)}
        onCopy={handleCopyEdits}
        onSave={handleEditorSave}
      />
    </View>
  );
};

/** An original unavailable in this draft. */
const isMissingMedia = (file: PhotoFile) => file.availability === 'missing' || file.missing === true;

const explainMissingPhoto = () => Alert.alert(
  'Photo missing',
  'This photo was never backed up to the cloud, so it could not be restored. Retake it or add it from the gallery, and remove this marker with × before submitting. The report can\'t be submitted while a photo is missing.'
);

function MissingPhotoThumb() {
  return (
    <View style={[styles.imageThumb, styles.missingThumb]}>
      <Feather name="alert-triangle" size={20} color="#B45309" />
      <Text style={styles.missingThumbText}>Missing</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  // Arrival Photos panel (2026-11-04): violet marks arrival photos, as on the
  // Lot Listing switch and the website.
  arrivalPanel: {
    margin: 12,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: '#C4B5FD',
    backgroundColor: '#F5F3FF',
    gap: 8,
  },
  arrivalHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  arrivalTitle: { fontSize: 16, fontWeight: '800', color: '#4C1D95' },
  arrivalCount: { marginLeft: 'auto', fontSize: 13, fontWeight: '700', color: '#6D28D9' },
  arrivalHelp: { fontSize: 12, lineHeight: 18, color: '#5B21B6' },
  arrivalModeHint: { fontSize: 12, fontWeight: '700', color: '#B45309' },
  arrivalCameraBtnDisabled: { opacity: 0.45, elevation: 0, shadowOpacity: 0 },
  arrivalUploadText: { flexShrink: 1 },
  container: {
    flex: 1,
    backgroundColor: '#F3F4F6',
  },
  embeddedContainer: { flex: 0 },
  embeddedContent: { paddingBottom: 24 },
  openCameraBtn: {
    backgroundColor: '#F43F5E',
    margin: 12,
    marginBottom: 0,
    padding: 12,
    borderRadius: 12,
    alignItems: 'center',
    shadowColor: '#F43F5E',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.4,
    shadowRadius: 14,
    elevation: 10,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  openCameraBtnText: {
    color: '#fff',
    fontSize: 17,
    fontWeight: '800',
    marginTop: 4,
    letterSpacing: -0.3,
  },
  openCameraBtnSubtext: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    marginTop: 2,
    fontWeight: '500',
  },
  // A plain section title on the page, not a full-width bar (2026-10-26).
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 16,
    paddingBottom: 4,
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '800',
    color: '#1F2937',
    letterSpacing: -0.3,
  },
  addLotBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563EB',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
  },
  addLotBtnText: {
    color: '#fff',
    fontWeight: '700',
    marginLeft: 6,
    fontSize: 13,
  },
  lotsList: {
    flex: 1,
  },
  lotsListContent: {
    padding: 12,
    paddingBottom: 100,
  },
  lotCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    marginBottom: 10,
    borderWidth: 1.5,
    borderColor: 'rgba(0, 0, 0, 0.04)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },
  lotCardActive: {
    borderColor: '#2563EB',
    shadowColor: '#2563EB',
    shadowOpacity: 0.2,
  },
  lotHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    minHeight: 72,
  },
  lotHeaderLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  lotNumber: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#F3F4F6',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
    borderWidth: 2,
    borderColor: '#E5E7EB',
  },
  lotNumberActive: {
    backgroundColor: '#2563EB',
    borderColor: '#2563EB',
  },
  lotNumberText: {
    fontSize: 16,
    fontWeight: '800',
    color: '#6B7280',
  },
  lotNumberTextActive: {
    color: '#fff',
  },
  lotTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: '#1F2937',
    letterSpacing: -0.3,
  },
  lotTitleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  lotTag: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1D4ED8',
    backgroundColor: '#DBEAFE',
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: 'hidden',
  },
  lotSubtitle: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 3,
    fontWeight: '500',
  },
  lotHeaderRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  deleteBtn: {
    padding: 8,
    marginRight: 4,
  },
  lotContent: {
    padding: 14,
    paddingTop: 0,
    borderTopWidth: 1,
    borderTopColor: '#F3F4F6',
  },
  modeLabel: {
    fontSize: 14,
    fontWeight: '600',
    color: '#374151',
    marginBottom: 10,
    marginTop: 8,
  },
  modeGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  // Flat tiles: on Android a shadow under the selected tile's see-through tint
  // drew a grey box with an unfilled inner rectangle.
  modeBtn: {
    flex: 1,
    alignItems: 'center',
    padding: 10,
    backgroundColor: '#F9FAFB',
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#E5E7EB',
  },
  modeBtnLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#374151',
    marginTop: 4,
  },
  modeBtnDesc: {
    fontSize: 9,
    color: '#9CA3AF',
    marginTop: 1,
    textAlign: 'center',
    fontWeight: '500',
  },
  bundleGuidance: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#BAE6FD',
    borderRadius: 10,
    backgroundColor: '#F0F9FF',
  },
  bundleGuidanceText: {
    flex: 1,
    color: '#0C4A6E',
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '500',
  },
  imageActions: {
    flexDirection: 'row',
    marginTop: 16,
    gap: 10,
  },
  actionBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    borderRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 6,
  },
  cameraBtn: {
    backgroundColor: '#2563EB',
    shadowColor: '#2563EB',
  },
  // Camera is the main action; Gallery is outlined beside it.
  galleryBtn: {
    backgroundColor: '#fff',
    borderWidth: 1.5,
    borderColor: '#8B5CF6',
    shadowOpacity: 0,
    elevation: 0,
  },
  galleryBtnText: {
    color: '#7C3AED',
  },
  actionBtnText: {
    color: '#fff',
    fontWeight: '600',
    marginLeft: 8,
  },
  videoAttachment: {
    marginTop: 12,
    paddingLeft: 12,
    paddingVertical: 8,
    paddingRight: 4,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    backgroundColor: '#F9FAFB',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  videoDetails: { flex: 1, minWidth: 0 },
  videoName: { color: '#111827', fontSize: 13, fontWeight: '600' },
  videoNote: { color: '#4B5563', fontSize: 12, marginTop: 3 },
  videoRemove: { minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  imageGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 16,
    gap: 8,
  },
  imageItem: {
    width: '31%',
    aspectRatio: 1,
    borderRadius: 8,
    overflow: 'hidden',
    position: 'relative',
  },
  imageThumb: {
    width: '100%',
    height: '100%',
  },
  missingThumb: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#F59E0B',
    borderStyle: 'dashed',
    borderRadius: 8,
  },
  missingThumbText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#92400E',
  },
  coverBadge: {
    position: 'absolute',
    top: 4,
    left: 4,
    backgroundColor: '#F59E0B',
    borderRadius: 10,
    padding: 4,
  },
  editedBadge: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(37, 99, 235, 0.92)',
    borderRadius: 10,
    padding: 4,
  },
  imageOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    justifyContent: 'space-between',
    padding: 4,
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  imageBtn: {
    padding: 4,
  },
  imageBtnDelete: {
    backgroundColor: 'rgba(239, 68, 68, 0.8)',
    borderRadius: 4,
  },
  emptyState: {
    alignItems: 'center',
    padding: 24,
    marginTop: 8,
  },
  emptyText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#6B7280',
    marginTop: 12,
  },
  emptySubtext: {
    fontSize: 13,
    color: '#9CA3AF',
    marginTop: 4,
  },
  noLotsState: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 40,
    marginTop: 60,
  },
  noLotsTitle: {
    fontSize: 20,
    fontWeight: 'bold',
    color: '#374151',
    marginTop: 16,
  },
  noLotsText: {
    fontSize: 14,
    color: '#6B7280',
    textAlign: 'center',
    marginTop: 8,
    marginBottom: 24,
  },
  createFirstBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563EB',
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 10,
  },
  createFirstBtnText: {
    color: '#fff',
    fontWeight: 'bold',
    marginLeft: 8,
  },
  summary: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#fff',
    padding: 14,
    borderTopWidth: 1,
    borderTopColor: '#E5E7EB',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 4,
  },
  summaryItem: {
    alignItems: 'center',
    paddingHorizontal: 28,
  },
  summaryValue: {
    fontSize: 22,
    fontWeight: '800',
    color: '#2563EB',
  },
  summaryLabel: {
    fontSize: 11,
    color: '#6B7280',
    marginTop: 2,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  summaryDivider: {
    width: 1,
    height: 30,
    backgroundColor: '#E5E7EB',
  },
  // Full-Screen Image Viewer
  viewerContainer: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.95)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewerTopBar: {
    position: 'absolute',
    top: 50,
    left: 16,
    right: 16,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    zIndex: 20,
  },
  viewerCloseBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewerDeleteBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: 'rgba(239, 68, 68, 0.2)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  viewerEditBtn: {
    minWidth: 88,
    height: 44,
    paddingHorizontal: 14,
    borderRadius: 22,
    backgroundColor: 'rgba(37, 99, 235, 0.3)',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  viewerEditBtnText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  viewerEditStatus: {
    position: 'absolute',
    top: 108,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: 'rgba(15, 23, 42, 0.78)',
    zIndex: 15,
  },
  viewerEditStatusText: {
    color: '#F8FAFC',
    fontSize: 12,
    fontWeight: '700',
  },
  viewerNavBtn: {
    position: 'absolute',
    top: '50%',
    width: 50,
    height: 50,
    borderRadius: 25,
    marginTop: -25,
    backgroundColor: 'rgba(255, 255, 255, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 10,
  },
  viewerNavLeft: {
    left: 16,
  },
  viewerNavRight: {
    right: 16,
  },
  viewerNavBtnDisabled: {
    opacity: 0.35,
  },
  viewerCounter: {
    alignItems: 'center',
  },
  viewerCounterText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
  viewerImageFrame: {
    width: '100%',
    height: '70%',
  },
  viewerImage: {
    width: '100%',
    height: '100%',
  },
  viewerLoading: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewerInfoBar: {
    position: 'absolute',
    bottom: 40,
    left: 20,
    right: 20,
    flexDirection: 'row',
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
    borderRadius: 16,
    padding: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  viewerInfoItem: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
  },
  viewerInfoLabel: {
    fontSize: 11,
    color: 'rgba(255, 255, 255, 0.6)',
    fontWeight: '500',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  viewerInfoValue: {
    fontSize: 15,
    color: '#fff',
    fontWeight: '700',
  },
  viewerInfoDivider: {
    width: 1,
    height: 36,
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    marginHorizontal: 16,
  },
});

export default LotManager;
