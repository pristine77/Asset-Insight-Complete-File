import React, { useState, useEffect, useRef } from 'react';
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
import salvageService, { SalvageDetails, SalvageAssessmentInputs } from '../../services/salvageService';
import { SALVAGE_IMAGE_LIMIT, remainingImageSlots } from '../../services/reportUploadPolicy';
import { getAuthOperationEpoch } from '../../services/authSessionOperation';
import { pollAcceptedReport } from '../../services/reportProgressPolling';
import { salvageDisplayText } from '../../utils/salvageDisplayText';

interface SalvageFormSheetProps {
  visible: boolean;
  onClose: () => void;
  onSuccess?: (reportId?: string) => void;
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

const FieldLabel = ({ label, required, optional }: { label: string; required?: boolean; optional?: boolean }) => (
  <Text style={styles.fieldLabel}>
    {label}
    {required ? <Text style={styles.requiredMark}> *</Text> : null}
    {optional ? <Text style={styles.optionalMark}> · Optional</Text> : null}
  </Text>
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

const SalvageFormSheet: React.FC<SalvageFormSheetProps> = ({ visible, onClose, onSuccess }) => {
  const { user } = useAuth();
  const { width, fontScale } = useWindowDimensions();
  // Same rule as the Asset form: side by side only where both labels fit.
  const compactFields = width < 480 || fontScale > 1.3;
  const pairRow = compactFields ? undefined : styles.row;
  const pairStart = compactFields ? undefined : styles.pairStart;
  const pairEnd = compactFields ? undefined : styles.pairEnd;

  // Form fields
  const [reportDate, setReportDate] = useState(isoDate(new Date()));
  const [fileNumber, setFileNumber] = useState('');
  const [dateReceived, setDateReceived] = useState(isoDate(new Date()));
  const [claimNumber, setClaimNumber] = useState('');
  const [policyNumber, setPolicyNumber] = useState('');
  const [appraiserName, setAppraiserName] = useState('');
  const [appraiserPhone, setAppraiserPhone] = useState('');
  const [appraiserEmail, setAppraiserEmail] = useState('');
  const [adjusterName, setAdjusterName] = useState('');
  const [insuredName, setInsuredName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [companyAddress, setCompanyAddress] = useState('');
  const [appraiserComments, setAppraiserComments] = useState('');
  const [nextReportDue, setNextReportDue] = useState(isoDate(new Date()));
  const [language, setLanguage] = useState<'en' | 'fr' | 'es'>('en');
  const [assessmentInputs, setAssessmentInputs] = useState<Partial<SalvageAssessmentInputs>>(initialAssessment);

  // Images state
  const [images, setImages] = useState<Array<{ uri: string; name: string; type: string }>>([]);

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
  const submissionIdRef = useRef<string | null>(null);
  const acceptedReportIdRef = useRef<string | undefined>(undefined);
  const uploadAbortRef = useRef<AbortController | null>(null);

  // Pre-fill user data
  useEffect(() => {
    if (user && visible) {
      setAppraiserName((user as any)?.username || '');
      setAppraiserEmail((user as any)?.email || '');
      setCompanyName((user as any)?.companyName || '');
      setCompanyAddress((user as any)?.companyAddress || '');
      setAppraiserPhone((user as any)?.contactPhone || '');
    }
  }, [user, visible]);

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
    if (images.length === 0) newErrors.images = 'At least one image required';

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const pickImages = async () => {
    const remaining = remainingImageSlots(images.length, SALVAGE_IMAGE_LIMIT);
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
        const newImages = result.assets.map((asset) => ({
          uri: asset.uri,
          name: asset.fileName || '',
          type: asset.mimeType || '',
        }));
        submissionIdRef.current = null; // A different ordered photo set needs a fresh session.
        setImages((prev) => [...prev, ...newImages]);
        clearError('images');
      }
    } catch (error) {
      if (active()) Alert.alert('Error', 'Failed to pick images. Try selecting a smaller group.');
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  };

  const removeImage = (index: number) => {
    if (pickingRef.current || submissionRef.current) return;
    submissionIdRef.current = null;
    setImages((prev) => prev.filter((_, i) => i !== index));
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
      Alert.alert('Error', 'Please fill all required fields');
      return;
    }

    submissionRef.current = true;
    setSubmitting(true);
    setProgressPhase('uploading');
    setUploadProgress(0);
    submissionIdRef.current ||= `salvage-mobile-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    const epoch = formEpoch.current;

    try {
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
        currency: 'CAD',
        assessment_inputs: assessmentInputs,
        client_submission_id: submissionIdRef.current,
      };

      const response = await salvageService.create(details, images, (progress) => {
        if (formEpoch.current === epoch) setUploadProgress(progress);
      }, controller.signal);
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
      Alert.alert('Upload not confirmed', `${salvageDisplayText(error?.response?.data?.message || error?.message || 'Unable to confirm upload.')} Your inputs are retained. Check Previews before starting another report. Retrying here reuses the same submission identifier unless you change the photo selection.`);
    }
  };

  const finishAcceptedReport = () => {
    stopPollingRef.current?.();
    const reportId = acceptedReportIdRef.current;
    resetForm();
    onClose();
    onSuccess?.(reportId);
  };

  const continueInBackground = () => {
    Alert.alert('Upload accepted', 'Your preview is being prepared. Find the same report in Previews or My Reports; do not submit another copy.');
    finishAcceptedReport();
  };

  const requestClose = () => {
    if (submissionRef.current) return;
    onClose();
  };

  const resetForm = () => {
    setFileNumber('');
    setClaimNumber('');
    setPolicyNumber('');
    setAdjusterName('');
    setInsuredName('');
    setAppraiserComments('');
    setAssessmentInputs(initialAssessment());
    setImages([]);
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
                </View>
              </View>
              {ASSESSMENT_CONTEXT_FIELDS.map((field) => field.key === 'effectiveDate' ? (
                <DateField key={field.key} label={field.label} value={String(assessmentInputs.effectiveDate || isoDate(new Date()))}
                  onChange={(value) => changeAssessment('effectiveDate', value)} />
              ) : (
                <View key={field.key} style={styles.fieldContainer}>
                  <FieldLabel label={field.label} optional />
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
                  <FieldLabel label={label} optional />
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
                  <FieldLabel label="Report language" />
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

              <TouchableOpacity
                style={[
                  styles.addImageButton,
                  errors.images && styles.addImageButtonError,
                  images.length >= SALVAGE_IMAGE_LIMIT && styles.addImageButtonFull,
                ]}
                accessibilityRole="button"
                disabled={submitting || picking || images.length >= SALVAGE_IMAGE_LIMIT}
                onPress={pickImages}>
                <Feather name="image" size={24} color="#DC2626" />
                <Text style={styles.addImageText}>Add Images ({images.length}/{SALVAGE_IMAGE_LIMIT})</Text>
              </TouchableOpacity>
              {errors.images && <Text style={styles.errorText}>{errors.images}</Text>}

              {images.length > 0 && (
                <FlatList
                  horizontal
                  data={images}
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
                        accessibilityLabel={`Remove photo ${index + 1}`}
                        hitSlop={8}
                        disabled={picking || submitting}
                        onPress={() => removeImage(index)}>
                        <Feather name="x" size={14} color="#fff" />
                      </TouchableOpacity>
                    </View>
                  )}
                />
              )}
            </View>

            {/* Submit Button */}
            <TouchableOpacity
              style={[styles.submitButton, submitting && styles.submitButtonDisabled]}
              onPress={handleSubmit}
              disabled={submitting || picking}>
              {submitting || picking ? (
                <ActivityIndicator size="small" color="#fff" />
              ) : (
                <>
                  <Text style={styles.submitButtonText}>Upload & prepare preview</Text>
                  <Feather name="send" size={18} color="#fff" />
                </>
              )}
            </TouchableOpacity>
          </ScrollView>
        </KeyboardAvoidingView>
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
