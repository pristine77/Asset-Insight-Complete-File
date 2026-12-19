import { SALVAGE_MULTIPART_MAX_PHOTOS } from "../service/salvagePhotoLimits.js";
import { startSalvageUpload, finishSalvageUpload } from "../service/salvageUploadService.js";
import type { Response } from "express";
import { previewQueueSummary } from "../utils/previewQueueSummary.js";
import type { AuthRequest } from "../middleware/auth.middleware.js";
import { salvageReportUpload } from "../utils/multerStorage.js";
import SalvageReport from "../models/salvage.model.js";
import { cleanupReportJobSourceFiles } from "../utils/reportTempFiles.js";
import { addSalvageAppendix, updateSalvageAppendices } from "../service/salvageAppendixService.js";
import { acceptSalvageReport, ownedSalvageReport, requestSalvageGeneration, salvageRow, salvageRows,
  cancelSalvageProcessing, requestSalvageResearch, saveSalvagePreview, SalvageWorkflowError } from "../service/salvageWorkflowService.js";
import { Auctioneer2ClientError } from "../service/auctioneer2Client.js";
import { assertSalvageAppraisalWorkForReport, linkSalvageReportToWorkItem } from "../service/auctioneerSalvageAppraisalService.js";

const userId = (req: AuthRequest) => String(req.userId || (req as any).user?._id || "");
function failure(res: Response, error: unknown) {
  if (error instanceof SalvageWorkflowError) return res.status(error.status).json({ message: error.message, code: error.code });
  // An Incoming Salvage Appraisal the report cannot be made for (owner 2026-12-03).
  if (error instanceof Auctioneer2ClientError) return res.status(error.statusCode).json({ message: error.message, code: error.code });
  console.error("Salvage workflow request failed", error instanceof Error ? error.name : "UnknownError");
  return res.status(500).json({ message: "Unable to process the report. Please retry." });
}
async function validateSalvageWorkItem(owner: string, details: unknown) {
    /*
       Owner 2026-12-03: a Salvage Appraisal pushed from Auctioneer 2.0 is
       worked here, and its approved PDF "comes back to the contract as
       others". The form names its Incoming work item; the work item must be
       this user's open Salvage Appraisal, checked before anything is stored.
    */
    const rawWorkItemId = (details as any)?.auctioneer_work_item_id;
    if (rawWorkItemId !== undefined && rawWorkItemId !== null && rawWorkItemId !== "" &&
      (typeof rawWorkItemId !== "string" || !/^[a-f\d]{24}$/i.test(rawWorkItemId))) {
      // Owner 2026-12-04, "Just Appraisal, remove salvage": users read Appraisal.
      throw new SalvageWorkflowError(400, "The Incoming work item is invalid. Reopen the Appraisal from Incoming.");
    }
    const workItemId = typeof rawWorkItemId === "string" && rawWorkItemId ? rawWorkItemId : undefined;
    if (workItemId) await assertSalvageAppraisalWorkForReport(workItemId, owner, (details as any)?.client_submission_id);
    return workItemId;
}

async function salvageReceipt(owner: string, workItemId: string | undefined, result: Awaited<ReturnType<typeof acceptSalvageReport>>) {
    if (workItemId) {
      // The report already names its work item, so a link lost here is
      // repaired by the next Incoming read or Send (repairSalvageLink); the
      // report itself is accepted.
      await linkSalvageReportToWorkItem(workItemId, owner, String(result.report._id)).catch((error) => {
        console.warn("Salvage report not yet linked to its Incoming work item", error instanceof Auctioneer2ClientError ? error.code : "unknown");
      });
    }
    return { accepted: true, message: "Report accepted. Review the preview when analysis is complete.",
      reportId: String(result.report._id), jobId: result.report.legacy_progress_id || result.report.job_id, phase: "processing" };
}

export async function createSalvageUploadSession(req: AuthRequest, res: Response) {
  try {
    const data = await startSalvageUpload(userId(req), req.body, validateSalvageWorkItem);
    return res.set("Cache-Control", "no-store").json({ data });
  } catch (error) { return failure(res, error); }
}
export async function completeSalvageUploadSession(req: AuthRequest, res: Response) {
  try {
    const owner = userId(req);
    const { result, workItemId } = await finishSalvageUpload(owner, String(req.params.sessionId), validateSalvageWorkItem);
    return res.status(202).json(await salvageReceipt(owner, workItemId, result));
  } catch (error) { return failure(res, error); }
}

