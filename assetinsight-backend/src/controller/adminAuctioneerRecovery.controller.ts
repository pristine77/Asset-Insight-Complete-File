import type { Response } from "express";
import type { AdminAuthRequest } from "../middleware/admin.middleware.js";
import { AuctioneerRecoveryError, recoverAuctioneerReport, type RecoveryRequest } from "../service/auctioneerReportRecovery.js";

function requestFor(req: AdminAuthRequest): RecoveryRequest | null {
  const reportId = req.params.id;
  const body = req.body;
  if (typeof reportId !== "string" || !/^[a-f0-9]{24}$/i.test(reportId)
      || !body || typeof body !== "object" || Array.isArray(body)) return null;
  const { reportType, action, revision, destination, opTaskDescription } = body;
  if (reportType !== "asset" && reportType !== "lotListing") return null;
  const base = { reportId: reportId.toLowerCase(), reportType, actor: req.userId! };
  const only = (...names: string[]) => Object.keys(body).every(key => ["reportType", "action", ...names].includes(key));
  if (action === "check" && only()) return { ...base, action };
  if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) return null;
  if (action === "reconnect" && only("revision")) return { ...base, action, revision };
  if (action !== "send" || !only("revision", "destination", "opTaskDescription")) return null;
  if (destination === "LottingBoard" && opTaskDescription === undefined) return { ...base, action, revision, destination };
  if (destination === "OpToDoBoard" && typeof opTaskDescription === "string" && opTaskDescription.trim() && opTaskDescription.length <= 2000) {
    return { ...base, action, revision, destination, opTaskDescription: opTaskDescription.trim() };
  }
  return null;
}

export async function adminAuctioneerRecovery(req: AdminAuthRequest, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  if (!req.userId || req.user?.role !== "superadmin") return res.status(403).json({ success: false, message: "Super Admin access required." });
  const input = requestFor(req);
  if (!input) return res.status(400).json({ success: false, message: "Check the report, action and destination." });
  try {
    const data = await recoverAuctioneerReport(input);
    return res.status(input.action === "send" ? 202 : 200).json({ success: true, data });
  } catch (error) {
    if (error instanceof AuctioneerRecoveryError) return res.status(error.statusCode).json({ success: false, message: error.message });
    // An interrupted response can follow a successful write. Never imply
    // nothing happened or replay the request on the user's behalf.
    return res.status(503).json({ success: false, message: "Could not confirm the Auctioneer status. Check the report again before retrying." });
  }
}
