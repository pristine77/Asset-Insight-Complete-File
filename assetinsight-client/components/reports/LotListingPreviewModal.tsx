"use client";

import React, { useEffect, useRef, useState } from "react";
import { Save, AlertCircle, Image, RefreshCw, Download, Printer, Upload, Video, CircleCheck } from "lucide-react";
import { toast } from "@/components/ui/toast";
import {
  getLotListingPreview,
  getLotListingSubmittedPreview,
  uploadLotListingPreviewLotImages,
  uploadLotListingPreviewLotVideos,
  removeLotListingPreviewLotVideo,
  isPreviewLotVideoFile,
  PREVIEW_LOT_VIDEO_ACCEPT,
  PREVIEW_LOT_VIDEO_MAX_BYTES,
  PREVIEW_LOT_VIDEO_MAX_FILES,
  submitLotListingForApproval,
  resubmitLotListing,
  type LotListing,
  type LotListingLot,
  type LotListingVideoMutationResponse,
} from "@/services/lotListing";
import { captureAuthSession, isAuthSessionCurrent, type AuthSessionSnapshot } from "@/lib/auth-storage";
import { SAVE_PREVIEW_TITLE } from "@/lib/previewSave";
import { mergeSubmittedPreviewData } from "@/lib/previewSaveMerge";
import { getAssetCategorySpecs, type AssetCategorySpec } from "@/services/assets";
import BottomDrawer from "@/components/BottomDrawer";
import AuctioneerSpecsEditor from "@/components/reports/AuctioneerSpecsEditor";
import FloatingPhotoViewer from "@/components/reports/FloatingPhotoViewer";
import {
  normalizePreviewLocationData,
} from "@/lib/browserLocation";
import { usePreviewLocation } from "@/components/reports/usePreviewLocation";
import { ReportsService } from "@/services/reports";
import {
  applyDamageAnalysisLotPolicy,
  getLotNumberForDamagePolicy,
  isDamageAnalysisEligibleForLot,
} from "@/lib/lotDamagePolicy";
import {
  removeGalleryPhotoEntry,
  removeLotPhotoReference,
} from "@/lib/previewPhotoDeletion";
import {
  applyPrimarySerialEdit,
} from "@/lib/previewSerialNumber";
import { applyPreviewSpecEdit } from "@/lib/previewSpecEdits";
import { getPreviewLotPhotoEntries } from "@/lib/previewLotPhotos";
import { findRepeatedLotNumbers, lotNumberKey, repeatedLotNumbersMessage } from "@/lib/repeatedLotNumbers";
import { ReportDraftService } from "@/services/reportDrafts";
import { useExclusivePreviewMutation } from "@/components/reports/useExclusivePreviewMutation";

import PreviewCurrencyDisplay from "./PreviewCurrencyDisplay";
import { PREVIEW_FIELD_INPUT, PREVIEW_FIELD_LABEL, PreviewSectionNav } from "./PreviewSections";
import { FigureTiles, PreviewCard, PreviewLayout, SectionNav, formatMoney, type NavItem } from "./SalvagePreviewParts";

interface LotListingPreviewModalProps {
  reportId: string;
  isOpen: boolean;
  onClose: () => void;
  onSuccess?: (submittedReport?: any) => void;
  isResubmitMode?: boolean;
  isAssignedApprovalMode?: boolean;
  loadPreviewDataOverride?: (id: string) => Promise<any>;
  updatePreviewDataOverride?: (id: string, previewData: any) => Promise<any>;
  resubmitReportOverride?: (id: string, previewData?: any) => Promise<any>;
  uploadPreviewLotImagesOverride?: (
    id: string,
    lotKey: string | number,
    files: File[],
    previewData?: any,
    onProgress?: (progress: number) => void
  ) => Promise<any>;
  refreshSpecPdfOverride?: (id: string) => Promise<any>;
  draftPreviewId?: string;
}

type LotGalleryEntry = {
  url: string;
  globalIndex: number | null;
  lotIndex: number;
};

type LotGalleryState = {
  entries: LotGalleryEntry[];
  currentIdx: number;
};

const normalizeSpecKey = (value: unknown) =>
  String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const getLotDisplayNumber = (lot: any, index: number) => {
  const candidates = [lot?.lot_number, lot?.lot_id, lot?.lot, lot?.id];
  for (const candidate of candidates) {
    const text = String(candidate ?? "").trim();
    if (text) return text;
  }
  return String(index + 1);
};

const getVideoLotKey = (lot: LotListingLot & { id?: string; _id?: string }, index: number) =>
  String(lot.lot_id || lot.id || lot._id || lot.lot_number || index);

function getLotVideoUrls(lot?: LotListingLot): string[] {
  return Array.isArray(lot?.video_urls)
    ? [...new Set(lot.video_urls.filter((url) => typeof url === "string" && url.trim()).map((url) => url.trim()))]
    : [];
}

const parseEstimatedValue = (value: unknown) => {
  const parsed = Number(String(value ?? "").replace(/[^0-9.-]+/g, ""));
  return Number.isFinite(parsed) ? parsed : 0;
};

const calculateTotalValue = (lots: any[] | undefined | null) =>
  (Array.isArray(lots) ? lots : []).reduce(
    (sum, lot) => sum + parseEstimatedValue(lot?.estimated_value),
    0
  );

