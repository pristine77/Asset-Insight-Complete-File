import { createHash, randomUUID } from "node:crypto";
import SalvageReport from "../models/salvage.model.js";
import Upload, { type SalvageUpload, type SalvageUploadFile } from "../models/salvageUploadSession.model.js";
import { mapWithConcurrency } from "../utils/concurrency.js";
import { SALVAGE_MAX_PHOTOS } from "../utils/salvagePhotoLimits.js";
import {
  createR2PresignedPutUrl, getCurrentR2StorageTarget, getR2PublicUrl, headR2Object,
  isR2ObjectNotFoundError, readR2ObjectRange, resolvePersistedR2StorageTarget,
} from "../utils/r2Storage/r2Upload.js";
import { acceptSalvageReport, prepareSalvageSubmission, SalvageWorkflowError } from "./salvageWorkflowService.js";

const PHOTO_BYTES = 25 * 1024 * 1024;
const expires = () => new Date(Date.now() + 14 * 86400_000);
const extensions = new Map(Object.entries({
  "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic",
  "image/heif": "heif", "image/tiff": "tiff", "image/bmp": "bmp", "image/gif": "gif",
}));

function manifest(value: unknown): SalvageUploadFile[] {
  if (!Array.isArray(value) || !value.length || value.length > SALVAGE_MAX_PHOTOS)
    throw new SalvageWorkflowError(400, `Choose between 1 and ${SALVAGE_MAX_PHOTOS} photos across all units.`);
  const ids = new Set<string>();
  let additional = false;
  return value.map((file, index) => {
    const { fileId, name, size, fieldname, lastModified, sha256 } = file || {};
    const type = typeof file?.type === "string" ? file.type.toLowerCase().replace(/^image\/jpg$/, "image/jpeg") : "";
    if (fieldname === "unit_images") additional = true;
    if ((fieldname !== "unit_images" && (fieldname !== "images" || additional)) ||
        typeof fileId !== "string" || !/^[a-zA-Z0-9_.:-]{1,160}$/.test(fileId) || ids.has(fileId) ||
        typeof name !== "string" || !name.trim() || name.length > 512 || !extensions.has(type) ||
        !Number.isSafeInteger(size) || size <= 0 || size > PHOTO_BYTES ||
        (lastModified != null && (!Number.isSafeInteger(lastModified) || lastModified < 0)) ||
        (sha256 != null && (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)))) {
      throw new SalvageWorkflowError(400, `Invalid photo ${index + 1}. Check the order, image format and 25 MB per-photo limit.`);
    }
    ids.add(fileId);
    return { fileId, fieldname, name, type, size, ...(lastModified != null ? { lastModified } : {}), ...(sha256 ? { sha256 } : {}) };
  });
}

// Names, URLs, keys and unit boundaries supplied at completion are never trusted.
function objectKey(session: SalvageUpload, index: number) {
  return `${session.prefix}/${String(index + 1).padStart(3, "0")}.${extensions.get(session.files[index].type)}`;
}

function checkTarget(session: SalvageUpload) {
  const target = resolvePersistedR2StorageTarget(session);
  if (target.generation !== "current") throw new SalvageWorkflowError(409, "The upload location changed. Reopen this appraisal before trying again.");
  return target;
}

function imageSignature(bytes: Buffer, type: string) {
  const id = bytes.toString("latin1");
  switch (type) {
    case "image/jpeg": return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case "image/png": return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
    case "image/webp": return id.startsWith("RIFF") && id.slice(8, 12) === "WEBP";
    case "image/heic": case "image/heif": return id.slice(4, 8) === "ftyp" && /he(ic|ix|vc|vx|im|is|vm|vs)|mif1|msf1/.test(id.slice(8));
    case "image/tiff": return id.startsWith("II*\0") || id.startsWith("MM\0*");
    case "image/bmp": return id.startsWith("BM");
    case "image/gif": return id.startsWith("GIF87a") || id.startsWith("GIF89a");
    default: return false;
  }
}

async function verified(session: SalvageUpload, index: number, inspect: boolean) {
  const file = session.files[index], key = objectKey(session, index);
  try {
    const head = await headR2Object(session.r2Bucket, key, { timeoutMs: 12000 });
    if (head.size !== file.size || head.contentType?.split(";")[0].trim().toLowerCase() !== file.type || !head.etag)
      throw new SalvageWorkflowError(409, `Photo ${index + 1} does not match the saved upload. Reselect that photo and try again.`);
    // Confirm image bytes, even for older phones without checksums. Never load the
    // complete photo set in the request process. The worker decodes each batch.
    if (inspect) {
      const bytes = await readR2ObjectRange(session.r2Bucket, key, 0, Math.min(64, file.size), head.etag);
      if (!imageSignature(bytes, file.type))
        throw new SalvageWorkflowError(400, `Photo ${index + 1} is not a valid ${file.type} image. Replace this photo and try again.`);
    }
    return true;
  } catch (e) {
    if (e instanceof SalvageWorkflowError) throw e;
    if (isR2ObjectNotFoundError(e)) return false;
    throw new SalvageWorkflowError(503, `Photo ${index + 1} could not be verified. Retry this upload to continue.`);
  }
}

