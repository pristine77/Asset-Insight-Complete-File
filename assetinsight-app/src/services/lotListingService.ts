import { captureLotIdentity } from './captureLotIdentity';
import { assertOrdinaryReport } from './arrivalPhotoDraft';
/* eslint-disable @typescript-eslint/no-explicit-any */
import api from "./api";
import { createUploadOperation, cancellableUploadRequest, type UploadOperation } from './uploadCancellation';
import { API_ENDPOINTS } from "../config/api";
import { isRetryableRequestError } from "./connectivityService";
import { restoreImageWatermarkPreference } from "../utils/watermarkPreference";
import {
  uploadReportFilesDirectToR2,
  type DirectUploadFile,
  type DirectUploadProgressCallback,
  type ReportTransferHandoff,
} from "./directR2UploadService";
import type { ReportWorkflowStage } from './assetService';
import { addedLotFields, scheduleAItemLotField } from './scheduleAItemLotField';

export type LotListingMode = 'single_lot' | 'per_item' | 'per_photo';

export interface LotListingDetails {
  capture_id?: string;
  client_submission_id?: string;
  supersedes_client_submission_id?: string;
  auctioneer_work_item_id?: string;
  force_new?: boolean;
  contract_no: string;
  sales_date: string;
  location: string;
  latitude?: number;
  longitude?: number;
  language?: string;
  currency?: string;
  include_damage_analysis?: boolean;
  bank_photos_enabled?: boolean;
  watermark_images?: boolean;
  valuation_methods?: Array<'FML' | 'TKV' | 'OLV' | 'FLV'>;
  mixed_lots?: Array<{
    capture_lot_id?: string;
    capture_lot_number?: string;
    count: number;
    extra_count?: number;
    video_count?: number;
    cover_index?: number;
    mode: LotListingMode;
    source_key?: string;
    // The assigned lot an added lot belongs beside (owner 2026-12-23).
    source_parent_key?: string;
    source_lot_id?: string;
    source_submission_id?: string;
    // owner 2026-10-28: the chosen Schedule A item (its Auctioneer parent lot).
    schedule_a_parent_lot_id?: string;
  }>;
  focus_boxes?: Array<{ imageIndex: number; x: number; y: number; w: number; h: number }>;
  progress_id?: string;
  auctionsoft?: {
    taskId: string;
    contractId: string;
    contractNumber?: string | null;
    destination: 'LottingBoard' | 'OpToDoBoard';
    closeContract: boolean;
    submittedBy?: string;
    seedLots?: any[];
    selectedServicesByLot?: any[];
  };
}

export interface LotFile {
  uri: string;
  name: string;
  type: string;
  size?: number;
  captureOrder?: number;
  originalOrder?: number;
}

export interface LotListingLot {
  lotNumber?: string;
  id: string;
  files: LotFile[];
  extraFiles?: LotFile[];
  videoFile?: LotFile;
  lot_number: string | number;
  mode?: LotListingMode;
  coverIndex?: number;
}

export interface LotListing {
  _id: string;
  contract_no: string;
  sales_date: string;
  location: string;
  imageUrls: string[];
  lots: any[];
  include_damage_analysis?: boolean;
  valuation_methods?: Array<'FML' | 'TKV' | 'OLV' | 'FLV'>;
  status: "processing" | "preview" | "pending_approval" | "approved" | "declined" | "completed" | "error";
  preview_data?: {
    contract_no?: string;
    sales_date?: string;
    location?: string;
    include_damage_analysis?: boolean;
    bank_photos_enabled?: boolean;
    watermark_images?: boolean;
    valuation_methods?: Array<'FML' | 'TKV' | 'OLV' | 'FLV'>;
    lots?: any[];
  };
  preview_files?: {
    spec_pdf?: string;
    cr_docx?: string;
    excel?: string;
    images?: string;
  };
  files?: {
    spec_pdf?: string;
    cr_docx?: string;
    excel?: string;
    images?: string;
  };
  decline_reason?: string;
  release_status?: "pending_release" | "released";
  release_assigned_to?: string | { _id?: string; email?: string; username?: string } | null;
  released_at?: string | null;
  downloadable?: boolean;
  generation_state?: 'queued' | 'processing' | 'ready' | 'error';
  workflow_stage?: ReportWorkflowStage;
  workflow_message?: string;
  workflow_progress_percent?: number;
  generation_progress?: {
    stage?: string;
    progressPercent?: number;
    message?: string;
    currentLot?: number;
    totalLots?: number;
    updatedAt?: string;
  };
  job_status?: 'queued' | 'processing' | 'done' | 'error';
  job_error?: string;
  files_ready?: boolean;
  preview_submitted_at?: string;
  approval_requested_at?: string;
  generation_target_status?: 'preview' | 'pending_approval' | 'approved';
  createdAt: string;
  updatedAt: string;
}