export default function LotListingPreviewModal({
  reportId,
  isOpen,
  onClose,
  onSuccess,
  isResubmitMode = false,
  isAssignedApprovalMode = false,
  loadPreviewDataOverride,
  resubmitReportOverride,
  uploadPreviewLotImagesOverride,
  draftPreviewId,
}: LotListingPreviewModalProps) {
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<string>("");
  const [declineReason, setDeclineReason] = useState<string>("");
  const [filesGenerating, setFilesGenerating] = useState(false);
  const [filesRegenerating, setFilesRegenerating] = useState(false);
  const [previewData, setPreviewData] = useState<any>(null);
  const previewDataRef = useRef<any>(null);
  previewDataRef.current = previewData;
  const loadRequestRef = useRef(0);
  const loadedPreviewSession = useRef<AuthSessionSnapshot | null>(null);
  const videoUpload = useRef<AbortController | null>(null);
  const previewContextRef = useRef("");
  previewContextRef.current = JSON.stringify([
    reportId,
    isOpen,
    draftPreviewId || "",
    isAssignedApprovalMode,
    isResubmitMode,
  ]);
  const {
    activeMutation,
    beginMutation,
    finishMutation,
    hasChanges,
    hasEditsSince,
    isMutationLocked,
    setHasChanges,
  } = useExclusivePreviewMutation();
  const [imageUrls, setImageUrls] = useState<string[]>([]);
  const [uploadingLotKey, setUploadingLotKey] = useState<string | null>(null);
  const [uploadingVideoLotKey, setUploadingVideoLotKey] = useState<string | null>(null);
  const [videoUploadProgress, setVideoUploadProgress] = useState<number | null>(null);
  const [removingVideoUrl, setRemovingVideoUrl] = useState<string | null>(null);
  const [previewFiles, setPreviewFiles] = useState<any>(null);
  const [categorySpecs, setCategorySpecs] = useState<AssetCategorySpec[]>([]);
  const [galleryLotImages, setGalleryLotImages] = useState<LotGalleryState | null>(null);
  const {
    isLocationReady,
    locationAttribution,
    locationAttributionUrl,
    locationBusy,
    locationStatus,
    requestCurrentLocation,
    updateLocation,
  } = usePreviewLocation({
    isOpen,
    previewData,
    setPreviewData,
    setHasChanges,
  });
  const effectiveResubmitMode = status
    ? status === "pending_approval" || status === "approved" || status === "error"
    : isResubmitMode;
  const loadLotListingPreview = (id: string) =>
    loadPreviewDataOverride
      ? loadPreviewDataOverride(id)
      : isResubmitMode
        ? getLotListingSubmittedPreview(id)
        : getLotListingPreview(id);
  const editorLocked = activeMutation !== null;

  useEffect(() => {
    if (isOpen && reportId) {
      loadPreviewData();
    }
    return () => {
      loadRequestRef.current += 1;
      videoUpload.current?.abort();
    };
  }, [isOpen, reportId, isResubmitMode]);

  const applyLotListingState = (
    listing: any,
    options: { assumeFilesGenerating?: boolean; assumeFilesRegenerating?: boolean } = {}
  ) => {
    const data = (listing as any)?.data || listing || {};
    if (data.status) setStatus(data.status);
    setDeclineReason(data.decline_reason || "");
    setFilesGenerating(Boolean(data.files_generating ?? options.assumeFilesGenerating));
    setFilesRegenerating(Boolean(data.files_regenerating ?? options.assumeFilesRegenerating));

    const nextPreviewData = data.preview_data || {
      contract_no: data.contract_no,
      sales_date: data.sales_date,
      location: data.location,
      currency: data.currency,
      total_value: data.total_value,
      lots: data.lots || [],
    };
    if (nextPreviewData) {
      setPreviewData(applyDamageAnalysisLotPolicy({
        ...normalizePreviewLocationData(nextPreviewData),
        include_damage_analysis:
          nextPreviewData.include_damage_analysis ?? (data.include_damage_analysis !== false),
        valuation_methods:
          nextPreviewData.valuation_methods ||
          data.valuation_methods ||
          ["FML"],
      }));
    }

    const nextPreviewFiles = data.preview_files || data.files;
    if (nextPreviewFiles) setPreviewFiles(nextPreviewFiles);
    if (Array.isArray(data.imageUrls)) setImageUrls(data.imageUrls);
  };

  const loadPreviewData = async () => {
    setGalleryLotImages(null);
    loadedPreviewSession.current = null;
    const session = captureAuthSession();
    const requestId = loadRequestRef.current + 1;
    loadRequestRef.current = requestId;
    try {
      setLoading(true);
      const [response, categorySpecResponse] = await Promise.all([
        loadLotListingPreview(reportId),
        getAssetCategorySpecs().catch(() => ({ categories: [], specs: [] })),
      ]);
      if (loadRequestRef.current !== requestId || !isAuthSessionCurrent(session)) return;
      loadedPreviewSession.current = session;
      setCategorySpecs(categorySpecResponse.specs || []);
      applyLotListingState(response);
      setHasChanges(false);
    } catch (error: any) {
      if (loadRequestRef.current !== requestId) return;
      toast.error(error.response?.data?.message || "Failed to load preview data");
      onClose();
    } finally {
      if (loadRequestRef.current === requestId) setLoading(false);
    }
  };

  const handleSubmitForApproval = async () => {
    if (isMutationLocked()) return;
    if (!previewData) {
      toast.error("No preview data available");
      return;
    }

    if (locationBusy) {
      toast.info("Wait for the inspection location to finish resolving.");
      return;
    }

    if (!isLocationReady) {
      toast.error(
        "Enter or resolve a readable inspection location before submitting."
      );
      return;
    }

    if (filesGenerating || filesRegenerating) {
      toast.info("This lot listing is already generating files.");
      return;
    }

    const mutation = beginMutation("submit");
    if (!mutation) return;
    const mutationContext = previewContextRef.current;

    try {
      setSubmitting(true);
      let submittedReport: LotListing | undefined;
      const previewForRequest = applyDamageAnalysisLotPolicy(previewData);
      setPreviewData(previewForRequest);

      if (draftPreviewId) {
        const promoted = await ReportDraftService.promotePreview(draftPreviewId, {
          preview_data: previewForRequest,
          submit: true,
        });
        if (previewContextRef.current !== mutationContext) return;
        setFilesGenerating(true);
        submittedReport = {
          ...promoted,
          _id: promoted.reportId,
        } as unknown as LotListing;
        if (!hasEditsSince(mutation)) setHasChanges(false);
        applyLotListingState(promoted, {
          assumeFilesGenerating: true,
          assumeFilesRegenerating: false,
        });
        toast.success(
          "Draft moved to reports. Files are being generated from your saved preview."
        );
      } else if (effectiveResubmitMode) {
        const updated = resubmitReportOverride
          ? await resubmitReportOverride(reportId, previewForRequest)
          : await resubmitLotListing(reportId, { preview_data: previewForRequest });
        if (previewContextRef.current !== mutationContext) return;
        submittedReport = updated;
        if (!hasEditsSince(mutation)) setHasChanges(false);
        applyLotListingState(updated, {
          assumeFilesGenerating: true,
          assumeFilesRegenerating: true,
        });
        toast.success(
          "Lot listing files will be approved and released automatically after generation succeeds."
        );
      } else {
        // Submit the edited snapshot once. Saving first and then submitting the
        // previous React state allowed the second request to restore stale text.
        const submitted = await submitLotListingForApproval(reportId, { preview_data: previewForRequest });
        if (previewContextRef.current !== mutationContext) return;
        submittedReport = submitted;
        if (!hasEditsSince(mutation)) setHasChanges(false);
        applyLotListingState(submitted, {
          assumeFilesGenerating: true,
          assumeFilesRegenerating: false,
        });
        toast.success("Lot listing files are being generated and will be released automatically.");
      }

      if (onSuccess) onSuccess(submittedReport);
      onClose();
    } catch (error: any) {
      if (previewContextRef.current === mutationContext) {
        toast.error(error.response?.data?.message || "Failed to submit lot listing");
      }
    } finally {
      setSubmitting(false);
      finishMutation(mutation);
    }
  };

  const updateField = (field: string, value: any) => {
    setPreviewData((prev: any) => ({ ...prev, [field]: value }));
    setHasChanges(true);
  };

  const updateLot = (index: number, field: string, value: any) => {
    setPreviewData((prev: any) => {
      const newLots = [...(prev.lots || [])];
      const nextLot =
        field === "serial_number"
          ? applyPrimarySerialEdit(newLots[index] || {}, value)
          : { ...newLots[index], [field]: value };
      if (
        field === "lot_number" &&
        !isDamageAnalysisEligibleForLot(getLotNumberForDamagePolicy(nextLot))
      ) {
        nextLot.damage_analysis = "";
      }
      newLots[index] = nextLot;
      return {
        ...prev,
        lots: newLots,
        total_value:
          field === "estimated_value"
            ? calculateTotalValue(newLots)
            : prev.total_value,
      };
    });
    setHasChanges(true);
  };

  const changeLotSpec = (index: number, fieldName: string, value: string, options: { deleted?: boolean; added?: boolean } = {}) => {
    setPreviewData((prev: any) => {
      const newLots = [...(prev?.lots || [])];
      const lot = newLots[index] || {};
      const categoryFields = categorySpecs.find(spec => normalizeSpecKey(spec.childCategory) === normalizeSpecKey(lot.categories))?.fields || [];
      newLots[index] = applyPreviewSpecEdit(lot, fieldName, value, categoryFields, options);
      return { ...prev, lots: newLots, ...(options.added ? { total_value: calculateTotalValue(newLots) } : {}) };
    });
    setHasChanges(true);
  };
  const updateLotSpec = (index: number, fieldName: string, value: string) => changeLotSpec(index, fieldName, value);
  const deleteLotSpec = (index: number, fieldName: string) => changeLotSpec(index, fieldName, '', { deleted: true });
  const addLotSpec = (index: number, fieldName: string, value: string) => changeLotSpec(index, fieldName, value, { added: true });

  const deleteLotImage = (
    lotIndex: number,
    entry: Pick<LotGalleryEntry, "globalIndex" | "url">
  ) => {
    if (isMutationLocked() || filesGenerating || filesRegenerating) return;
    if (!getPreviewLotPhotoEntries(previewDataRef.current?.lots?.[lotIndex], imageUrls)
      .some((photo) => photo.url === entry.url && photo.globalIndex === entry.globalIndex)) return;
    if (
      !window.confirm(
        "Remove this photo from the lot? It will be permanently deleted from storage after you save and generate files. Closing without saving leaves storage unchanged."
      )
    ) {
      return;
    }
    setPreviewData((prev: any) => {
      const next = removeLotPhotoReference(prev, lotIndex, entry) as any;
      return {
        ...next,
        total_value: calculateTotalValue(next?.lots || []),
      };
    });
    setGalleryLotImages((prev) => {
      if (!prev) return prev;
      const next = removeGalleryPhotoEntry(prev.entries, prev.currentIdx, {
        ...entry,
        lotIndex,
      });
      return next.entries.length ? next : null;
    });
    setHasChanges(true);
  };

  const getLotUploadKey = (lot: any, index: number) =>
    String(lot?.lot_id || lot?.id || lot?.lot_number || index);

  const getLotPhotoEntries = (lot: any) =>
    getPreviewLotPhotoEntries(lot, imageUrls);

  const handleUploadLotImages = async (lot: any, index: number, fileList: FileList | null) => {
    if (isMutationLocked()) return;
    if (filesGenerating || filesRegenerating) return;
    const files = Array.from(fileList || []).filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    const mutation = beginMutation("upload");
    if (!mutation) return;
    const mutationContext = previewContextRef.current;
    const lotKey = getLotUploadKey(lot, index);
    setUploadingLotKey(lotKey);
    try {
      const previewForRequest = applyDamageAnalysisLotPolicy(previewData);
      setPreviewData(previewForRequest);
      const response = uploadPreviewLotImagesOverride
        ? await uploadPreviewLotImagesOverride(
            reportId,
            lotKey,
            files,
            previewForRequest
          )
        : await uploadLotListingPreviewLotImages(
            reportId,
            lotKey,
            files,
            previewForRequest
          );
      if (previewContextRef.current !== mutationContext) return;
      if (response.data?.preview_data) {
        const nextPreview = hasEditsSince(mutation)
          ? mergeSubmittedPreviewData(
              response.data.preview_data,
              previewDataRef.current || previewForRequest
            )
          : response.data.preview_data;
        setPreviewData(applyDamageAnalysisLotPolicy(nextPreview));
      }
      if (Array.isArray(response.data?.imageUrls)) {
        setImageUrls(response.data.imageUrls);
      }
      if (response.data?.preview_files) {
        setPreviewFiles(response.data.preview_files);
      }
      setFilesGenerating(Boolean(response.data?.files_generating));
      setFilesRegenerating(Boolean(response.data?.files_regenerating));
      if (!hasEditsSince(mutation)) setHasChanges(false);
      toast.success(
        response.message ||
          (response.files_regeneration_queued
            ? "Images uploaded. Files are regenerating."
            : "Images uploaded.")
      );
    } catch (error: any) {
      if (previewContextRef.current === mutationContext) {
        toast.error(error?.response?.data?.message || "Failed to upload images.");
      }
    } finally {
      setUploadingLotKey(null);
      finishMutation(mutation);
    }
  };

  const canUploadLotVideos = !uploadPreviewLotImagesOverride && !isAssignedApprovalMode;

  const getVideoReceipt = (response: LotListingVideoMutationResponse, index: number, lotKey: string) => {
    const receipt = response?.data;
    const serverLots = receipt?.preview_data?.lots;
    const savedLot = Array.isArray(serverLots) ? serverLots[index] : undefined;
    if (typeof response?.message !== "string" || !savedLot ||
        getVideoLotKey(savedLot, index) !== lotKey || receipt.lotIndex !== index ||
        !Array.isArray(receipt.added) || !Array.isArray(receipt.videoUrls)) {
      throw new Error("The video change could not be confirmed. Reopen the preview to check its status.");
    }
    return { previewData: receipt.preview_data, added: receipt.added, videoUrls: receipt.videoUrls, duplicatesSkipped: receipt.duplicatesSkipped };
  };

  const applyVideoReceipt = (
    response: LotListingVideoMutationResponse,
    mutation: NonNullable<ReturnType<typeof beginMutation>>
  ) => {
    const serverPreview = response.data.preview_data;
    const changedDuringUpload = hasEditsSince(mutation);
    const nextPreview = changedDuringUpload
      ? mergeSubmittedPreviewData(serverPreview, previewDataRef.current)
      : serverPreview;
    if (changedDuringUpload) {
      // Local field edits can still arrive through an in-flight location lookup.
      // Keep the video list from the server's confirmed media mutation.
      nextPreview.lots = nextPreview.lots.map((lot: LotListingLot, index: number) => ({
        ...lot,
        video_urls: serverPreview.lots[index].video_urls,
      }));
      if (Array.isArray(serverPreview.videoUrls)) nextPreview.videoUrls = serverPreview.videoUrls;
    }
    setPreviewData(applyDamageAnalysisLotPolicy(nextPreview));
    if (response.data.preview_files) setPreviewFiles(response.data.preview_files);
    setFilesGenerating(Boolean(response.data.files_generating));
    setFilesRegenerating(Boolean(response.data.files_regenerating));
    if (!changedDuringUpload) setHasChanges(false);
    toast.success(response.message);
  };

  const handleUploadLotVideos = async (lot: LotListingLot, index: number, fileList: FileList | null) => {
    const session = loadedPreviewSession.current;
    if (!canUploadLotVideos || !session || !isAuthSessionCurrent(session) ||
        isMutationLocked() || filesGenerating || filesRegenerating) return;
    const chosen = Array.from(fileList || []);
    const files = chosen.filter(isPreviewLotVideoFile);
    if (files.length < chosen.length) {
      toast.error("Only MP4 or MOV videos can be added to a lot.");
      return;
    }
    if (files.length > PREVIEW_LOT_VIDEO_MAX_FILES) {
      toast.error(`Choose up to ${PREVIEW_LOT_VIDEO_MAX_FILES} videos per upload.`);
      return;
    }
    const tooLarge = files.find((file) => file.size > PREVIEW_LOT_VIDEO_MAX_BYTES);
    if (tooLarge) {
      toast.error(`"${tooLarge.name}" is larger than ${Math.round(PREVIEW_LOT_VIDEO_MAX_BYTES / (1024 * 1024))} MB.`);
      return;
    }
    if (!files.length) return;
    const mutation = beginMutation("upload");
    if (!mutation) return;
    const mutationContext = previewContextRef.current;
    const request = loadRequestRef.current;
    const isCurrent = () => previewContextRef.current === mutationContext &&
      loadRequestRef.current === request && isAuthSessionCurrent(session);
    const lotKey = getVideoLotKey(lot, index);
    const upload = new AbortController();
    videoUpload.current = upload;
    setUploadingVideoLotKey(lotKey);
    setVideoUploadProgress(0);
    try {
      const previewForRequest = applyDamageAnalysisLotPolicy(previewData);
      const response = await uploadLotListingPreviewLotVideos(
        reportId,
        lotKey,
        files,
        previewForRequest,
        (progress) => {
          if (isCurrent()) setVideoUploadProgress(progress);
        },
        session,
        upload.signal,
      );
      if (!isCurrent()) return;
      const receipt = getVideoReceipt(response, index, lotKey);
      const lotUrls = getLotVideoUrls(receipt.previewData.lots[index]);
      const duplicates = receipt.duplicatesSkipped;
      if (typeof duplicates !== "number" || !Number.isInteger(duplicates) || duplicates < 0 ||
          receipt.added.length + duplicates !== files.length ||
          receipt.added.some((entry) => typeof entry !== "object" || !entry ||
            !lotUrls.includes(entry.url) || !receipt.videoUrls.includes(entry.url))) {
        throw new Error("The upload could not be confirmed. Reopen the preview to check its status.");
      }
      applyVideoReceipt(response, mutation);
    } catch (error: any) {
      if (isCurrent()) {
        toast.error(
          error?.response?.status === 413
            ? error?.response?.data?.message ||
                "This video is too large to upload. Try a shorter or smaller MP4."
            : error?.code === "ECONNABORTED" || error?.code === "ETIMEDOUT"
            ? "The video upload timed out. Reopen the preview to check its status before trying again."
            : error?.response?.data?.message || error?.message || "Failed to upload videos."
        );
      }
    } finally {
      videoUpload.current = null;
      setUploadingVideoLotKey(null);
      setVideoUploadProgress(null);
      finishMutation(mutation);
    }
  };

  const handleRemoveLotVideo = async (lot: LotListingLot, index: number, url: string, videoNumber: number) => {
    const session = loadedPreviewSession.current;
    if (!canUploadLotVideos || !session || !isAuthSessionCurrent(session) ||
        isMutationLocked() || filesGenerating || filesRegenerating) return;
    const mutationContext = previewContextRef.current;
    const request = loadRequestRef.current;
    const isCurrent = () => previewContextRef.current === mutationContext &&
      loadRequestRef.current === request && isAuthSessionCurrent(session);
    const lotLabel = getLotDisplayNumber(lot, index);
    if (!window.confirm(`Remove Video ${videoNumber} from lot ${lotLabel}?`) || !isCurrent()) return;
    const mutation = beginMutation("upload");
    if (!mutation) return;
    const lotKey = getVideoLotKey(lot, index);
    setRemovingVideoUrl(url);
    try {
      const previewForRequest = applyDamageAnalysisLotPolicy(previewData);
      const response = await removeLotListingPreviewLotVideo(reportId, lotKey, url, previewForRequest, session);
      if (!isCurrent()) return;
      const receipt = getVideoReceipt(response, index, lotKey);
      if (receipt.added.length !== 1 || receipt.added[0] !== url ||
          getLotVideoUrls(receipt.previewData.lots[index]).includes(url)) {
        throw new Error("The removal could not be confirmed. Reopen the preview to check its status.");
      }
      applyVideoReceipt(response, mutation);
    } catch (error: any) {
      if (isCurrent()) {
        toast.error(error?.response?.data?.message || error?.message || "Failed to remove the video.");
      }
    } finally {
      setRemovingVideoUrl(null);
      finishMutation(mutation);
    }
  };

  const specsByCategory = React.useMemo(
    () =>
      new Map(
        categorySpecs.map((spec) => [
          String(spec.childCategory || "")
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, ""),
          spec,
        ])
      ),
    [categorySpecs]
  );

  const deleteLot = (index: number) => {
    setGalleryLotImages(null);
    setPreviewData((prev: any) => {
      const lots = Array.isArray(prev?.lots) ? [...prev.lots] : [];
      lots.splice(index, 1);
      return { ...prev, lots, total_value: calculateTotalValue(lots) };
    });
    setHasChanges(true);
  };

  const lotsArray: LotListingLot[] = Array.isArray(previewData?.lots) ? previewData.lots : [];
  const lotNumbers = lotsArray.map(getLotDisplayNumber);
  const repeatedLotNumbers = repeatedLotNumbersMessage(lotNumbers);
  const repeatedKeys = new Set(findRepeatedLotNumbers(lotNumbers).map(({ key }) => key));
  const displayedTotalValue = calculateTotalValue(lotsArray);
  const includeDamageAnalysis = previewData?.include_damage_analysis !== false;
  const specPdfUrl = previewFiles?.spec_pdf;
  const crDocxUrl = previewFiles?.cr_docx;

  const handlePrintSpecPdf = () => {
    if (!specPdfUrl) return;
    const printWindow = window.open(specPdfUrl, "_blank", "noopener,noreferrer");
    if (!printWindow) {
      toast.info("Open the CR download, then print from your browser.");
      return;
    }
    window.setTimeout(() => {
      try {
        printWindow.focus();
        printWindow.print();
      } catch {
        // Browser PDF viewers may block programmatic print for cross-origin files.
      }
    }, 1200);
  };

  const handleDownloadSpecPdf = async () => {
    try {
      const { blob, filename } = await ReportsService.downloadCr(reportId);
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename || `lot-listing-cr-${reportId}.pdf`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 500);
      toast.success(`Download started: ${anchor.download}`);
    } catch (error: any) {
      toast.error(error?.response?.data?.message || error?.message || "Unable to download CR.");
    }
  };

  const handleDownloadCrDocx = async () => {
    try {
      const { blob, filename } = await ReportsService.downloadCrDocx(reportId);
      const objectUrl = window.URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl;
      anchor.download = filename || `lot-listing-cr-${reportId}.docx`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 500);
      toast.success(`Download started: ${anchor.download}`);
    } catch (error: any) {
      toast.error(error?.response?.data?.message || error?.message || "Unable to download CR DOCX.");
    }
  };

  const mutationMessage =
    activeMutation === "upload"
      ? uploadingVideoLotKey
        ? "Uploading videos and updating this preview…"
        : removingVideoUrl
          ? "Removing the video and updating this preview…"
          : "Uploading images and updating this preview…"
      : activeMutation === "submit"
          ? effectiveResubmitMode
            ? "Saving changes and queuing regenerated listing files…"
            : "Saving changes and queuing listing files…"
          : "";
  const lockMessage = activeMutation
    ? `${mutationMessage} Keep this page open until it finishes.`
    : "";

  const requestClose = () => {
    if (isMutationLocked()) return;
    if (
      hasChanges &&
      !window.confirm("You have unsaved preview changes. Close without saving them?")
    ) {
      return;
    }
    onClose();
  };

  // Owner, 2026-12-10: the same layout as the Salvage and Asset previews, the
  // section list on the side with what each section still needs.
  const listingDetailsLeft = (String(previewData?.contract_no || "").trim() ? 0 : 1) + (isLocationReady ? 0 : 1);
  const sectionNav: NavItem[] = [
    {
      id: "lot-listing-preview-details",
      number: 1,
      label: "Listing details",
      ...(listingDetailsLeft ? { status: `${listingDetailsLeft} left`, tone: "need" as const } : { status: "✓", tone: "ok" as const }),
    },
    { id: "lot-listing-preview-damages", number: 2, label: "Damages", status: includeDamageAnalysis ? "On" : "Off" },
    {
      id: "lot-listing-preview-lots",
      number: 3,
      label: "Lots",
      ...(repeatedLotNumbers ? { status: "Fix lot #", tone: "need" as const } : { status: String(lotsArray.length) }),
    },
    ...(specPdfUrl ? [{ id: "lot-listing-preview-cr", number: 4, label: "Condition report (CR)" }] : []),
  ];
  const listingCurrency = (previewData?.currency || "CAD").toString().toUpperCase();

  return (
    <BottomDrawer
      open={isOpen}
      onClose={requestClose}
      title="Lot Listing Preview"
      description="Check each section, then Save. Saving rebuilds the listing files from your edits without reading the photos again. Files release automatically after generation succeeds."
      fullscreen
      dismissOnBackdrop={false}
      closeDisabled={activeMutation !== null}
    >
      <div
        className="preview-editor relative min-h-full bg-[var(--app-bg)] text-[var(--app-text)]"
        aria-busy={editorLocked}
      >
      {editorLocked ? (
        <div
          className="sticky top-0 z-[70] mb-3 flex items-center gap-3 border border-[var(--app-info-border)] bg-[var(--app-info-soft)] px-4 py-3 text-sm font-semibold text-[var(--app-text-strong)] shadow-sm"
          role="status"
          aria-live="polite"
        >
          <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-[var(--app-info)]" />
          <span>{lockMessage}</span>
        </div>
      ) : null}
      <div
        inert={editorLocked ? true : undefined}
        className={editorLocked ? "pointer-events-none select-none opacity-60" : undefined}
      >
      {status === "declined" && declineReason && (
        <div className="app-alert app-alert--error mb-4 flex items-start gap-3">
          <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-[var(--app-danger)]" />
          <div>
            <p className="font-semibold text-[var(--app-text-strong)]">Lot Listing Declined</p>
            <p className="mt-1 text-sm text-[var(--app-danger)]">{declineReason}</p>
          </div>
        </div>
      )}

      {status === "error" && (
        <div role="alert" className="app-alert app-alert--error mb-4">
          Generation failed, but your saved preview is available. Review every lot and photo before saving and resubmitting. Missing analysis must be completed before submission.
        </div>
      )}

      {repeatedLotNumbers && (
        <div role="alert" className="app-alert app-alert--warning mb-4">
          {repeatedLotNumbers}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center h-64">
          <div className="animate-spin h-8 w-8 border-4 border-purple-600 border-t-transparent rounded-full"></div>
        </div>
      ) : (
        <>
          <datalist id="lot-listing-auctioneer-categories">
            {categorySpecs.map((spec) => (
              <option key={spec.childCategory} value={spec.childCategory} />
            ))}
          </datalist>
          <div className="space-y-4">
            {/* Owner, 2026-11-27: "anywhere there is a count of Lot, Images,
                you add Video". Each distinct lot video counts once. */}
            <FigureTiles
              figures={[
                { label: "Total Lots", value: String(lotsArray.length) },
                { label: "Images", value: String(imageUrls.length) },
                { label: "Videos", value: String(new Set(lotsArray.flatMap(getLotVideoUrls)).size) },
                {
                  label: "Total Value",
                  value: displayedTotalValue ? formatMoney(displayedTotalValue, listingCurrency) : "Not set",
                  note: "sum of the lot values",
                  accent: true,
                },
                { label: "Currency", value: listingCurrency },
              ]}
            />

            <PreviewLayout nav={<SectionNav items={sectionNav} stickyTop={0} />}>
            <PreviewSectionNav
              label="Report sections"
              className="min-[1101px]:hidden"
              items={sectionNav.map((item) => ({
                id: item.id,
                label: item.label,
                count: item.id === "lot-listing-preview-lots" ? lotsArray.length : undefined,
                attention: item.tone === "need",
              }))}
            />

            <PreviewCard
              id="lot-listing-preview-details"
              number={1}
              title="Listing details"
              description="The contract, and where the inspection took place."
            >
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div>
                  <label htmlFor="lot-listing-preview-contract-no" className={PREVIEW_FIELD_LABEL}>
                    Contract Number <span className="text-[var(--app-danger)]">*</span>
                  </label>
                  <input
                    id="lot-listing-preview-contract-no"
                    type="text"
                    value={previewData?.contract_no || ""}
                    onChange={(e) => updateField("contract_no", e.target.value)}
                    aria-required="true"
                    aria-invalid={!String(previewData?.contract_no || "").trim()}
                    className={PREVIEW_FIELD_INPUT}
                    placeholder="e.g., CTR-2024-001"
                  />
                  {!String(previewData?.contract_no || "").trim() && (
                    <p className="mt-1 flex items-center gap-1 text-xs font-medium text-[var(--app-warning)]">
                      <AlertCircle className="h-3.5 w-3.5" aria-hidden />
                      Required
                    </p>
                  )}
                </div>
                <PreviewCurrencyDisplay currency={previewData?.currency || "CAD"} />
                <div className="sm:col-span-2 lg:col-span-3">
                  <label htmlFor="lot-listing-preview-inspection-location" className={PREVIEW_FIELD_LABEL}>
                    Inspection Location <span className="text-[var(--app-danger)]">*</span>
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      id="lot-listing-preview-inspection-location"
                      type="text"
                      value={previewData?.location || ""}
                      onChange={(event) => updateLocation(event.target.value)}
                      aria-describedby="lot-listing-preview-location-status"
                      aria-invalid={!isLocationReady}
                      className={`min-w-0 flex-1 ${PREVIEW_FIELD_INPUT}`}
                      placeholder="Street address, city, province/state, country"
                    />
                    <button
                      type="button"
                      onClick={requestCurrentLocation}
                      disabled={locationBusy}
                      className="app-button app-button--secondary shrink-0"
                    >
                      {locationBusy ? (
                        <RefreshCw className="h-4 w-4 animate-spin" />
                      ) : null}
                      {locationBusy ? "Resolving location…" : "Use current location"}
                    </button>
                  </div>
                  <p
                    id="lot-listing-preview-location-status"
                    className={`mt-1.5 flex items-center gap-1 text-xs ${
                      isLocationReady
                        ? "text-[var(--app-success)]"
                        : "font-medium text-[var(--app-warning)]"
                    }`}
                    aria-live="polite"
                  >
                    {isLocationReady ? (
                      <CircleCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    ) : (
                      <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                    )}
                    <span>
                      {locationStatus}
                      {locationAttribution ? (
                        <>
                          {" · "}
                          <a
                            href={locationAttributionUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline underline-offset-2"
                          >
                            {locationAttribution}
                          </a>
                        </>
                      ) : null}
                    </span>
                  </p>
                </div>
              </div>
              {/* Same wording as the Asset form: "Bank package — Include all photos in the client report". */}
              <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-panel-alt)] px-4 py-3">
                <div className="min-w-0">
                  <p id="lot-listing-preview-bank-label" className="text-sm font-medium text-[var(--app-text-strong)]">
                    Bank package
                  </p>
                  <p id="lot-listing-preview-bank-hint" className="text-xs text-[var(--app-text-muted)]">
                    Include all photos in the condition report (CR).
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--app-text-muted)]" aria-hidden>
                    {!!previewData?.bank_photos_enabled ? "On" : "Off"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={!!previewData?.bank_photos_enabled}
                    aria-labelledby="lot-listing-preview-bank-label"
                    aria-describedby="lot-listing-preview-bank-hint"
                    onClick={() =>
                      updateField("bank_photos_enabled", !previewData?.bank_photos_enabled)
                    }
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)] focus-visible:ring-offset-2 ${
                      !!previewData?.bank_photos_enabled ? "bg-[var(--app-accent)]" : "bg-[var(--app-border-strong)]"
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                        !!previewData?.bank_photos_enabled ? "translate-x-[22px]" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
              </div>
            </PreviewCard>

            <PreviewCard
              id="lot-listing-preview-damages"
              number={2}
              title="Damages"
              description="Applies to lot numbers up to and including 1000. Lot numbers above 1000 never require Damage Analysis."
            >
              <div className="flex items-center justify-between gap-4 rounded-lg border border-[var(--app-border)] bg-[var(--app-panel-alt)] px-4 py-3">
                <div className="min-w-0">
                  <p id="lot-listing-preview-damages-switch-label" className="text-sm font-medium text-[var(--app-text-strong)]">
                    Damage Analysis
                  </p>
                  <p id="lot-listing-preview-damages-switch-hint" className="text-xs text-[var(--app-text-muted)]">
                    Add each lot's damages to the condition report.
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs font-semibold text-[var(--app-text-muted)]" aria-hidden>
                    {includeDamageAnalysis ? "Included" : "Excluded"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={includeDamageAnalysis}
                    aria-labelledby="lot-listing-preview-damages-switch-label"
                    aria-describedby="lot-listing-preview-damages-switch-hint"
                    onClick={() =>
                      updateField("include_damage_analysis", !includeDamageAnalysis)
                    }
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--app-accent)] focus-visible:ring-offset-2 ${
                      includeDamageAnalysis ? "bg-[var(--app-accent)]" : "bg-[var(--app-border-strong)]"
                    }`}
                  >
                    <span
                      aria-hidden
                      className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                        includeDamageAnalysis ? "translate-x-[22px]" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>
              </div>
            </PreviewCard>

            <PreviewCard
              id="lot-listing-preview-lots"
              number={3}
              title={`Lots (${lotsArray.length})`}
              description="The Title is used as the Description in generated Excel and condition report files."
            >
            {lotsArray.length > 0 ? (
              <div className="space-y-4">
                {lotsArray.map((lot, idx) => {
                  const lotImages = getLotPhotoEntries(lot);
                  const lotUploadKey = getLotUploadKey(lot, idx);
                  const uploadInputId = `lot-listing-preview-upload-${idx}`;
                  const videoInputId = `lot-listing-preview-video-upload-${idx}`;
                  const lotVideos = getLotVideoUrls(lot);
                  const openLotGallery = (startIdx: number) => {
                    setGalleryLotImages({
                      entries: lotImages.map((entry) => ({ ...entry, lotIndex: idx })),
                      currentIdx: startIdx,
                    });
                  };

                  return (
                    <div key={idx} className="overflow-hidden rounded-xl border border-[var(--app-border)] bg-[var(--app-panel-soft)] shadow-sm ">
                      <div className="mb-3 flex items-center justify-between border-t-4 border-purple-500 bg-[var(--app-panel)] px-4 py-4 shadow-sm">
                        <div className="text-sm font-semibold text-[var(--app-text)]">
                          Lot #{getLotDisplayNumber(lot, idx)}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => deleteLot(idx)}
                            className="app-button app-button--danger !min-h-7 !rounded-md !px-2 !py-1 !text-xs"
                          >
                            Delete
                          </button>
                        </div>
                      </div>

                      {/* Lot Images */}
                      <div className="mb-3">
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                          <label className="flex items-center gap-2 text-xs text-[var(--app-text-muted)]">
                            <Image className="h-3.5 w-3.5" />
                            Photos ({lotImages.length})
                          </label>
                          <input
                            id={uploadInputId}
                            type="file"
                            accept="image/*"
                            multiple
                            disabled={
                              activeMutation !== null ||
                              filesGenerating ||
                              filesRegenerating
                            }
                            className="hidden"
                            onChange={(event) => {
                              handleUploadLotImages(lot, idx, event.target.files);
                              event.currentTarget.value = "";
                            }}
                          />
                          <button
                            type="button"
                            disabled={
                              activeMutation !== null ||
                              filesGenerating ||
                              filesRegenerating
                            }
                            onClick={() => document.getElementById(uploadInputId)?.click()}
                            className="app-button app-button--secondary !min-h-7 !rounded-md !px-2.5 !py-1 !text-[11px]"
                          >
                            <Upload className="h-3 w-3" />
                            {uploadingLotKey === lotUploadKey ? "Uploading" : "Upload images"}
                          </button>
                        </div>
                        {lotImages.length > 0 && (
                          <div className="flex gap-2 overflow-x-auto pb-2">
                            {lotImages.slice(0, 10).map(({ url, globalIndex }, imgIdx) => (
                              <div
                                key={imgIdx}
                                className="relative flex-shrink-0 w-16 h-16 rounded-lg overflow-hidden border border-[var(--app-border)] cursor-pointer hover:border-purple-500 transition-all"
                                onClick={() => openLotGallery(imgIdx)}
                              >
                                { }
                                <img src={url} alt={`Photo ${imgIdx + 1}`} className="w-full h-full object-cover" />
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    deleteLotImage(idx, { globalIndex, url });
                                  }}
                                  className="absolute right-0.5 top-0.5 grid h-5 w-5 place-items-center rounded-full bg-red-600 text-[10px] font-black text-white shadow"
                                  aria-label={`Remove photo ${imgIdx + 1}`}
                                >
                                  x
                                </button>
                              </div>
                            ))}
                            {lotImages.length > 10 && (
                              <button
                                type="button"
                                className="flex h-16 w-16 flex-shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--app-border)] bg-[var(--app-panel-alt)] transition-colors hover:border-[var(--app-accent)] hover:bg-[var(--app-accent-soft)] hover:text-[var(--app-accent)]"
                                onClick={() => openLotGallery(10)}
                                aria-label={`Open ${lotImages.length - 10} more photos`}
                              >
                                <span className="text-xs font-semibold text-[var(--app-text-muted)]">+{lotImages.length - 10}</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Lot Videos (2026-11-27): saved like camera clips, so the
                          ZIP, YouTube and Auctioneer link treat them the same. */}
                      {(lotVideos.length > 0 || canUploadLotVideos) && (
                        <div className="mb-3" data-testid={`lot-videos-${idx}`}>
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-xs text-[var(--app-text-muted)]">
                              <Video className="h-3.5 w-3.5" />
                              Videos ({lotVideos.length})
                            </label>
                            {canUploadLotVideos ? (
                              <>
                                <input
                                  id={videoInputId}
                                  type="file"
                                  accept={PREVIEW_LOT_VIDEO_ACCEPT}
                                  multiple
                                  disabled={activeMutation !== null || filesGenerating || filesRegenerating}
                                  className="hidden"
                                  aria-label={`Choose videos for lot ${getLotDisplayNumber(lot, idx)}`}
                                  onChange={(event) => {
                                    void handleUploadLotVideos(lot, idx, event.target.files);
                                    event.currentTarget.value = "";
                                  }}
                                />
                                <button
                                  type="button"
                                  disabled={activeMutation !== null || filesGenerating || filesRegenerating}
                                  onClick={() => document.getElementById(videoInputId)?.click()}
                                  className="app-button app-button--secondary !min-h-7 !rounded-md !px-2.5 !py-1 !text-[11px]"
                                >
                                  <Upload className="h-3 w-3" />
                                  {uploadingVideoLotKey === getVideoLotKey(lot, idx)
                                    ? `Uploading${videoUploadProgress !== null ? ` ${videoUploadProgress}%` : ""}`
                                    : "Upload video"}
                                </button>
                              </>
                            ) : null}
                          </div>
                          {lotVideos.length > 0 ? (
                            <div className="flex gap-2 overflow-x-auto pb-2">
                              {lotVideos.map((url, videoIdx) => (
                                <figure key={url} className="relative m-0 w-40 flex-shrink-0">
                                  <video
                                    src={url}
                                    controls
                                    preload="none"
                                    className="h-24 w-40 rounded-lg border border-[var(--app-border)] bg-black object-contain"
                                    aria-label={`Lot ${getLotDisplayNumber(lot, idx)} video ${videoIdx + 1}`}
                                  />
                                  {canUploadLotVideos ? (
                                    <button
                                      type="button"
                                      onClick={() => void handleRemoveLotVideo(lot, idx, url, videoIdx + 1)}
                                      disabled={activeMutation !== null || filesGenerating || filesRegenerating}
                                      className="absolute right-1 top-1 grid h-6 w-6 place-items-center rounded-full bg-red-600 text-[11px] font-black text-white shadow disabled:opacity-50"
                                      aria-label={`Remove video ${videoIdx + 1} from lot ${getLotDisplayNumber(lot, idx)}`}
                                    >
                                      {removingVideoUrl === url ? "…" : "x"}
                                    </button>
                                  ) : null}
                                  <figcaption className="mt-1 text-[11px] text-[var(--app-text-muted)]">
                                    Video {videoIdx + 1}
                                  </figcaption>
                                </figure>
                              ))}
                            </div>
                          ) : (
                            <p className="text-[11px] text-[var(--app-text-muted)]">
                              MP4 or MOV, up to {Math.round(PREVIEW_LOT_VIDEO_MAX_BYTES / (1024 * 1024))} MB each.
                            </p>
                          )}
                        </div>
                      )}

                      {/* Lot Fields */}
                      <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2">
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Lot #</label>
                          <input
                            type="text"
                            value={String(lot.lot_number ?? getLotDisplayNumber(lot, idx))}
                            onChange={(e) => updateLot(idx, "lot_number", e.target.value)}
                            className={`w-full px-3 py-2 border rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm ${
                              repeatedKeys.has(lotNumberKey(getLotDisplayNumber(lot, idx)))
                                ? "border-[var(--app-warning)] bg-[var(--app-warning-soft)]"
                                : "border-[var(--app-border)]"
                            }`}
                            placeholder={String(idx + 1)}
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Title</label>
                          <input
                            type="text"
                            value={lot.title || ""}
                            onChange={(e) => updateLot(idx, "title", e.target.value)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            placeholder="Lot title"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Est. Value</label>
                          <input
                            type="text"
                            value={lot.estimated_value || ""}
                            onChange={(e) => updateLot(idx, "estimated_value", e.target.value)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            placeholder="0.00"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Category</label>
                          <input
                            type="text"
                            list="lot-listing-auctioneer-categories"
                            value={lot.categories || ""}
                            onChange={(e) => updateLot(idx, "categories", e.target.value)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            placeholder="Category"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Item Condition</label>
                          <input
                            type="text"
                            value={lot.item_condition || ""}
                            onChange={(e) => updateLot(idx, "item_condition", e.target.value)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            placeholder="Excel item condition"
                          />
                        </div>
                        <div className="sm:col-span-2">
                          <AuctioneerSpecsEditor
                            lot={lot}
                            lotIndex={idx}
                            specsByCategory={specsByCategory}
                            onChange={updateLotSpec}
                            onAdd={addLotSpec}
                            onDelete={deleteLotSpec}
                            includeDamageAnalysis={includeDamageAnalysis}
                            damageEligible={isDamageAnalysisEligibleForLot(
                              getLotNumberForDamagePolicy(lot)
                            )}
                            damageAnalysis={lot.damage_analysis}
                            onDamageAnalysisChange={(lotIndex, value) =>
                              updateLot(lotIndex, "damage_analysis", value)
                            }
                            accent="purple"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Serial Number</label>
                          <input
                            type="text"
                            value={lot.serial_number || ""}
                            onChange={(e) => updateLot(idx, "serial_number", e.target.value)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            placeholder="Serial/VIN"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-[var(--app-text-muted)] mb-1">Quantity</label>
                          <input
                            type="number"
                            value={lot.quantity || 1}
                            onChange={(e) => updateLot(idx, "quantity", parseInt(e.target.value) || 1)}
                            className="w-full px-3 py-2 border border-[var(--app-border)] rounded-md focus:ring-2 focus:ring-purple-500 focus:border-transparent text-sm"
                            min={1}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-center py-8 text-[var(--app-text-muted)]">
                No lots in this listing yet.
              </div>
            )}
            </PreviewCard>

            {specPdfUrl && (
              <PreviewCard
                id="lot-listing-preview-cr"
                number={4}
                title="Condition report (CR)"
                description="Print it, or download it as PDF or Word."
              >
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={handlePrintSpecPdf}
                    className="app-button app-button--secondary"
                  >
                    <Printer className="h-4 w-4" />
                    Print
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSpecPdf()}
                    className="app-button app-button--primary"
                  >
                    <Download className="h-4 w-4" />
                    Download CR PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadCrDocx()}
                    className="app-button app-button--secondary"
                    title={crDocxUrl ? "Download editable CR Word file" : "Generate and download editable CR Word file"}
                  >
                    <Download className="h-4 w-4" />
                    Download CR DOCX
                  </button>
                </div>
              </PreviewCard>
            )}
            </PreviewLayout>
          </div>

          {/* Lot photo viewer: a floating window that can be moved, resized,
              minimized and maximized; Left/Right arrows step through photos. */}
          {galleryLotImages !== null && (
            <FloatingPhotoViewer
              title={(() => {
                const lotIndex = galleryLotImages.entries[0]?.lotIndex ?? 0;
                return `Lot #${getLotDisplayNumber(lotsArray[lotIndex], lotIndex)}`;
              })()}
              entries={galleryLotImages.entries.map((entry) => ({
                url: entry.url,
                key: `${entry.globalIndex ?? "url"}-${entry.url}`,
              }))}
              index={galleryLotImages.currentIdx}
              onIndexChange={(currentIdx) =>
                setGalleryLotImages((prev) => (prev ? { ...prev, currentIdx } : null))
              }
              onClose={() => setGalleryLotImages(null)}
              onRemove={(index) => {
                const entry = galleryLotImages.entries[index];
                if (entry) deleteLotImage(entry.lotIndex, entry);
              }}
              removeDisabled={editorLocked || filesGenerating || filesRegenerating}
            />
          )}

          {/* Action Buttons */}
          <div className="sticky bottom-0 z-10 mt-4 flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--app-border)] bg-[var(--app-panel)] pt-3 pb-1">
            <div className="flex items-center gap-2">
              {hasChanges && (
                <span className="text-xs font-medium text-[var(--app-warning)]">Unsaved changes</span>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              <button
                type="button"
                onClick={handleSubmitForApproval}
                disabled={
                  editorLocked ||
                  loading ||
                  locationBusy ||
                  filesGenerating ||
                  filesRegenerating
                }
                className="app-button app-button--primary"
                aria-label="Save preview"
                title={SAVE_PREVIEW_TITLE}
              >
                {submitting ? (
                  <RefreshCw className="h-4 w-4 animate-spin" />
                ) : (
                  <Save className="h-4 w-4" />
                )}
                {submitting
                  ? "Saving..."
                  : filesGenerating || filesRegenerating
                    ? "Generating files..."
                    : "Save"}
              </button>
            </div>
          </div>
        </>
      )}
      </div>
      </div>
    </BottomDrawer>
  );
}
