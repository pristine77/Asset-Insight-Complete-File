import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  FlatList,
  TextInput,
  TouchableOpacity,
  Modal,
  Alert,
  ActivityIndicator,
  AppState,
  KeyboardAvoidingView,
  Platform,
  Image,
  useWindowDimensions,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import DatePickerButton, { isoDate, parseDate } from './DatePickerButton';
import { TEXT_BOX_BORDER, textBoxDepth } from './textBoxStyle';
import { useAuth } from '../../context/AuthContext';
import salvageService, { SALVAGE_NOT_INSPECTED, SalvageDetails, SalvageAssessmentInputs, type SalvagePhoto } from '../../services/salvageService';
import { SALVAGE_IMAGE_LIMIT, remainingImageSlots } from '../../services/reportUploadPolicy';
import { getAuthOperationEpoch } from '../../services/authSessionOperation';
import { pollAcceptedReport } from '../../services/reportProgressPolling';
import { salvageDisplayText } from '../../utils/salvageDisplayText';
import type { AuctioneerSalvageSetup } from '../../services/auctioneerService';
import {
  canSaveSalvageDrafts, keepSalvagePhotos, newSalvageDraftId, removeSalvageDraft, saveSalvageDraft,
  type OpenedSalvageDraft, type SalvageDraftForm,
} from '../../services/salvageDraftStore';
import OfflineCaptureStore from '../../services/offlineCaptureStore';
import { auctioneerSalvagePrefill, SALVAGE_MAX_ADDITIONAL_UNITS } from './auctioneerSalvagePrefill';
import CameraCapture, { type MixedLot } from './CameraCapture';

interface SalvageFormSheetProps {
  visible: boolean;
  onClose: () => void;
  onSuccess?: (reportId?: string) => void;
  /**
   * An Appraisal from Incoming claimed as a Salvage report (owner
   * 2026-12-19): the form starts with the contract's details and the report
   * is made for that work item.
   */
  auctioneer?: AuctioneerSalvageSetup;
  /** A form saved on this phone, opened again. Read once: mount a new form for another one. */
  savedDraft?: OpenedSalvageDraft | null;
}

type FeatherName = React.ComponentProps<typeof Feather>['name'];

/*
   Layout (owner 2026-12-04, "improve this form UI"): on a phone every field
   takes the full width, so a label never wraps and pushes its box out of line
   with its neighbour; paired fields sit side by side only on wide screens
   (the Asset form's rule). Required fields carry a red mark, optional ones say
   so, and every date opens the device calendar instead of a typed YYYY-MM-DD.
*/
const SectionTitle = ({ icon, title }: { icon: FeatherName; title: string }) => (
  <View style={styles.sectionHeader}>
    <View style={styles.sectionIcon}>
      <Feather name={icon} size={16} color="#DC2626" />
    </View>
    <Text style={styles.sectionTitle}>{title}</Text>
  </View>
);

/*
  Every box carries one mark (owner 2026-12-19: "Yes, mark every box"), as on
  the website: a red * for a box the report needs, "Recommended" (amber while
  empty, grey once filled) or "Optional". Nothing on a new form is filled by
  the software yet, so no box here carries the website's Software tag.
*/
const FieldLabel = ({ label, required, optional, recommended, empty }: { label: string; required?: boolean; optional?: boolean; recommended?: boolean; empty?: boolean }) => (
  <Text style={styles.fieldLabel}>
    {label}
    {required ? <Text style={styles.requiredMark}> *</Text> : null}
    {recommended ? <Text testID={empty ? 'salvage-recommended-empty' : undefined} style={empty ? styles.recommendedMark : styles.recommendedDoneMark}> · Recommended</Text>
      : optional ? <Text style={styles.optionalMark}> · Optional</Text> : null}
  </Text>
);

/*
  The boxes a good report needs (owner 2026-12-19: "mark the textbox that is
  needed to produce a good report so user knows to complete it? Dont make it a
  blocker if not filler"): the market province and city, the type of loss and
  the damage seen find the right comparable sales and describe the loss. Each
  says "Recommended", in amber while empty, and never stops the upload.
*/
const RECOMMENDED_KEYS = new Set<string>(['province', 'market', 'lossType', 'damageDescription']);
const wantsValue = (value: unknown) => !String(value ?? '').trim();