export interface ProgressData {
  id: string;
  phase: string;
  serverProgress01: number;
  steps: Array<{
    key: string;
    label: string;
    startedAt?: string;
    endedAt?: string;
    durationMs?: number;
  }>;
  message?: string;
}

/** Preview video limits; the server enforces the same ones. */
export const PREVIEW_LOT_VIDEO_MAX_BYTES = 500 * 1024 * 1024;
export const PREVIEW_LOT_VIDEO_MAX_FILES = 5;

/** A picked file the preview video upload accepts: MP4 or MOV. */
export function isPreviewLotVideoAsset(asset: {
  type?: string | null;
  mimeType?: string | null;
  fileName?: string | null;
  uri?: string | null;
}): boolean {
  const mime = String(asset.mimeType || '').toLowerCase();
  if (asset.type && asset.type !== 'video') return false;
  if (['video/mp4', 'video/quicktime', 'video/x-m4v'].includes(mime)) return true;
  if (mime && mime !== 'application/octet-stream' && !mime.startsWith('video/')) return false;
  return /\.(mp4|m4v|mov)$/i.test(String(asset.fileName || asset.uri || '').split(/[?#]/)[0]);
}

class LotListingService {
  /**
   * Create a new lot listing with images - uses same AI processing as Asset.
   * options.operation is the caller's upload operation: pausing it
   * (pauseUploadOperation) stops this transfer, direct or multipart, and no
   * other upload.
   */
  async createLotListing(
    details: LotListingDetails,
    lots: LotListingLot[],
    onUploadProgress?: DirectUploadProgressCallback,
    options?: { operation?: UploadOperation; handoff?: ReportTransferHandoff }
  ): Promise<{ jobId: string; message: string; reportId?: string; status?: string; phase?: string; backgroundStaged?: boolean }> {
    assertOrdinaryReport(details);
    const operation = createUploadOperation(options?.operation);
    const mixedLots = lots.map((lot, index) => ({
      ...(!details.auctioneer_work_item_id && !details.auctionsoft ? {
        ...captureLotIdentity(lot, index),
        ...(details.mixed_lots?.[index]?.capture_lot_id ? { capture_lot_id: details.mixed_lots[index].capture_lot_id } : {}),
        ...(details.mixed_lots?.[index]?.capture_lot_number ? { capture_lot_number: details.mixed_lots[index].capture_lot_number } : {}),
      } : {}),
      ...(details.auctioneer_work_item_id ? {
        source_key: details.mixed_lots?.[index]?.source_key,
        source_lot_id: details.mixed_lots?.[index]?.source_lot_id,
        source_submission_id: details.mixed_lots?.[index]?.source_submission_id,
        ...addedLotFields(details.mixed_lots?.[index]),
        // This rebuild would otherwise drop the Schedule A item the appraiser
        // chose (owner 2026-10-28); the server refuses such a lot.
        ...scheduleAItemLotField(details.mixed_lots?.[index]?.schedule_a_parent_lot_id),
      } : {}),
      count: lot.files.length,
      extra_count: lot.extraFiles?.length || 0,
      video_count: lot.videoFile ? 1 : 0,
      cover_index: lot.coverIndex || 0,
      mode: lot.mode || 'single_lot',
    }));
    const directDetails = {
      ...details,
      watermark_images: restoreImageWatermarkPreference(details.watermark_images),
      include_damage_analysis: details.include_damage_analysis !== false,
      valuation_methods: details.valuation_methods?.length ? details.valuation_methods : ['FML'],
      mixed_lots: mixedLots,
    };

    try {
      const files: DirectUploadFile[] = [];
      lots.forEach((lot, lotIndex) => {
        lot.files.forEach((file, imageIndex) => {
          files.push({
            uri: file.uri,
            name: file.name || `lot-${lotIndex + 1}-main-${imageIndex + 1}.jpg`,
            type: file.type || "image/jpeg",
            size: file.size,
            fieldname: "images",
            lotIndex,
            imageIndex,
            captureOrder: file.captureOrder ?? imageIndex,
            originalOrder: file.originalOrder ?? file.captureOrder ?? imageIndex,
            role: "main",
          });
        });
        (lot.extraFiles || []).forEach((file, imageIndex) => {
          files.push({
            uri: file.uri,
            name: file.name || `lot-${lotIndex + 1}-extra-${imageIndex + 1}.jpg`,
            type: file.type || "image/jpeg",
            size: file.size,
            fieldname: "images",
            lotIndex,
            imageIndex,
            captureOrder: file.captureOrder ?? imageIndex,
            originalOrder: file.originalOrder ?? file.captureOrder ?? imageIndex,
            role: "extra",
          });
        });
        if (lot.videoFile) {
          files.push({
            uri: lot.videoFile.uri,
            name: lot.videoFile.name || `lot-${lotIndex + 1}-walkthrough.mp4`,
            type: lot.videoFile.type || 'video/mp4',
            size: lot.videoFile.size,
            fieldname: 'videos',
            lotIndex,
            imageIndex: 0,
            role: 'video',
          });
        }
      });

      const response = await uploadReportFilesDirectToR2({
        endpoint: "/lot-listing",
        details: directDetails,
        files,
        onProgress: onUploadProgress,
        operation,
        handoff: options?.handoff,
      });
      operation.assertActive();
      return response;
    } catch (error: any) {
      operation.assertActive();
      const status = Number(error?.response?.status || 0);
      if (options?.handoff || ![404, 405, 501].includes(status)) throw error;
      console.warn("[LotListingService] Direct upload is unsupported; using legacy multipart upload.");
    }

    const formData = new FormData();

    // Build mixed_lots mapping for AI processing (same format as Asset)

    // Add details as JSON with mixed_lots format
    formData.append(
      "details",
      JSON.stringify(directDetails)
    );

    // Add all images from lots (main files first, then extra files)
    let imageIndex = 0;
    for (const lot of lots) {
      // Add main files
      for (const file of lot.files) {
        const fileObj = {
          uri: file.uri,
          name: file.name || `image-${imageIndex}.jpg`,
          type: file.type || "image/jpeg",
        } as any;
        formData.append("images", fileObj);
        imageIndex++;
      }
      // Add extra files
      for (const file of lot.extraFiles || []) {
        const fileObj = {
          uri: file.uri,
          name: file.name || `extra-${imageIndex}.jpg`,
          type: file.type || "image/jpeg",
        } as any;
        formData.append("images", fileObj);
        imageIndex++;
      }
      if (lot.videoFile) {
        formData.append('videos', {
          uri: lot.videoFile.uri,
          name: lot.videoFile.name || `video-${lot.id}.mp4`,
          type: lot.videoFile.type || 'video/mp4',
        } as any);
      }
    }

    operation.assertActive();
    const response = await cancellableUploadRequest(operation, (signal) => api.post(API_ENDPOINTS.CREATE_LOT_LISTING, formData, {
      signal,
      headers: {
        "Content-Type": "multipart/form-data",
      },
      timeout: 300000, // 5 minutes for large uploads
      onUploadProgress: (progressEvent: any) => {
        if (!operation.isActive()) return;
        if (onUploadProgress && progressEvent.total) {
          const progress = Math.min(
            100,
            Math.round((progressEvent.loaded * 100) / progressEvent.total)
          );
          onUploadProgress(progress);
        }
      },
    }));

    return response.data;
  }

  /**
   * Get all lot listings for current user
   */
  async getLotListings(): Promise<LotListing[]> {
    const response = await api.get(API_ENDPOINTS.GET_LOT_LISTINGS);
    return response.data.data || [];
  }

  /**
   * Get progress for a specific job
   */
  async getProgress(jobId: string): Promise<ProgressData | null> {
    try {
      const response = await api.get(
        `${API_ENDPOINTS.GET_LOT_LISTING_PROGRESS}/${jobId}`
      );
      return response.data;
    } catch (e: any) {
      if (e.response?.status === 404) return null;
      throw e;
    }
  }

  async getPreviewData(reportId: string): Promise<any> {
    const response = await api.get(`${API_ENDPOINTS.GET_LOT_LISTINGS}/${reportId}/preview`);
    return response.data.data;
  }

  async uploadPreviewLotImages(
    reportId: string,
    lotKey: string | number,
    images: Array<{ uri: string; name?: string | null; type?: string | null }>,
    previewData?: any,
    onUploadProgress?: (progress: number) => void
  ): Promise<any> {
    const formData = new FormData();
    images.forEach((image, index) => {
      const uriName = image.uri.split(/[\\/]/).pop() || `preview-image-${index + 1}.jpg`;
      formData.append("images", {
        uri: image.uri,
        name: image.name || uriName,
        type: image.type || "image/jpeg",
      } as any);
    });
    if (previewData) {
      formData.append("preview_data", JSON.stringify(previewData));
    }

    const response = await api.post(
      `${API_ENDPOINTS.GET_LOT_LISTINGS}/${reportId}/preview/lots/${encodeURIComponent(String(lotKey))}/images`,
      formData,
      {
        headers: { "Content-Type": "multipart/form-data" },
        timeout: 300000,
        onUploadProgress: (progressEvent: any) => {
          if (onUploadProgress && progressEvent.total) {
            onUploadProgress(Math.min(100, Math.round((progressEvent.loaded * 100) / progressEvent.total)));
          }
        },
      }
    );
    return response.data;
  }

  /**
   * Adds MP4/MOV videos to one lot of a saved preview (2026-11-27). The server
   * lists them where camera clips go, so the listing files, YouTube and the
   * Auctioneer link treat them the same. Mirrors the website's Upload video.
   */
  async uploadPreviewLotVideos(
    reportId: string,
    lotKey: string | number,
    videos: { uri: string; name?: string | null; type?: string | null }[],
    previewData?: any,
    onUploadProgress?: (progress: number) => void
  ): Promise<any> {
    const formData = new FormData();
    videos.forEach((video, index) => {
      const name = video.name || video.uri.split(/[\\/]/).pop() || `preview-video-${index + 1}.mp4`;
      formData.append("videos", {
        uri: video.uri,
        name,
        type: video.type && video.type.toLowerCase() !== "application/octet-stream"
          ? video.type
          : /\.mov$/i.test(name) ? "video/quicktime" : "video/mp4",
      } as any);
    });
    if (previewData) {
      formData.append("preview_data", JSON.stringify(previewData));
    }

    const response = await api.post(
      `${API_ENDPOINTS.GET_LOT_LISTINGS}/${reportId}/preview/lots/${encodeURIComponent(String(lotKey))}/videos`,
      formData,
      {
        headers: { "Content-Type": "multipart/form-data" },
        // A large video on mobile data can take far longer than a photo.
        timeout: 30 * 60 * 1000,
        skipAuthRefreshReplay: true,
        onUploadProgress: (progressEvent: any) => {
          if (onUploadProgress && progressEvent.total) {
            onUploadProgress(Math.min(100, Math.round((progressEvent.loaded * 100) / progressEvent.total)));
          }
        },
      }
    );
    return response.data;
  }

  /**
   * Takes one video off a lot of a saved preview (2026-11-27). It leaves the
   * listing files and YouTube upload too; the stored file is kept.
   */
  async removePreviewLotVideo(
    reportId: string,
    lotKey: string | number,
    url: string,
    previewData?: any
  ): Promise<any> {
    const response = await api.post(
      `${API_ENDPOINTS.GET_LOT_LISTINGS}/${reportId}/preview/lots/${encodeURIComponent(String(lotKey))}/videos/remove`,
      { url, ...(previewData ? { preview_data: previewData } : {}) },
      { skipAuthRefreshReplay: true }
    );
    return response.data;
  }

  /**
   * Poll progress until complete
   */
  async pollProgress(
    jobId: string,
    onProgress: (data: ProgressData) => void,
    intervalMs: number = 2000
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      let transientFailures = 0;
      const maxTransientFailures = 20;
      const poll = async () => {
        try {
          const data = await this.getProgress(jobId);
          if (!data) {
            transientFailures += 1;
            if (transientFailures > maxTransientFailures) {
              reject(new Error("Preview processing is continuing, but its progress is temporarily unavailable."));
              return;
            }
            setTimeout(poll, Math.min(15000, intervalMs * 2 ** Math.min(transientFailures, 3)));
            return;
          }

          transientFailures = 0;
          onProgress(data);

          if (data.phase === "done" || data.phase === "error") {
            resolve();
            return;
          }

          setTimeout(poll, intervalMs);
        } catch (e) {
          if (isRetryableRequestError(e) && transientFailures < maxTransientFailures) {
            transientFailures += 1;
            setTimeout(poll, Math.min(15000, intervalMs * 2 ** Math.min(transientFailures, 3)));
            return;
          }
          reject(e);
        }
      };

      poll();
    });
  }
}

export const lotListingService = new LotListingService();
export default lotListingService;