async function accepted(owner: string, reportId: string, sessionId: string) {
  const report = await SalvageReport.findOne({ _id: reportId, user: owner as any })
    .select("job_id legacy_progress_id auctioneerWorkItem +submission_fingerprint").lean();
  if (report && report.submission_fingerprint !== `r2:${sessionId}`)
    throw new SalvageWorkflowError(409, "This submission was already accepted with different photos or details. Check your reports before starting another.");
  return report;
}

type ValidateWorkItem = (owner: string, details: unknown) => Promise<string | undefined>;

export async function startSalvageUpload(owner: string, body: any, checkWork: ValidateWorkItem) {
  const files = manifest(body?.files);
  const details = body?.details;
  if (typeof details?.client_submission_id !== "string" || !details.client_submission_id.trim())
    throw new SalvageWorkflowError(400, "A stable submission ID is required to upload photos.");
  const detailsJson = JSON.stringify(details);
  if (Buffer.byteLength(detailsJson) > 3 * 1024 * 1024)
    throw new SalvageWorkflowError(413, "Appraisal details are too large. Upload photos separately and shorten the notes.");
  const main = files.filter(f => f.fieldname === "images").length;
  const prepared = prepareSalvageSubmission(owner, details, main, files.length - main);
  const reportId = prepared.id;
  const sessionId = createHash("sha256").update(JSON.stringify([owner, reportId, details, files])).digest("hex");
  const existing = await accepted(owner, reportId, sessionId);
  if (existing) return { alreadyQueued: true, accepted: true, sessionId, reportId,
    jobId: existing.legacy_progress_id || existing.job_id, phase: "processing", files: [] };
  await checkWork(owner, details);
  const invalid = new SalvageReport({ ...prepared.details, user: owner }).validateSync();
  if (invalid) throw new SalvageWorkflowError(400, "Required report details are missing or invalid.");
  const target = getCurrentR2StorageTarget();
  const prefix = `salvage/${reportId}/originals/${randomUUID()}`;
  // An atomic upsert also coalesces concurrent starts and refreshes the resume window.
  const session = await Upload.findOneAndUpdate({ _id: sessionId, owner }, {
    $setOnInsert: { files, reportId, detailsJson, prefix, r2Bucket: target.bucketName, r2PublicBaseUrl: target.publicBaseUrl },
    $set: { expiresAt: expires() },
  }, { returnDocument: "after", upsert: true }).lean();
  if (!session) throw new SalvageWorkflowError(503, "Could not start the upload. Retry to continue.");
  checkTarget(session);
  const resume = session.prefix !== prefix;
  const targets = await mapWithConcurrency(session.files, 16, async (file, index) => {
    const checksumSHA256 = file.sha256 ? Buffer.from(file.sha256, "hex").toString("base64") : undefined;
    const headers = { "Content-Type": file.type, "If-None-Match": "*", ...(checksumSHA256 ? { "x-amz-checksum-sha256": checksumSHA256 } : {}) };
    const uploaded = resume && await verified(session, index, false);
    const uploadUrl = await createR2PresignedPutUrl(session.r2Bucket, objectKey(session, index), file.type,
      4 * 60 * 60, { contentLength: file.size, preventOverwrite: true, bindContentType: true, checksumSHA256 });
    return { fileId: file.fileId, uploadUrl, headers, contentType: file.type, uploaded };
  });
  return { sessionId, files: targets };
}

export async function finishSalvageUpload(owner: string, sessionId: string, checkWork: ValidateWorkItem) {
  if (!/^[a-f0-9]{64}$/.test(sessionId)) throw new SalvageWorkflowError(400, "Invalid upload session.");
  const session = await Upload.findOne({ _id: sessionId, owner, expiresAt: { $gt: new Date() } }).lean();
  if (!session) throw new SalvageWorkflowError(404, "Upload session not found. Retry from this appraisal.");
  const report = await accepted(owner, session.reportId, sessionId);
  // A repeated finish names the report's work item again, so a link the first
  // finish could not write is written now (2026-12-19).
  if (report) return { result: { report, reused: true }, workItemId: report.auctioneerWorkItem ? String(report.auctioneerWorkItem) : undefined };
  const details = JSON.parse(session.detailsJson);
  const target = checkTarget(session);
  const present = await mapWithConcurrency(session.files, 16, (_, index) => verified(session, index, true));
  const missing = present.indexOf(false);
  if (missing !== -1)
    throw new SalvageWorkflowError(409, `Photo ${missing + 1} of ${present.length} has not arrived. Retry to continue with the missing photos.`, "SALVAGE_UPLOAD_INCOMPLETE");
  // Never trust a cached assignment after a long transfer.
  const workItemId = await checkWork(owner, details);
  const urls = session.files.map((_, i) => getR2PublicUrl(objectKey(session, i), target));
  const main = session.files.filter(f => f.fieldname === "images").length;
  const result = await acceptSalvageReport(owner, details, [], [], { auctioneerWorkItem: workItemId,
    direct: { sessionId, images: urls.slice(0, main), unitImages: urls.slice(main) } });
  return { result, workItemId };
}