/** Whether a unit was inspected (owner 2026-12-23): a stolen unit is appraised from the insured's photos. */
const InspectionChoice = ({ unit, stolen, disabled, onChange }: { unit?: string; stolen: boolean; disabled: boolean; onChange: (stolen: boolean) => void }) => (
  <View style={styles.fieldContainer}>
    <FieldLabel label="Inspection" optional />
    <View style={styles.languageRow}>
      {([[false, 'Inspected'], [true, 'Not inspected (stolen)']] as const).map(([value, label]) => (
        <TouchableOpacity
          key={label}
          style={[styles.langButton, stolen === value && styles.langButtonActive]}
          accessibilityRole="radio"
          accessibilityState={{ checked: stolen === value, disabled }}
          accessibilityLabel={unit ? `${unit}: ${label}` : label}
          disabled={disabled}
          onPress={() => onChange(value)}>
          <Text style={[styles.langText, styles.choiceText, stolen === value && styles.langTextActive]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
    {stolen ? (
      <Text style={styles.choiceHint}>The report will say this unit was not inspected and call its photos pre-loss photographs. It gets no salvage value or repair estimate.</Text>
    ) : null}
  </View>
);

/** One unit's photos: the buttons that take or add them, and their thumbnails in upload order. */
const UnitPhotos = ({ unit, photos, buttonText, error, full, disabled, onTake, onAdd, onRemove }: {
  unit?: string; photos: SalvagePhoto[]; buttonText: string; error?: string; full: boolean; disabled: boolean;
  onTake: () => void; onAdd: () => void; onRemove: (index: number) => void;
}) => (
  <>
    <TouchableOpacity
      style={[styles.addImageButton, styles.takePhotoButton, full && styles.addImageButtonFull]}
      accessibilityRole="button"
      disabled={disabled || full}
      onPress={onTake}>
      <Feather name="camera" size={24} color="#DC2626" />
      <Text style={styles.addImageText}>{unit ? `Take ${unit} photos` : 'Take photos'}</Text>
    </TouchableOpacity>
    <TouchableOpacity
      style={[styles.addImageButton, error && styles.addImageButtonError, full && styles.addImageButtonFull]}
      accessibilityRole="button"
      disabled={disabled || full}
      onPress={onAdd}>
      <Feather name="image" size={24} color="#DC2626" />
      <Text style={styles.addImageText}>{buttonText}</Text>
    </TouchableOpacity>
    {error ? <Text style={styles.errorText}>{error}</Text> : null}
    {photos.length > 0 && (
      <FlatList
        horizontal
        data={photos}
        keyExtractor={(item, index) => `${index}-${item.uri}`}
        initialNumToRender={6}
        maxToRenderPerBatch={6}
        windowSize={3}
        getItemLayout={(_, index) => ({ index, length: 88, offset: 88 * index })}
        style={styles.imagePreviewScroll}
        renderItem={({ item, index }) => (
          <View style={styles.imagePreviewContainer}>
            <Image source={{ uri: item.uri }} resizeMethod="resize" style={styles.imagePreview} />
            <TouchableOpacity
              style={styles.removeImageButton}
              accessibilityRole="button"
              accessibilityLabel={unit ? `Remove ${unit} photo ${index + 1}` : `Remove photo ${index + 1}`}
              hitSlop={8}
              disabled={disabled}
              onPress={() => onRemove(index)}>
              <Feather name="x" size={14} color="#fff" />
            </TouchableOpacity>
          </View>
        )}
      />
    )}
  </>
);

const DateField = ({
  label,
  value,
  onChange,
  required,
  optional,
  style,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  optional?: boolean;
  style?: object;
}) => (
  <View style={[styles.fieldContainer, style]}>
    <FieldLabel label={label} required={required} optional={optional} />
    <DatePickerButton label={label} value={value} onChange={onChange} />
  </View>
);
const PROVINCES = ['AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'];
const ASSESSMENT_CONTEXT_FIELDS = [
  // Placeholders stay short: a longer one wraps and is cut off in a one-line field on a phone.
  { key: 'province', label: 'Market province / territory', placeholder: 'e.g. ON' },
  { key: 'market', label: 'City / local market', placeholder: 'e.g. Regina' },
  { key: 'effectiveDate', label: 'Effective valuation date', placeholder: 'Valuation date YYYY-MM-DD' },
  { key: 'lossType', label: 'Type / cause of loss', placeholder: 'e.g. Collision, hail, fire' },
  { key: 'documentedBrand', label: 'Documented vehicle brand', placeholder: 'e.g. Salvage, Rebuilt' },
  { key: 'brandProvince', label: 'Brand document province / territory', placeholder: 'e.g. ON' },
] as const;
const initialAssessment = (): Partial<SalvageAssessmentInputs> => ({ province: null, market: null,
  effectiveDate: isoDate(new Date()), lossType: null, documentedBrand: null, brandProvince: null,
  condition: null, damageDescription: null, currency: 'CAD' });

/** A report's units: unit 1 and those after it. */
const MAX_UNITS = SALVAGE_MAX_ADDITIONAL_UNITS + 1;
/**
 * The camera's places, one per unit a report can hold and always the same ones,
 * so its Next button starts another unit as it starts another lot in Lot
 * Listing (owner 2026-12-23). It hands back only what this session took.
 */
const cameraUnits = (): MixedLot[] => Array.from({ length: MAX_UNITS }, (_, index) => (
  { id: `unit-${index + 1}`, mode: 'single_lot', files: [], extraFiles: [], coverIndex: 0 }));
const CAMERA_LABELS = Array.from({ length: MAX_UNITS }, (_, index) => `Unit ${index + 1}`);

/** The units a contract lists; a form without one starts with unit 1 only. */
const contractUnitCount = (setup?: AuctioneerSalvageSetup) => 1 + (auctioneerSalvagePrefill(setup)?.units.length || 0);

/**
 * A form's units: the contract's, then those added with Next in the camera.
 * Photos of a unit the contract no longer lists stay with its last unit, and
 * those past the limit with the last one, never dropped; the note says to check them.
 */
function openedUnits(opened: OpenedSalvageDraft | null, contractUnits: number): { photos: SalvagePhoto[]; stolen: boolean }[] {
  const saved = (opened?.photos || []).map((photos, index) => ({ photos, stolen: opened?.stolen[index] === true }));
  const listed = opened ? contractUnitCount(opened.auctioneer) : 0;
  const into = (units: typeof saved, count: number) => Array.from({ length: count }, (_, index) => ({
    photos: (index === count - 1 ? units.slice(index) : units.slice(index, index + 1)).flatMap((unit) => unit.photos),
    stolen: units[index]?.stolen === true,
  }));
  const units = [...into(saved.slice(0, listed), contractUnits), ...saved.slice(listed)];
  return into(units, Math.min(units.length, MAX_UNITS));
}

const SalvageFormSheet: React.FC<SalvageFormSheetProps> = ({ visible, onClose, onSuccess, auctioneer, savedDraft }) => {
  const { user } = useAuth();
  const [prefill] = useState(() => auctioneerSalvagePrefill(auctioneer));
  const { width, fontScale } = useWindowDimensions();
  // Same rule as the Asset form: side by side only where both labels fit.
  const compactFields = width < 480 || fontScale > 1.3;
  const pairRow = compactFields ? undefined : styles.row;
  const pairStart = compactFields ? undefined : styles.pairStart;
  const pairEnd = compactFields ? undefined : styles.pairEnd;

  // Form fields, as they were left when this is a form saved on this phone.
  const [opened] = useState(savedDraft || null);
  const saved = opened?.form;
  const [reportDate, setReportDate] = useState(saved?.reportDate || isoDate(new Date()));
  const [fileNumber, setFileNumber] = useState(saved?.fileNumber || '');
  const [dateReceived, setDateReceived] = useState(saved?.dateReceived || isoDate(new Date()));
  const [claimNumber, setClaimNumber] = useState(saved?.claimNumber || '');
  const [policyNumber, setPolicyNumber] = useState(saved?.policyNumber || '');
  const [appraiserName, setAppraiserName] = useState(saved?.appraiserName || '');
  const [appraiserPhone, setAppraiserPhone] = useState(saved?.appraiserPhone || '');
  const [appraiserEmail, setAppraiserEmail] = useState(saved?.appraiserEmail || '');
  const [adjusterName, setAdjusterName] = useState(saved?.adjusterName || '');
  const [insuredName, setInsuredName] = useState(saved?.insuredName || '');
  const [companyName, setCompanyName] = useState(saved?.companyName || '');
  const [companyAddress, setCompanyAddress] = useState(saved?.companyAddress || '');
  const [appraiserComments, setAppraiserComments] = useState(saved?.appraiserComments || '');
  const [nextReportDue, setNextReportDue] = useState(saved?.nextReportDue || isoDate(new Date()));
  const [language, setLanguage] = useState<'en' | 'fr' | 'es'>(saved?.language || 'en');
  const [assessmentInputs, setAssessmentInputs] = useState<Partial<SalvageAssessmentInputs>>(() => ({ ...initialAssessment(), ...saved?.assessmentInputs }));

  // One entry per unit, unit 1 first: each has its own photos and inspection
  // choice (owner 2026-12-23), as on the website. The contract's units come
  // first; Next in the camera adds more after them.
  const contractUnits = 1 + (prefill?.units.length || 0);
  const [startUnits] = useState(() => openedUnits(opened, contractUnits));
  const [photos, setPhotos] = useState<SalvagePhoto[][]>(() => startUnits.map((unit) => unit.photos));
  const [stolen, setStolen] = useState<boolean[]>(() => startUnits.map((unit) => unit.stolen));
  const unitCount = photos.length;
  /** An added unit is known only by its photos, so without any it is not part of the report. */
  const leftOut = (index: number) => index >= contractUnits && !photos[index].length;
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const unitsChanged = Boolean(opened?.auctioneer) &&
    JSON.stringify(auctioneerSalvagePrefill(opened?.auctioneer)?.itemLines) !== JSON.stringify(prefill?.itemLines);
  const openedPhotos = opened ? opened.photos.flat().length : 0;
  const photoTotal = photos.reduce((sum, list) => sum + list.length, 0);

  // Submission state
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [uploadProgress, setUploadProgress] = useState(0);
  const [progressPhase, setProgressPhase] = useState<'idle' | 'uploading' | 'processing' | 'done' | 'error'>('idle');
  const submissionRef = useRef(false);
  const pickingRef = useRef(false);
  const [picking, setPicking] = useState(false);
  const formEpoch = useRef(0);
  const stopPollingRef = useRef<(() => void) | null>(null);
  const submissionIdRef = useRef<string | null>(opened?.submissionId || null);
  const acceptedReportIdRef = useRef<string | undefined>(undefined);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // Kept on this phone while it is filled in (owner 2026-12-23, services/salvageDraftStore.ts).
  const [draftId, setDraftId] = useState(() => opened?.id || newSalvageDraftId());
  const [saving, setSaving] = useState(false);
  // The form just uploaded, discarded or saved for later: a late save must not touch it again.
  const closedDraftRef = useRef<string | null>(null);
  // Whose form this is: read when it opens, as the dashboard mounts it early.
  const ownerRef = useRef<string | null>(null);
  if (!visible) ownerRef.current = null;
  else ownerRef.current ||= OfflineCaptureStore.getOwnerId();

  // The app's own camera (owner 2026-12-23), one place per unit.
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraUnit, setCameraUnit] = useState(0);
  const [cameraLots, setCameraLotsState] = useState<MixedLot[]>(cameraUnits);
  const cameraLotsRef = useRef(cameraLots);
  /** Each unit's photos when the camera opened; the camera's own come after them. */
  const photosBeforeCamera = useRef<SalvagePhoto[][] | null>(null);

  // Pre-fill user data
  // Filled once each time the sheet opens: the profile, then an Appraisal's
  // details over it (the report is prepared for its customer). A profile
  // refresh while the sheet is open keeps what the person typed (2026-12-19).
  const filledForOpen = useRef(false);
  const restoredRef = useRef(Boolean(opened));
  useEffect(() => {
    if (!visible) {
      filledForOpen.current = false;
      return;
    }
    if (filledForOpen.current || (!user && !prefill)) return;
    filledForOpen.current = true;
    if (restoredRef.current) return; // A saved form opens as it was left.
    if (user) {
      setAppraiserName((user as any)?.username || '');
      setAppraiserEmail((user as any)?.email || '');
      setCompanyName((user as any)?.companyName || '');
      setCompanyAddress((user as any)?.companyAddress || '');
      setAppraiserPhone((user as any)?.contactPhone || '');
    }
    if (prefill) {
      setFileNumber(prefill.fileNumber);
      if (prefill.dateReceived) setDateReceived(prefill.dateReceived);
      if (prefill.companyName) setCompanyName(prefill.companyName);
      if (prefill.companyAddress) setCompanyAddress(prefill.companyAddress);
    }
  }, [prefill, user, visible]);

  // Dispose polling when the sheet hides as well as on unmount.
  useEffect(() => {
    if (!visible) {
      stopPollingRef.current?.();
      submissionRef.current = false;
      uploadAbortRef.current = null;
      setSubmitting(false);
      setProgressPhase('idle');
    }
    return () => {
      formEpoch.current++;
      stopPollingRef.current?.();
      uploadAbortRef.current?.abort();
    };
  }, [visible]);

  const clearError = (field: string) => {
    setErrors((prev) => {
      const { [field]: _, ...rest } = prev;
      return rest;
    });
  };

  const changeAssessment = (key: keyof SalvageAssessmentInputs, raw: string) => {
    if (submissionRef.current) return;
    const value = raw === '' ? null : raw;
    setAssessmentInputs((previous) => ({ ...previous, [key]: value }));
    clearError('assessment');
  };

  const validateForm = (): boolean => {
    const newErrors: Record<string, string> = {};

    if (!fileNumber.trim()) newErrors.fileNumber = 'Required';
    if (!claimNumber.trim()) newErrors.claimNumber = 'Required';
    if (!policyNumber.trim()) newErrors.policyNumber = 'Required';
    if (!appraiserName.trim()) newErrors.appraiserName = 'Required';
    if (!appraiserPhone.trim()) newErrors.appraiserPhone = 'Required';
    if (!appraiserEmail.trim()) newErrors.appraiserEmail = 'Required';
    if (!adjusterName.trim()) newErrors.adjusterName = 'Required';
    if (!insuredName.trim()) newErrors.insuredName = 'Required';
    if (!companyName.trim()) newErrors.companyName = 'Required';
    if (!companyAddress.trim()) newErrors.companyAddress = 'Required';
    if (!appraiserComments.trim()) newErrors.appraiserComments = 'Required';
    if ([assessmentInputs.province, assessmentInputs.brandProvince].some((province) => province && !PROVINCES.includes(province))) newErrors.assessment = 'Use a valid Canadian province / territory code, or leave it blank.';
    if (assessmentInputs.effectiveDate && (!/^\d{4}-\d{2}-\d{2}$/.test(assessmentInputs.effectiveDate) || !Number.isFinite(Date.parse(assessmentInputs.effectiveDate)) || isoDate(parseDate(assessmentInputs.effectiveDate)) !== assessmentInputs.effectiveDate)) newErrors.assessment = 'Use YYYY-MM-DD for the valuation date, or leave it blank.';
    if (photos[0].length === 0) newErrors.images = unitCount > 1 ? 'Add at least one photo of Unit 1' : 'At least one image required';
    else if (photoTotal > SALVAGE_IMAGE_LIMIT) newErrors.images = `Remove ${photoTotal - SALVAGE_IMAGE_LIMIT} photos: a Salvage report holds ${SALVAGE_IMAGE_LIMIT}.`;

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const pickImages = async (unit: number) => {
    const remaining = remainingImageSlots(photoTotal, SALVAGE_IMAGE_LIMIT);
    if (!remaining || pickingRef.current || submissionRef.current) return;
    const auth = getAuthOperationEpoch();
    const epoch = formEpoch.current;
    const active = () => epoch === formEpoch.current && auth === getAuthOperationEpoch();
    pickingRef.current = true;
    setPicking(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        // Return picks in the order they were tapped; the picker numbers them 1, 2, 3.
        orderedSelection: true,
        // Preserve the original, without decoding and recompressing every pick.
        quality: 1,
        // Android's picker can reject a requested batch larger than its own
        // platform maximum. Ask for its default maximum for large batches.
        selectionLimit: Platform.OS === 'android' && remaining > 100 ? 0 : remaining,
      });

      if (!active()) return;
      if (!result.canceled && result.assets?.length) {
        if (result.assets.length > remaining) {
          Alert.alert('Photo limit', `Choose up to ${remaining} more photos. No photos were added.`);
          return;
        }
        const newImages = await keepSalvagePhotos(draftId, result.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.fileName || '',
          type: asset.mimeType || '',
        })));
        if (!active()) return;
        submissionIdRef.current = null; // A different ordered photo set needs a fresh session.
        setPhotos((prev) => prev.map((list, i) => (i === unit ? [...list, ...newImages] : list)));
        if (unit === 0) clearError('images');
      }
    } catch (error) {
      if (active()) Alert.alert('Error', 'Failed to pick images. Try selecting a smaller group.');
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  };

  const removeImage = (unit: number, index: number) => {
    if (pickingRef.current || submissionRef.current) return;
    submissionIdRef.current = null;
    setPhotos((prev) => prev.map((list, i) => (i === unit ? list.filter((_, position) => position !== index) : list)));
  };

  const form = useMemo<SalvageDraftForm>(() => ({
    reportDate, fileNumber, dateReceived, claimNumber, policyNumber, appraiserName, appraiserPhone, appraiserEmail, adjusterName,
    insuredName, companyName, companyAddress, appraiserComments, nextReportDue, language, assessmentInputs,
  }), [reportDate, fileNumber, dateReceived, claimNumber, policyNumber, appraiserName, appraiserPhone, appraiserEmail, adjusterName,
    insuredName, companyName, companyAddress, appraiserComments, nextReportDue, language, assessmentInputs]);

  /** Keep the form on this phone as it is now. */
  const saveDraft = async (list = photosRef.current) => {
    if (closedDraftRef.current === draftId) return;
    if (!ownerRef.current || ownerRef.current !== OfflineCaptureStore.getOwnerId()) throw new Error('The signed-in account changed. Sign in again to save this form.');
    await saveSalvageDraft({ id: draftId, form, photos: list, stolen: list.map((_, index) => stolen[index] === true), submissionId: submissionIdRef.current, ...(auctioneer ? { auctioneer } : {}) });
  };
  const saveDraftRef = useRef(saveDraft);
  saveDraftRef.current = saveDraft;
  const worthKeeping = visible && hasOwnInput();
  const worthKeepingRef = useRef(worthKeeping);
  worthKeepingRef.current = worthKeeping;

  // Saved a moment after each change, and at once when the app is left (a call, another app).
  useEffect(() => {
    if (!worthKeeping || !canSaveSalvageDrafts()) return;
    const timer = setTimeout(() => {
      void saveDraftRef.current().catch((error) => console.warn('[Salvage] The form could not be saved on this phone:', error));
    }, 1000);
    return () => clearTimeout(timer);
  }, [worthKeeping, form, photos, stolen]);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && worthKeepingRef.current && canSaveSalvageDrafts()) void saveDraftRef.current().catch(() => undefined);
    });
    return () => listener.remove();
  }, []);

  const setCameraLots: React.Dispatch<React.SetStateAction<MixedLot[]>> = (change) => {
    cameraLotsRef.current = typeof change === 'function' ? change(cameraLotsRef.current) : change;
    setCameraLotsState(cameraLotsRef.current);
  };

  /**
   * Put the camera's photos after the ones each unit had when it opened, up to
   * the last unit photographed: a unit keeps the number the camera showed.
   * Safe to repeat: a photo is never added twice.
   */
  const addCameraPhotos = (lots: MixedLot[]): SalvagePhoto[][] => {
    const before = photosBeforeCamera.current || photosRef.current;
    const places = cameraUnits().map((place) => lots.find((item) => item.id === place.id));
    const used = places.reduce((last, lot, index) => (lot && lot.files.length + lot.extraFiles.length ? index + 1 : last), 0);
    const next = Array.from({ length: Math.max(before.length, used) }, (_, index) => {
      const list = before[index] || [];
      const lot = places[index];
      const have = new Set(list.map((photo) => photo.uri));
      const taken = lot ? [...lot.files, ...lot.extraFiles].filter((photo) => !have.has(photo.uri)) : [];
      return taken.length ? [...list, ...taken.map(({ uri, name, type }) => ({ uri, name, type }))] : list;
    });
    if (JSON.stringify(next) !== JSON.stringify(photosRef.current)) submissionIdRef.current = null; // A different photo set needs a fresh session.
    photosRef.current = next;
    setPhotos(next);
    if (next[0].length) clearError('images');
    return next;
  };

  const openCamera = async (unit: number) => {
    if (!remainingImageSlots(photoTotal, SALVAGE_IMAGE_LIMIT) || pickingRef.current || submissionRef.current || cameraOpen) return;
    pickingRef.current = true;
    setPicking(true);
    // Saved first: if Android closes the app while the camera is open, this form offers its photos back.
    if (canSaveSalvageDrafts()) await saveDraft().catch(() => undefined);
    photosBeforeCamera.current = photosRef.current;
    setCameraLots(cameraUnits());
    setCameraUnit(unit);
    setCameraOpen(true);
  };

  /** Also called without the camera open, with photos from a session Android interrupted. */
  const keepCameraPhotos = async (lots?: MixedLot[]) => {
    const next = addCameraPhotos(lots || cameraLotsRef.current);
    if (!photosBeforeCamera.current) setCameraLots(cameraUnits());
    if (canSaveSalvageDrafts()) await saveDraft(next);
  };

  const closeCamera = async () => {
    const before = photosBeforeCamera.current;
    const next = addCameraPhotos(cameraLotsRef.current);
    photosBeforeCamera.current = null;
    setCameraLots(cameraUnits());
    setCameraOpen(false);
    try {
      // Android's camera photos already have a permanent place; an iPhone's get one here.
      const kept: SalvagePhoto[][] = [];
      for (const [index, list] of next.entries()) {
        const had = before?.[index]?.length || 0;
        kept.push([...list.slice(0, had), ...await keepSalvagePhotos(draftId, list.slice(had), { copy: true })]);
      }
      if (JSON.stringify(kept) !== JSON.stringify(next)) {
        photosRef.current = kept;
        setPhotos(kept);
      }
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  };

  const startPolling = (id: string) => {
    stopPollingRef.current?.();
    stopPollingRef.current = pollAcceptedReport({
      load: async () => {
        const progress = await salvageService.getProgress(id);
        if (progress.result?.reportId) acceptedReportIdRef.current = progress.result.reportId;
        return progress;
      },
      onDone: () => {
        Alert.alert('Preview ready', 'Review and edit your salvage preview before submitting it to generate report files.');
        finishAcceptedReport();
      },
      onError: (message) => {
        if (acceptedReportIdRef.current) {
          Alert.alert('Preview needs attention', salvageDisplayText(message));
          finishAcceptedReport();
          return;
        }
        submissionRef.current = false;
        setSubmitting(false);
        setProgressPhase('error');
        Alert.alert('Generation failed', salvageDisplayText(message));
      },
      onPending: continueInBackground,
    });
  };

  const handleSubmit = async () => {
    if (submissionRef.current || pickingRef.current) return;
    if (acceptedReportIdRef.current) { finishAcceptedReport(); return; }
    if (!validateForm()) {
      Alert.alert('Not ready to upload', `${photos[0].length ? 'Check the boxes marked in red.' : `Fill the boxes marked in red and add at least one photo${unitCount > 1 ? ' of Unit 1' : ''}.`} To stop here and keep what you entered, tap Save for later.`);
      return;
    }

    submissionRef.current = true;
    setSubmitting(true);
    setProgressPhase('uploading');
    setUploadProgress(0);
    // An Appraisal's report is its work item's one report: the server checks this id against it.
    submissionIdRef.current ||= (prefill && auctioneer?.clientSubmissionId) ||
      `salvage-mobile-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const epoch = formEpoch.current;
    // The submission id is kept with the form, so trying again after the app closes makes no second report.
    if (canSaveSalvageDrafts()) await saveDraft().catch(() => undefined);
    if (formEpoch.current !== epoch) return;

    try {
      const [images] = photos;
      const extraUnits = photos.map((_, index) => index).slice(1).filter((index) => !leftOut(index));
      const details: SalvageDetails = {
        report_date: reportDate,
        file_number: fileNumber,
        date_received: dateReceived,
        claim_number: claimNumber,
        policy_number: policyNumber,
        appraiser_name: appraiserName,
        appraiser_phone: appraiserPhone,
        appraiser_email: appraiserEmail,
        adjuster_name: adjusterName,
        insured_name: insuredName,
        company_name: companyName,
        company_address: companyAddress,
        appraiser_comments: appraiserComments,
        next_report_due: nextReportDue,
        language,
        // The assessment is worked in Canadian dollars, as on the website,
        // whatever currency Auctioneer lists the contract in (2026-12-19).
        currency: 'CAD',
        assessment_inputs: assessmentInputs,
        client_submission_id: submissionIdRef.current,
        ...(stolen[0] ? { inspection_status: SALVAGE_NOT_INSPECTED } : {}),
        ...(prefill && auctioneer
          ? {
              auctioneer_work_item_id: auctioneer.workItemId,
              ...prefill.unit,
            }
          : {}),
        // An added unit has no details yet: the software reads them from its photos, as for unit 1.
        ...(extraUnits.length
          ? { additional_units: extraUnits.map((index) => ({ ...prefill?.units[index - 1], ...(stolen[index] ? { inspection_status: SALVAGE_NOT_INSPECTED } : {}) })) }
          : {}),
      };

      const response = await salvageService.create(details, images, (progress) => {
        if (formEpoch.current === epoch) setUploadProgress(progress);
      }, controller.signal, extraUnits.map((index) => photos[index]));
      if (formEpoch.current !== epoch) return;
      uploadAbortRef.current = null;
      acceptedReportIdRef.current = response.reportId;

      if (response.reportId) {
        finishAcceptedReport();
      } else if (response.jobId) {
        setProgressPhase('processing');
        startPolling(response.jobId);
      } else {
        setProgressPhase('done');
        Alert.alert('Submission accepted', salvageDisplayText(response.message || 'The server accepted your report. Check My Reports for progress.'));
        finishAcceptedReport();
      }
    } catch (error: any) {
      if (formEpoch.current !== epoch) return;
      submissionRef.current = false;
      setSubmitting(false);
      setProgressPhase('error');
      uploadAbortRef.current = null;
      const reason = salvageDisplayText(error?.response?.data?.message || error?.message || 'Unable to confirm upload.');
      // An Appraisal's report always keeps its one submission id, so it never makes a second report (2026-12-19).
      Alert.alert('Upload not confirmed', auctioneer
        ? `${reason} What you entered is kept: tap Upload to try again. If it is refused again, close this form and refresh Incoming to see this Appraisal's report.`
        : `${reason} Your inputs are retained. Check Previews before starting another report. Retrying here reuses the same submission identifier unless you change the photo selection.`);
    }
  };

  const finishAcceptedReport = () => {
    stopPollingRef.current?.();
    const reportId = acceptedReportIdRef.current;
    dropDraft();
    resetForm();
    onClose();
    onSuccess?.(reportId);
  };

  /** The report is on the server, or the person discarded it: nothing stays saved on this phone. */
  const dropDraft = () => {
    closedDraftRef.current = draftId;
    if (canSaveSalvageDrafts()) void removeSalvageDraft(draftId).catch((error) => console.warn('[Salvage] The saved form could not be removed:', error));
  };

  const saveForLater = async () => {
    if (submissionRef.current || pickingRef.current || saving) return;
    setSaving(true);
    try {
      await saveDraft();
    } catch (error: any) {
      setSaving(false);
      Alert.alert('Not saved', `${error?.message || 'This form could not be saved.'} Keep this form open, free some storage on the phone if it is full, and try again.`);
      return;
    }
    setSaving(false);
    closedDraftRef.current = draftId; // The saved copy stands as it is.
    resetForm();
    onClose();
    Alert.alert('Saved on this phone', auctioneer
      ? 'Open this Appraisal again from Incoming, or from Drafts, to add photos and upload it.'
      : 'Open it again from Drafts to add photos and upload it.');
  };

  const continueInBackground = () => {
    Alert.alert('Upload accepted', 'Your preview is being prepared. Find the same report in Previews or My Reports; do not submit another copy.');
    finishAcceptedReport();
  };

  /** True once the person has typed or added something of their own (not the profile's or the contract's details). */
  function hasOwnInput() { return Boolean(opened && restoredRef.current) || photoTotal > 0 || stolen.some(Boolean) ||
    fileNumber.trim() !== (prefill?.fileNumber || '').trim() ||
    [claimNumber, policyNumber, adjusterName, insuredName, appraiserComments].some((value) => value.trim()) ||
    Object.entries(assessmentInputs).some(([key, value]) => key !== 'currency' && key !== 'effectiveDate' && value !== null && value !== undefined && String(value).trim() !== ''); }

  const requestClose = () => {
    if (submissionRef.current || pickingRef.current || saving) return;
    if (!hasOwnInput()) {
      // Opening the camera saves the form first: an empty one is not left in Drafts.
      dropDraft();
      resetForm();
      onClose();
      return;
    }
    // Ask first (2026-12-19); since 2026-12-23 the form can also be kept for later.
    Alert.alert('Save this report for later?', 'It stays on this phone with its photos. Discard removes what you entered; photos in your gallery are not deleted.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => { dropDraft(); resetForm(); onClose(); } },
      { text: 'Save for later', onPress: () => { void saveForLater(); } },
    ]);
  };

  const resetForm = () => {
    // The dashboard keeps this form mounted: the next one starts blank, under its own saved copy.
    restoredRef.current = false;
    setDraftId(newSalvageDraftId());
    setReportDate(isoDate(new Date()));
    setDateReceived(isoDate(new Date()));
    setNextReportDue(isoDate(new Date()));
    setLanguage('en');
    setFileNumber('');
    setClaimNumber('');
    setPolicyNumber('');
    setAdjusterName('');
    setInsuredName('');
    setAppraiserComments('');
    setAssessmentInputs(initialAssessment());
    setPhotos(Array.from({ length: contractUnits }, () => []));
    setStolen([]);
    setProgressPhase('idle');
    setUploadProgress(0);
    submissionRef.current = false;
    setSubmitting(false);
    setErrors({});
    submissionIdRef.current = null;
    acceptedReportIdRef.current = undefined;
  };

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={requestClose}>
      <SafeAreaView style={styles.container} edges={['top', 'bottom']}>
        {/* Header */}
        <View style={styles.header}>
          <TouchableOpacity onPress={requestClose} disabled={submitting} style={styles.closeButton} accessibilityLabel="Close salvage form">
            <Feather name="x" size={24} color="#374151" />
          </TouchableOpacity>
          <Text style={styles.headerTitle}>Salvage Appraisal</Text>
          <View style={styles.headerActions}>
            <View style={styles.headerIcon}>
              <Feather name="truck" size={20} color="#DC2626" />
            </View>
          </View>
        </View>

        {/* Progress Overlay */}
        {(progressPhase === 'uploading' || progressPhase === 'processing') && (
          <View style={styles.progressOverlay}>
            <View style={styles.progressCard}>
              <ActivityIndicator size="large" color="#DC2626" />
              <Text style={styles.progressTitle}>
                {progressPhase === 'uploading' ? 'Uploading...' : 'Processing...'}
              </Text>
              {progressPhase === 'uploading' && (
                <>
                  <View style={styles.progressBarContainer}>
                    <View style={[styles.progressBar, { width: `${uploadProgress}%` }]} />
                  </View>
                  <Text style={styles.progressText}>{uploadProgress}%</Text>
                  <Text style={styles.progressText}>Wait until the upload is accepted. Cancelling stops this device upload, but cannot undo work already accepted by the server.</Text>
                  <TouchableOpacity onPress={() => uploadAbortRef.current?.abort()} style={styles.submitButton} accessibilityRole="button"><Text style={styles.submitButtonText}>Cancel upload</Text></TouchableOpacity>
                </>
              )}
              {progressPhase === 'processing' && (
                <>
                  <Text style={styles.progressText}>Upload accepted. Your editable preview is being prepared. Review it before generating report files.</Text>
                  <TouchableOpacity onPress={continueInBackground} style={styles.submitButton} accessibilityRole="button">
                    <Text style={styles.submitButtonText}>Continue in background</Text>
                  </TouchableOpacity>
                </>
              )}
            </View>
          </View>
        )}

        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.content}>
          <ScrollView
            style={styles.formScroll}
            contentContainerStyle={styles.formContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {opened && restoredRef.current ? (
              <View style={styles.infoNote} testID="salvage-restored-note">
                <Feather name="save" size={16} color="#1E40AF" style={styles.infoNoteIcon} />
                <View style={styles.infoNoteBody}>
                  <Text style={[styles.infoNoteText, styles.infoNoteTitle]}>Your saved form · {new Date(opened.savedAt).toLocaleString()}</Text>
                  <Text style={styles.infoNoteText}>Everything is as you left it, with {openedPhotos} {openedPhotos === 1 ? 'photo' : 'photos'}.</Text>
                  {opened.missingPhotos ? (
                    <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                      {opened.missingPhotos} saved {opened.missingPhotos === 1 ? 'photo is' : 'photos are'} no longer on this phone. Add {opened.missingPhotos === 1 ? 'it' : 'them'} again.
                    </Text>
                  ) : null}
                  {unitsChanged ? (
                    <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                      The contract&apos;s items changed since you saved. Check that each unit has its own photos.
                    </Text>
                  ) : null}
                </View>
              </View>
            ) : null}
            {prefill ? (
              <View style={styles.infoNote} testID="salvage-appraisal-note">
                <Feather name="briefcase" size={16} color="#1E40AF" style={styles.infoNoteIcon} />
                <View style={styles.infoNoteBody}>
                  <Text style={[styles.infoNoteText, styles.infoNoteTitle]}>
                    Appraisal · Contract {prefill.contractNo}
                    {prefill.customerLabel ? ` · ${prefill.customerLabel}` : ''}
                  </Text>
                  {prefill.itemLines.map((line, index) => (
                    <Text key={index} style={styles.infoNoteText}>
                      {prefill.itemLines.length > 1 ? `Unit ${index + 1}: ` : ''}{line}
                    </Text>
                  ))}
                  {prefill.units.length ? (
                    <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                      Each unit has its own place for photos below. A unit without photos is listed in the report without comparable sales.
                    </Text>
                  ) : null}
                  {prefill.currency === 'USD' ? (
                    <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                      Auctioneer 2.0 lists this contract in US dollars; the Salvage assessment is in Canadian dollars.
                    </Text>
                  ) : null}
                  {prefill.itemsNotAdded > 0 ? (
                    <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                      A Salvage report holds 10 units; {prefill.itemsNotAdded} more {prefill.itemsNotAdded === 1 ? 'item was' : 'items were'} not added.
                    </Text>
                  ) : null}
                  <Text style={[styles.infoNoteText, styles.infoNoteGap]}>
                    Details from the contract are filled in below. When the report is approved and released, send it back from Incoming.
                  </Text>
                </View>
              </View>
            ) : null}
            {/* Report Details Section */}
            <View style={styles.section}>
              <SectionTitle icon="file-text" title="Report details" />

              <View style={pairRow}>
                <DateField label="Report date" required value={reportDate} onChange={setReportDate} style={pairStart} />
                <DateField label="Date received" required value={dateReceived} onChange={setDateReceived} style={pairEnd} />
              </View>

              <View style={styles.fieldContainer}>
                <FieldLabel label="File number" required />
                <TextInput
                  style={[styles.input, errors.fileNumber && styles.inputError]}
                  value={fileNumber}
                  onChangeText={(t) => {
                    setFileNumber(t);
                    clearError('fileNumber');
                  }}
                  accessibilityLabel="File number"
                  placeholder="Enter file number"
                  placeholderTextColor="#9CA3AF"
                />
                {errors.fileNumber && <Text style={styles.errorText}>{errors.fileNumber}</Text>}
              </View>

              <View style={pairRow}>
                <View style={[styles.fieldContainer, pairStart]}>
                  <FieldLabel label="Claim number" required />
                  <TextInput
                    style={[styles.input, errors.claimNumber && styles.inputError]}
                    value={claimNumber}
                    onChangeText={(t) => {
                      setClaimNumber(t);
                      clearError('claimNumber');
                    }}
                    accessibilityLabel="Claim number"
                    placeholder="Enter claim number"
                    placeholderTextColor="#9CA3AF"
                  />
                  {errors.claimNumber && <Text style={styles.errorText}>{errors.claimNumber}</Text>}
                </View>
                <View style={[styles.fieldContainer, pairEnd]}>
                  <FieldLabel label="Policy number" required />
                  <TextInput
                    style={[styles.input, errors.policyNumber && styles.inputError]}
                    value={policyNumber}
                    onChangeText={(t) => {
                      setPolicyNumber(t);
                      clearError('policyNumber');
                    }}
                    accessibilityLabel="Policy number"
                    placeholder="Enter policy number"
                    placeholderTextColor="#9CA3AF"
                  />
                  {errors.policyNumber && <Text style={styles.errorText}>{errors.policyNumber}</Text>}
                </View>
              </View>

              {/* The server needs this date to create the report. */}
              <DateField label="Next report due" required value={nextReportDue} onChange={setNextReportDue} />
            </View>

            <View style={styles.section}>
              <SectionTitle icon="map-pin" title="Canadian assessment context" />
              <View style={styles.infoNote}>
                <Feather name="info" size={16} color="#1E40AF" style={styles.infoNoteIcon} />
                <View style={styles.infoNoteBody}>
                  <Text style={styles.infoNoteText}>Vehicle details are read from your uploaded photos. Include clear VIN / serial, engine-label and odometer photos. Review the results and add anything marked “Cannot find from image” in the preview.</Text>
                  <Text style={[styles.infoNoteText, styles.infoNoteGap]}>Enter known market and loss details below. A documented brand must match registration or inspection evidence, not a guess from photos.</Text>
                  <Text style={[styles.infoNoteText, styles.infoNoteGap]}>Boxes marked Recommended make the report stronger. You can upload without them.</Text>
                </View>
              </View>
              {ASSESSMENT_CONTEXT_FIELDS.map((field) => field.key === 'effectiveDate' ? (
                <DateField key={field.key} label={field.label} optional value={String(assessmentInputs.effectiveDate || isoDate(new Date()))}
                  onChange={(value) => changeAssessment('effectiveDate', value)} />
              ) : (
                <View key={field.key} style={styles.fieldContainer}>
                  <FieldLabel label={field.label} optional
                    recommended={RECOMMENDED_KEYS.has(field.key)} empty={wantsValue(assessmentInputs[field.key])} />
                  <TextInput style={styles.input} accessibilityLabel={field.label} placeholder={field.placeholder} placeholderTextColor="#9CA3AF"
                    value={assessmentInputs[field.key] == null ? '' : String(assessmentInputs[field.key])}
                    autoCapitalize={field.key === 'province' || field.key === 'brandProvince' ? 'characters' : 'sentences'}
                    maxLength={field.key === 'province' || field.key === 'brandProvince' ? 2 : 300}
                    onChangeText={(value) => changeAssessment(field.key, field.key === 'province' || field.key === 'brandProvince' ? value.toUpperCase() : value)} />
                </View>
              ))}
              {([
                ['condition', 'Pre-loss condition', 'Condition before the loss, if known'],
                ['damageDescription', 'Observed damage', 'Describe the damage you saw'],
              ] as const).map(([key, label, placeholder]) => (
                <View key={key} style={styles.fieldContainer}>
                  <FieldLabel label={label} optional recommended={RECOMMENDED_KEYS.has(key)} empty={wantsValue(assessmentInputs[key])} />
                  <TextInput style={[styles.input, styles.textArea]} accessibilityLabel={label} placeholder={placeholder} placeholderTextColor="#9CA3AF"
                    multiline numberOfLines={2} maxLength={key === 'condition' ? 4000 : 8000}
                    value={assessmentInputs[key] || ''} onChangeText={(value) => changeAssessment(key, value)} />
                </View>
              ))}
              {errors.assessment ? <Text style={styles.errorText}>{errors.assessment}</Text> : null}
            </View>

            {/* Parties Section */}
            <View style={styles.section}>
              <SectionTitle icon="users" title="Parties" />

              <View style={styles.fieldContainer}>
                <FieldLabel label="Insured name" required />
                <TextInput
                  style={[styles.input, errors.insuredName && styles.inputError]}
                  value={insuredName}
                  onChangeText={(t) => {
                    setInsuredName(t);
                    clearError('insuredName');
                  }}
                  accessibilityLabel="Insured name"
                  placeholder="Enter insured name"
                  placeholderTextColor="#9CA3AF"
                  autoCapitalize="words"
                />
                {errors.insuredName && <Text style={styles.errorText}>{errors.insuredName}</Text>}
              </View>

              <View style={styles.fieldContainer}>
                <FieldLabel label="Adjuster name" required />
                <TextInput
                  style={[styles.input, errors.adjusterName && styles.inputError]}
                  value={adjusterName}
                  onChangeText={(t) => {
                    setAdjusterName(t);
                    clearError('adjusterName');
                  }}
                  accessibilityLabel="Adjuster name"
                  placeholder="Enter adjuster name"
                  placeholderTextColor="#9CA3AF"
                  autoCapitalize="words"
                />
                {errors.adjusterName && <Text style={styles.errorText}>{errors.adjusterName}</Text>}
              </View>
            </View>

            {/* Appraiser Section */}
            <View style={styles.section}>
              <SectionTitle icon="user" title="Appraiser" />

              <View style={styles.fieldContainer}>
                <FieldLabel label="Appraiser name" required />
                <TextInput
                  style={[styles.input, errors.appraiserName && styles.inputError]}
                  value={appraiserName}
                  onChangeText={(t) => {
                    setAppraiserName(t);
                    clearError('appraiserName');
                  }}
                  accessibilityLabel="Appraiser name"
                  placeholder="Enter appraiser name"
                  placeholderTextColor="#9CA3AF"
                  autoCapitalize="words"
                />
                {errors.appraiserName && <Text style={styles.errorText}>{errors.appraiserName}</Text>}
              </View>

              <View style={pairRow}>
                <View style={[styles.fieldContainer, pairStart]}>
                  <FieldLabel label="Phone" required />
                  <TextInput
                    style={[styles.input, errors.appraiserPhone && styles.inputError]}
                    value={appraiserPhone}
                    onChangeText={(t) => {
                      setAppraiserPhone(t);
                      clearError('appraiserPhone');
                    }}
                    accessibilityLabel="Phone"
                    placeholder="Phone"
                    placeholderTextColor="#9CA3AF"
                    keyboardType="phone-pad"
                  />
                  {errors.appraiserPhone && <Text style={styles.errorText}>{errors.appraiserPhone}</Text>}
                </View>
                <View style={[styles.fieldContainer, pairEnd]}>
                  <FieldLabel label="Email" required />
                  <TextInput
                    style={[styles.input, errors.appraiserEmail && styles.inputError]}
                    value={appraiserEmail}
                    onChangeText={(t) => {
                      setAppraiserEmail(t);
                      clearError('appraiserEmail');
                    }}
                    accessibilityLabel="Email"
                    placeholder="Email"
                    placeholderTextColor="#9CA3AF"
                    keyboardType="email-address"
                    autoCapitalize="none"
                  />
                  {errors.appraiserEmail && <Text style={styles.errorText}>{errors.appraiserEmail}</Text>}
                </View>
              </View>

              <View style={styles.fieldContainer}>
                <FieldLabel label="Company name" required />
                <TextInput
                  style={[styles.input, errors.companyName && styles.inputError]}
                  value={companyName}
                  onChangeText={(t) => {
                    setCompanyName(t);
                    clearError('companyName');
                  }}
                  accessibilityLabel="Company name"
                  placeholder="Enter company name"
                  placeholderTextColor="#9CA3AF"
                />
                {errors.companyName && <Text style={styles.errorText}>{errors.companyName}</Text>}
              </View>

              <View style={styles.fieldContainer}>
                <FieldLabel label="Company address" required />
                <TextInput
                  style={[styles.input, styles.textArea, errors.companyAddress && styles.inputError]}
                  value={companyAddress}
                  onChangeText={(t) => {
                    setCompanyAddress(t);
                    clearError('companyAddress');
                  }}
                  accessibilityLabel="Company address"
                  placeholder="Enter company address"
                  placeholderTextColor="#9CA3AF"
                  multiline
                  numberOfLines={2}
                />
                {errors.companyAddress && <Text style={styles.errorText}>{errors.companyAddress}</Text>}
              </View>
            </View>

            {/* Settings Section */}
            <View style={styles.section}>
              <SectionTitle icon="sliders" title="Settings" />

              <View style={pairRow}>
                <View style={[styles.fieldContainer, pairStart]}>
                  <FieldLabel label="Assessment currency" />
                  <View style={styles.currencyContainer}>
                    <TextInput
                      style={[styles.input, styles.currencyInput, styles.inputReadOnly]}
                      value="CAD"
                      accessibilityLabel="Assessment currency"
                      editable={false}
                    />
                  </View>
                </View>
                <View style={[styles.fieldContainer, pairEnd]}>
                  <FieldLabel label="Report language" optional />
                  <View style={styles.languageRow}>
                    {(['en', 'fr', 'es'] as const).map((lang) => (
                      <TouchableOpacity
                        key={lang}
                        style={[styles.langButton, language === lang && styles.langButtonActive]}
                        onPress={() => setLanguage(lang)}>
                        <Text style={[styles.langText, language === lang && styles.langTextActive]}>
                          {lang.toUpperCase()}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </View>
              </View>
            </View>

            {/* Comments Section */}
            <View style={styles.section}>
              <SectionTitle icon="message-square" title="Comments" />

              <View style={styles.fieldContainer}>
                <FieldLabel label="Appraiser comments" required />
                <TextInput
                  style={[styles.input, styles.textAreaLarge, errors.appraiserComments && styles.inputError]}
                  value={appraiserComments}
                  onChangeText={(t) => {
                    setAppraiserComments(t);
                    clearError('appraiserComments');
                  }}
                  accessibilityLabel="Appraiser comments"
                  placeholder="Enter detailed comments about the salvage..."
                  placeholderTextColor="#9CA3AF"
                  multiline
                  numberOfLines={5}
                />
                {errors.appraiserComments && <Text style={styles.errorText}>{errors.appraiserComments}</Text>}
              </View>
            </View>

            {/* Images Section */}
            <View style={styles.section}>
              <SectionTitle icon="camera" title="Photos" />
              <Text style={styles.sectionHint}>Include the VIN / serial plate, engine label and odometer, plus every side of the damage. Add photos in groups if needed, up to 25 MiB each.</Text>
              {unitCount < MAX_UNITS ? <Text style={styles.sectionHint}>More than one unit? Tap Next in the camera to start the next one.</Text> : null}

              {photos.map((list, index) => {
                const unit = unitCount > 1 ? `Unit ${index + 1}` : undefined;
                const name = unit ? prefill?.itemLines[index] : undefined;
                return (
                  <View key={index} testID={`salvage-unit-photos-${index + 1}`} style={unit ? styles.unitPhotos : undefined}>
                    {unit ? <Text style={styles.unitTitle}>{unit}{name ? ` · ${name}` : ''}</Text> : null}
                    {leftOut(index) ? <Text style={styles.sectionHint}>No photos yet, so this unit is left out of the report.</Text> : null}
                    <InspectionChoice unit={unit} stolen={stolen[index] === true} disabled={submitting}
                      onChange={(value) => setStolen((prev) => photos.map((_, i) => (i === index ? value : prev[i] === true)))} />
                    <UnitPhotos unit={unit} photos={list} error={index === 0 ? errors.images : undefined}
                      buttonText={unit ? `Add ${unit} photos (${list.length})` : `Add Images (${list.length}/${SALVAGE_IMAGE_LIMIT})`}
                      full={photoTotal >= SALVAGE_IMAGE_LIMIT} disabled={submitting || picking || saving}
                      onTake={() => { void openCamera(index); }} onAdd={() => pickImages(index)} onRemove={(photo) => removeImage(index, photo)} />
                  </View>
                );
              })}
              {unitCount > 1 ? <Text style={styles.photoTotal}>{photoTotal}/{SALVAGE_IMAGE_LIMIT} photos across all units</Text> : null}
            </View>

            {/* Submit Button */}
            <TouchableOpacity
              style={[styles.submitButton, submitting && styles.submitButtonDisabled]}
              onPress={handleSubmit}
              disabled={submitting || picking || saving}>
              {submitting || picking ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Text style={styles.submitButtonText}>Upload & prepare preview</Text>
                  <Feather name="send" size={18} color="#fff" />
                </>
              )}
            </TouchableOpacity>

            {/* Owner 2026-12-23: the details can be kept before there are any photos. */}
            <TouchableOpacity
              style={[styles.saveButton, (submitting || picking || saving) && styles.submitButtonDisabled]}
              accessibilityRole="button"
              onPress={() => { void saveForLater(); }}
              disabled={submitting || picking || saving}>
              {saving ? <ActivityIndicator size="small" color="#DC2626" /> : <Feather name="save" size={18} color="#DC2626" />}
              <Text style={styles.saveButtonText}>Save for later</Text>
            </TouchableOpacity>
            <Text style={styles.saveHint}>Keeps this form on your phone. You can add photos and upload it another time.</Text>
          </ScrollView>
        </KeyboardAvoidingView>

        <CameraCapture
          captureContext={ownerRef.current ? { ownerId: ownerRef.current, draftId, sessionId: draftId } : undefined}
          manualSubmissionRequired
          visible={cameraOpen}
          lockedStructure
          allowVideo={false}
          sourceLabels={CAMERA_LABELS}
          onClose={() => { void closeCamera(); }}
          lots={cameraLots}
          setLots={setCameraLots}
          activeLotIdx={cameraUnit}
          setActiveLotIdx={setCameraUnit}
          onAutoSave={keepCameraPhotos}
        />
      </SafeAreaView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#fff',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  closeButton: {
    padding: 4,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#1F2937',
    flex: 1,
    textAlign: 'center',
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  content: {
    flex: 1,
  },
  formScroll: {
    flex: 1,
  },
  formContent: {
    padding: 16,
    paddingBottom: 40,
  },
  section: {
    marginBottom: 16,
    backgroundColor: '#F9FAFB',
    borderWidth: 1,
    borderColor: '#F1F2F4',
    borderRadius: 12,
    padding: 16,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 14,
  },
  sectionIcon: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#FEE2E2',
    justifyContent: 'center',
    alignItems: 'center',
  },
  sectionTitle: {
    flex: 1,
    fontSize: 16,
    fontWeight: 'bold',
    color: '#1F2937',
  },
  sectionHint: {
    fontSize: 13,
    lineHeight: 18,
    color: '#6B7280',
    marginTop: -6,
    marginBottom: 12,
  },
  fieldContainer: {
    marginBottom: 14,
  },
  // Bolder labels (owner 2026-12-04: "text box heading more thicker"); the
  // boxes' outline and depth come from textBoxStyle.ts.
  fieldLabel: {
    fontSize: 14,
    fontWeight: '700',
    color: '#1F2937',
    marginBottom: 6,
  },
  requiredMark: {
    color: '#DC2626',
    fontWeight: '700',
  },
  optionalMark: {
    color: '#9CA3AF',
    fontWeight: '400',
  },
  recommendedMark: {
    color: '#B45309',
    fontWeight: '700',
  },
  recommendedDoneMark: {
    color: '#6B7280',
    fontWeight: '600',
  },
  input: {
    ...textBoxDepth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 48,
    fontSize: 15,
    color: '#1F2937',
  },
  inputReadOnly: {
    backgroundColor: '#F3F4F6',
    color: '#6B7280',
  },
  inputError: {
    borderColor: '#EF4444',
  },
  pairStart: {
    flex: 1,
    marginRight: 6,
  },
  pairEnd: {
    flex: 1,
    marginLeft: 6,
  },
  infoNote: {
    flexDirection: 'row',
    backgroundColor: '#EFF6FF',
    borderRadius: 10,
    padding: 12,
    marginBottom: 14,
  },
  infoNoteIcon: {
    marginRight: 8,
    marginTop: 1,
  },
  infoNoteBody: {
    flex: 1,
  },
  infoNoteText: {
    fontSize: 13,
    lineHeight: 18,
    color: '#1E3A8A',
  },
  infoNoteTitle: {
    fontWeight: '700',
    marginBottom: 4,
  },
  infoNoteGap: {
    marginTop: 6,
  },
  textArea: {
    minHeight: 80,
    textAlignVertical: 'top',
  },
  textAreaLarge: {
    minHeight: 120,
    textAlignVertical: 'top',
  },
  errorText: {
    fontSize: 12,
    color: '#EF4444',
    marginTop: 4,
  },
  row: {
    flexDirection: 'row',
  },
  currencyContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  currencyInput: {
    flex: 1,
  },
  currencyLoader: {
    marginLeft: 8,
  },
  languageRow: {
    flexDirection: 'row',
    gap: 8,
  },
  langButton: {
    flex: 1,
    minHeight: 48,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 8,
    backgroundColor: '#fff',
    borderWidth: 1.5,
    borderColor: TEXT_BOX_BORDER,
    alignItems: 'center',
  },
  langButtonActive: {
    backgroundColor: '#DC2626',
    borderColor: '#DC2626',
  },
  langText: {
    fontSize: 14,
    fontWeight: '600',
    color: '#6B7280',
  },
  langTextActive: {
    color: '#fff',
  },
  addImageButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 16,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: '#DC2626',
    borderRadius: 12,
    backgroundColor: '#FEF2F2',
    gap: 8,
  },
  takePhotoButton: {
    borderStyle: 'solid',
    marginBottom: 10,
  },
  addImageButtonError: {
    borderColor: '#EF4444',
  },
  addImageButtonFull: {
    opacity: 0.5,
  },
  addImageText: {
    fontSize: 15,
    fontWeight: '600',
    color: '#DC2626',
  },
  choiceText: {
    textAlign: 'center',
  },
  choiceHint: {
    fontSize: 13,
    lineHeight: 18,
    color: '#6B7280',
    marginTop: 6,
  },
  unitPhotos: {
    marginBottom: 14,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  unitTitle: {
    fontSize: 15,
    fontWeight: '700',
    color: '#1F2937',
    marginBottom: 10,
  },
  photoTotal: {
    fontSize: 13,
    color: '#6B7280',
  },
  imagePreviewScroll: {
    marginTop: 12,
  },
  imagePreviewContainer: {
    marginRight: 8,
    position: 'relative',
  },
  imagePreview: {
    width: 80,
    height: 80,
    borderRadius: 8,
  },
  removeImageButton: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#EF4444',
    justifyContent: 'center',
    alignItems: 'center',
  },
  submitButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#DC2626',
    paddingVertical: 16,
    borderRadius: 12,
    gap: 8,
    marginTop: 8,
  },
  submitButtonDisabled: {
    opacity: 0.6,
  },
  submitButtonText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#fff',
  },
  saveButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: '#DC2626',
    backgroundColor: '#fff',
    gap: 8,
    marginTop: 12,
  },
  saveButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#DC2626',
  },
  saveHint: {
    fontSize: 13,
    lineHeight: 18,
    color: '#6B7280',
    textAlign: 'center',
    marginTop: 8,
  },
  progressOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100,
  },
  progressCard: {
    backgroundColor: '#fff',
    borderRadius: 16,
    padding: 24,
    width: '85%',
    maxWidth: 320,
    alignItems: 'center',
  },
  progressTitle: {
    fontSize: 18,
    fontWeight: 'bold',
    color: '#1F2937',
    marginTop: 16,
    marginBottom: 12,
  },
  progressBarContainer: {
    width: '100%',
    height: 8,
    backgroundColor: '#E5E7EB',
    borderRadius: 4,
    overflow: 'hidden',
  },
  progressBar: {
    height: '100%',
    backgroundColor: '#DC2626',
    borderRadius: 4,
  },
  progressText: {
    fontSize: 14,
    color: '#6B7280',
    marginTop: 8,
    textAlign: 'center',
  },
});

export default SalvageFormSheet;