// Legacy mobile clients retain their existing bounded multipart route.
// Unit 1's photos as "images"; units 2 onward's as "unit_images", in unit order (owner, 2026-11-01).
export const uploadMiddleware = salvageReportUpload.fields([{ name: "images", maxCount: SALVAGE_MULTIPART_MAX_PHOTOS }, { name: "unit_images", maxCount: SALVAGE_MULTIPART_MAX_PHOTOS }]);
export const createSalvageReport = async (req: AuthRequest, res: Response) => {
  const uploaded = (req.files || {}) as Record<string, Express.Multer.File[]> | Express.Multer.File[];
  const images = Array.isArray(uploaded) ? uploaded : uploaded.images || [];
  const unitImages = Array.isArray(uploaded) ? [] : uploaded.unit_images || [];
  let cleanupSources = true;
  try {
    let details: unknown;
    try { details = JSON.parse(req.body.details || "{}"); } catch { throw new SalvageWorkflowError(400, "Report details must be valid JSON."); }
    const workItemId = await validateSalvageWorkItem(userId(req), details);
    // Once persistence starts, an unknown write outcome may have committed the
    // durable outbox. Never remove its originals merely because the ACK was lost.
    cleanupSources = false;
    const result = await acceptSalvageReport(userId(req), details, images, unitImages,
      workItemId ? { auctioneerWorkItem: workItemId } : {});
    cleanupSources = result.reused;
    return res.status(202).json(await salvageReceipt(userId(req), workItemId, result));
  } catch (error) {
    if (error instanceof SalvageWorkflowError || error instanceof Auctioneer2ClientError) cleanupSources = true;
    return failure(res, error);
  }
  finally { if (cleanupSources) await cleanupReportJobSourceFiles([...images, ...unitImages]).catch(() => undefined); }
};
/** Attach a PDF or photo as the report's next appendix. */
export const addSalvageAppendixHandler = async (req: AuthRequest, res: Response) => {
  try {
    const report = await ownedSalvageReport(req.params.id, userId(req));
    return res.status(201).json({ data: await salvageRow(await addSalvageAppendix(report, (req as any).file || {}, req.body)) });
  } catch (error) { return failure(res, error); }
};
/** Rename, annotate, reorder or remove appendices. */
export const updateSalvageAppendicesHandler = async (req: AuthRequest, res: Response) => {
  try {
    const report = await ownedSalvageReport(req.params.id, userId(req));
    return res.json({ data: await salvageRow(await updateSalvageAppendices(report, req.body)) });
  } catch (error) { return failure(res, error); }
};
export const getSalvageReports = async (req: AuthRequest, res: Response) => {
  try {
    res.setHeader("Cache-Control", "no-store, private");
    const rows = await salvageRows(await SalvageReport.find({ user: userId(req) as any }).sort({ createdAt: -1 }).lean());
    return res.json({ data: req.query.view === "previews" ? rows.map(row => previewQueueSummary(row, "salvage")) : rows });
  }
  catch (error) { return failure(res, error); }
};
export const getSalvagePreview = async (req: AuthRequest, res: Response) => {
  try { return res.json({ data: await salvageRow(await ownedSalvageReport(req.params.id, userId(req))) }); }
  catch (error) { return failure(res, error); }
};
export const patchSalvagePreview = async (req: AuthRequest, res: Response) => {
  try {
    const report = await ownedSalvageReport(req.params.id, userId(req));
    return res.json({ data: await salvageRow(await saveSalvagePreview(report, req.body?.data, req.body?.baseRevision)) });
  } catch (error) { return failure(res, error); }
};
export const submitSalvagePreview = async (req: AuthRequest, res: Response) => {
  try {
    const report = await requestSalvageGeneration(await ownedSalvageReport(req.params.id, userId(req)), req.body?.baseRevision, req.path.endsWith("/retry"));
    return res.status(202).json({ reportId: String(report._id), jobId: report.job_id, data: await salvageRow(report) });
  } catch (error) { return failure(res, error); }
};
export const researchSalvagePreview = async (req: AuthRequest, res: Response) => {
  try {
    const report = await requestSalvageResearch(await ownedSalvageReport(req.params.id, userId(req)), req.body?.baseRevision, req.body?.client_request_id);
    return res.status(202).json({ reportId: String(report._id), jobId: report.job_id, data: await salvageRow(report) });
  } catch (error) { return failure(res, error); }
};
export const cancelSalvageReport = async (req: AuthRequest, res: Response) => {
  try {
    const report = await cancelSalvageProcessing(await ownedSalvageReport(req.params.id, userId(req)), req.body?.baseRevision, req.body?.jobId);
    return res.json({ data: await salvageRow(report) });
  } catch (error) { return failure(res, error); }
};
export const getSalvageProgress = async (req: AuthRequest, res: Response) => {
  try {
    const report: any = await SalvageReport.findOne({ $or: [{ job_id: req.params.id }, { legacy_progress_id: req.params.id }], user: userId(req) as any }).lean();
    if (!report) throw new SalvageWorkflowError(404, "Progress not found.");
    const row = await salvageRow(report);
    const phase = report.job_status === "cancelled" ? "cancelled" : ["failed", "error"].includes(report.job_status) ? "error" : ["queued", "processing"].includes(report.job_status) ? "processing" : "done";
    return res.json({ id: req.params.id, phase, serverProgress01: row.workflow_progress_percent / 100,
      steps: row.workflow_steps, message: row.workflow_message, preview_available: row.preview_available, can_cancel: row.can_cancel,
      result: { reportId: String(report._id), reportType: "Salvage", status: row.status } });
  } catch (error) { return failure(res, error); }
};
