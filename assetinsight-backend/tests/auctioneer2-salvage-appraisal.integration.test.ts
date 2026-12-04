/*
   Salvage Appraisals from Auctioneer 2.0 (owner 2026-12-03): offered in
   Incoming beside ordinary work, claimed only as a Salvage report, opened
   with the contract's details, and returned as the approved PDF. Auctioneer
   and R2 are mocked; nothing here reaches a real server.
*/
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Auctioneer2ClientError } from "../src/service/auctioneer2Client.js";

const upstream = vi.hoisted(() => ({
  listIncomingContracts: vi.fn(),
  listIncomingTasks: vi.fn(),
  getContractScheduleAItems: vi.fn(),
  listSalvageAppraisals: vi.fn(),
  uploadSalvageAppraisalReportPdf: vi.fn(),
  readR2ObjectBuffer: vi.fn(),
}));

vi.mock("../src/service/auctioneer2Client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/service/auctioneer2Client.js")>()),
  listIncomingContracts: upstream.listIncomingContracts,
  listIncomingTasks: upstream.listIncomingTasks,
  getContractScheduleAItems: upstream.getContractScheduleAItems,
  listSalvageAppraisals: upstream.listSalvageAppraisals,
  uploadSalvageAppraisalReportPdf: upstream.uploadSalvageAppraisalReportPdf,
}));
vi.mock("../src/utils/r2Storage/r2Upload.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/utils/r2Storage/r2Upload.js")>()),
  readR2ObjectBuffer: upstream.readR2ObjectBuffer,
}));

let mongo: MongoMemoryServer;
let User: typeof import("../src/models/user.model.js")["default"];
let Work: typeof import("../src/models/auctioneerWorkItem.model.js")["default"];
let SalvageReport: typeof import("../src/models/salvage.model.js")["default"];
let PdfReport: typeof import("../src/models/pdfReport.model.js")["default"];
let integration: typeof import("../src/service/auctioneer2IntegrationService.js");
let salvage: typeof import("../src/service/auctioneerSalvageAppraisalService.js");
let app: Awaited<typeof import("../src/app.js")>["default"];

const savedEnv = Object.fromEntries(
  ["AUCTIONEER2_API_BASE_URL", "AUCTIONEER2_API_KEY", "AUCTIONEER2_FEATURE_ENABLED", "DEVICE_APPROVAL_ENFORCEMENT"].map((key) => [key, process.env[key]])
);
const PDF = Buffer.from("%PDF-1.7\nSalvage report for contract 826100\n%%EOF");

async function createUser(suffix: string) {
  return User.create({
    email: `salvage-${suffix}@example.test`,
    username: `Salvage ${suffix}`,
    password: await bcrypt.hash("Password123!", 4),
    authProvider: "email",
    isVerified: true,
  });
}

function appraisal(overrides: Record<string, unknown> = {}) {
  return {
    contractId: "contract-sa-1",
    contractNumber: "826100",
    status: "assigned",
    description: "Flood damaged loader",
    contractDate: "2026-12-01",
    notes: null,
    taxJurisdiction: "Regina, Saskatchewan, Canada",
    currency: "CAD",
    sentAt: "2026-12-03T15:00:00.000Z",
    sentBy: "Office User",
    customer: { name: "Pat Adjuster", company: "Prairie Mutual", email: "claims@example.test", phone: "306-555-0100", address: "1 Main St, Regina, SK" },
    event: { id: "event-9", title: "Salvage Sale", eventNumber: "EVT-30001", eventDate: "2026-12-10" },
    items: [
      { id: "item-1", itemNumber: 1, year: "2019", make: "CAT", model: "950M", serialNumber: "CAT0950MXYZ", description: "Wheel loader", hoursShowing: "4210", odometerShowing: null },
      { id: "item-2", itemNumber: 2, year: "2015", make: "Ford", model: "F-150", serialNumber: "1FTFW1EF5FFA00000", description: null, hoursShowing: null, odometerShowing: "182000 km" },
      { id: "item-3", itemNumber: 3, year: null, make: null, model: null, serialNumber: null, description: "Shop tools", hoursShowing: null, odometerShowing: null },
    ],
    ...overrides,
  };
}

/** What Incoming shows for appraisal()'s three items. */
const ITEMS_TEXT = "2019 CAT 950M – Wheel loader (S/N CAT0950MXYZ); 2015 Ford F-150 (S/N 1FTFW1EF5FFA00000); Shop tools";

function ordinaryContract(userId: string) {
  return {
    id: "contract-825291",
    contractNumber: "825291",
    customerName: "Customer 825291",
    eventId: "event-825291",
    eventTitle: "Event 825291",
    eventDate: "2026-09-15",
    saleLocation: "Regina",
    hasScheduleA: true,
    hasUnknownLots: false,
    status: "ProposalInAssetInsight",
    assignedUserId: userId,
    assetInsightTaskCompleted: false,
  };
}

/** A Salvage report for the work item, approved and released, as the files job and approval leave it. */
async function approvedReport(userId: string, workItemId: string, options: { approved?: boolean; generation?: string; reportId?: string } = {}) {
  const reportId = new mongoose.Types.ObjectId(options.reportId);
  const generation = options.generation || "gen-1:token-1";
  const work = await Work.findById(workItemId).lean();
  const base = `https://assetinsight.test/salvage/${reportId}/files/${generation.replace(":", "/")}`;
  const files = { pdf: `${base}/report.pdf`, docx: `${base}/report.docx`, xlsx: `${base}/report.xlsx`, images: `${base}/photos.zip` };
  const ids = Object.fromEntries((["pdf", "docx", "xlsx", "images"] as const).map((key) => [key, String(new mongoose.Types.ObjectId())]));
  const parent = {
    user: new mongoose.Types.ObjectId(userId), report_date: new Date(), file_number: "826100",
    date_received: new Date(), claim_number: "CL-1", policy_number: "PO-1", appraiser_name: "A", appraiser_phone: "1",
    appraiser_email: "a@example.test", adjuster_name: "Adj", insured_name: "Ins", company_name: "Prairie Mutual",
    company_address: "1 Main St", appraiser_comments: "ok", next_report_due: new Date(), workflow_version: 1,
    status: "pending_approval", files, artifact_ids: ids, artifact_generation: generation, files_stale: false,
    files_generating: false, job_status: "done", auctioneerWorkItem: new mongoose.Types.ObjectId(workItemId),
    client_submission_id: work?.clientSubmissionId,
  };
  if (options.reportId) await SalvageReport.collection.updateOne({ _id: reportId }, { $set: parent });
  else await SalvageReport.collection.insertOne({ _id: reportId, ...parent });
  for (const key of ["pdf", "docx", "xlsx", "images"] as const) {
    await PdfReport.create({
      _id: ids[key], report: reportId, reportType: "Salvage", reportModel: "SalvageReport", user: userId,
      filename: `salvage-826100.${key === "images" ? "zip" : key}`, address: "1 Main St", fairMarketValue: "Unavailable",
      fileType: key, filePath: files[key], artifact_generation: generation,
      approvalStatus: options.approved === false ? "pending" : "approved",
      release_status: options.approved === false ? "pending_release" : "released",
    });
  }
  return String(reportId);
}

async function claimedWork(owner: string) {
  upstream.listSalvageAppraisals.mockResolvedValue([appraisal()]);
  const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
  return { row, claim };
}

beforeAll(async () => {
  // The app's mail and AI clients need a key at import; neither is called here.
  vi.stubEnv("RESEND_API_KEY", process.env.RESEND_API_KEY || "re_salvage_appraisal_test_only");
  vi.stubEnv("OPENAI_API_KEY", process.env.OPENAI_API_KEY || "sk-salvage-appraisal-test-only");
  process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
  process.env.AUCTIONEER2_API_KEY = "test-secret";
  process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: Work } = await import("../src/models/auctioneerWorkItem.model.js"));
  ({ default: SalvageReport } = await import("../src/models/salvage.model.js"));
  ({ default: PdfReport } = await import("../src/models/pdfReport.model.js"));
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  salvage = await import("../src/service/auctioneerSalvageAppraisalService.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await salvage.waitForSalvageReturnsForTests();
  await mongoose.connection.db!.dropDatabase();
  await Work.createIndexes();
  vi.clearAllMocks();
  integration.clearAuctioneer2IncomingCacheForTests();
  upstream.listIncomingContracts.mockResolvedValue([]);
  upstream.listIncomingTasks.mockResolvedValue([]);
  upstream.getContractScheduleAItems.mockImplementation(async (contractId: string) => ({ contractId, hasScheduleA: false, items: [] }));
  upstream.listSalvageAppraisals.mockResolvedValue([]);
  upstream.readR2ObjectBuffer.mockResolvedValue(PDF);
  upstream.uploadSalvageAppraisalReportPdf.mockResolvedValue({ folderFileId: "folder-1", fileUrl: "https://files.example/826100.pdf", alreadyStored: false });
});

afterAll(async () => {
  await salvage?.waitForSalvageReturnsForTests();
  await mongoose.disconnect();
  await mongo?.stop();
  vi.unstubAllEnvs();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("Salvage Appraisals in Incoming", () => {
  it("offers Salvage over HTTP only after the updated web client opts in", async () => {
    const owner = String((await createUser("web-opt-in"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([appraisal()]);
    const token = jwt.sign({ id: owner, role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" });
    const authorization = `Bearer ${token}`;
    const legacy = await request(app).get("/api/auctioneer/incoming").set("Authorization", authorization);
    expect(legacy.status).toBe(200);
    expect(legacy.body.data).toEqual([]);
    expect(upstream.listSalvageAppraisals).not.toHaveBeenCalled();
    const web = await request(app).get("/api/auctioneer/incoming?includeSalvage=1").set("Authorization", authorization);
    expect(web.status).toBe(200);
    expect(web.body.data).toEqual([expect.objectContaining({ kind: "salvageAppraisal" })]);
  });

  it("offers the user's Salvage Appraisal beside ordinary work, which is unchanged", async () => {
    const owner = String((await createUser("list"))._id);
    upstream.listIncomingContracts.mockResolvedValue([ordinaryContract(owner)]);
    upstream.listSalvageAppraisals.mockResolvedValue([appraisal(), appraisal({ contractId: "contract-done", status: "completed" })]);

    const rows = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ contractId: "contract-825291", kind: "scheduleA", status: "available" });
    expect(rows[1]).toEqual({
      cycleKey: salvage.salvageAppraisalCycleKey("contract-sa-1", owner, "2026-12-03T15:00:00.000Z"),
      contractId: "contract-sa-1",
      contractNo: "826100",
      customerName: "Prairie Mutual",
      // The Schedule A items, not the contract's own description.
      description: ITEMS_TEXT,
      eventTitle: "Salvage Sale",
      eventDate: "2026-12-10",
      location: "Regina, Saskatchewan, Canada",
      kind: "salvageAppraisal",
      lotCount: 3,
      pendingLotCount: 0,
      status: "available",
      claimedByMe: false,
      assignedUser: { id: owner },
      assignedToCurrentUser: true,
    });
    expect(upstream.listSalvageAppraisals).toHaveBeenCalledWith(owner, { includeCompleted: true });
    expect((await integration.getAuctioneerIncomingSummary(owner, { includeSalvage: true })).availableCount).toBe(2);
  });

  /*
     Owner 2026-12-03, Salvage contract 826081 listed as "Test" although its
     Schedule A held a 2011 Toyota: "why did the description not flowing to
     Asset Insight even though i describe in Sch A?" — "Yes, show the items".
  */
  it("describes a Salvage row by its Schedule A items, and by the contract only when they say nothing", async () => {
    const owner = String((await createUser("describe"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([
      appraisal({
        contractId: "contract-826081", contractNumber: "826081", description: "Test",
        items: [{ id: "item-t", itemNumber: 1, year: "2011", make: "Toyota", model: null, serialNumber: "111111", description: null, hoursShowing: null, odometerShowing: null }],
      }),
      appraisal({
        contractId: "contract-blank", contractNumber: "826082", description: "Hail claim",
        items: [{ id: "item-b", itemNumber: 1, year: null, make: null, model: null, serialNumber: null, description: null, hoursShowing: null, odometerShowing: null }],
      }),
      appraisal({ contractId: "contract-none", contractNumber: "826083", description: "Fire claim", items: [] }),
      appraisal({
        contractId: "contract-many", contractNumber: "826084",
        items: ["Loader", "Grader", "Dozer", "Skid steer", "Excavator"].reverse().map((description, index) => ({
          id: `item-${index}`, itemNumber: 5 - index, year: null, make: null, model: null, serialNumber: null, description, hoursShowing: null, odometerShowing: null,
        })),
      }),
    ]);

    const rows = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    const described = Object.fromEntries(rows.map((row: any) => [row.contractNo, row.description]));
    expect(described).toEqual({
      "826081": "2011 Toyota (S/N 111111)",
      "826082": "Hail claim",
      "826083": "Fire claim",
      // In Auctioneer's item order, three named and the rest counted.
      "826084": "Loader; Grader; Dozer (+2 more)",
    });

    // Once claimed the row still reads the items, while the work item and the
    // Salvage form keep the office's words.
    const offer = rows.find((row: any) => row.contractNo === "826081")!;
    const claim = await integration.claimAuctioneerIncoming(offer.cycleKey, owner, "salvage");
    const listed = (await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true }))
      .find((row: any) => row.workItemId === claim.workItemId);
    expect(listed).toMatchObject({ status: "claimed", description: "2011 Toyota (S/N 111111)" });
    const saved: any = await Work.findById(claim.workItemId).lean();
    expect(saved.contract.description).toBe("Test");
    const setup: any = await integration.getAuctioneerWorkItemSetup(claim.workItemId, owner);
    expect(setup.contract.description).toBe("Test");
    expect(setup.salvageAppraisal.description).toBe("Test");
  });

  it("still lists ordinary work when Auctioneer cannot list Salvage Appraisals", async () => {
    const owner = String((await createUser("outage"))._id);
    upstream.listIncomingContracts.mockResolvedValue([ordinaryContract(owner)]);
    upstream.listSalvageAppraisals.mockRejectedValue(new Auctioneer2ClientError("down", { statusCode: 502, code: "auctioneer2_upstream_error", upstreamStatus: 404 }));
    const rows = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    expect(rows.map((row: any) => row.contractId)).toEqual(["contract-825291"]);
  });

  it("is claimed only as a Salvage report, once, and opens with the contract's details", async () => {
    const owner = String((await createUser("claim"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([appraisal()]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });

    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_salvage_report_required" });

    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
    expect(claim).toMatchObject({ cycleKey: row.cycleKey, kind: "salvageAppraisal", reportType: "salvage", status: "claimed" });
    expect(await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage")).toEqual(claim);
    expect(await Work.countDocuments()).toBe(1);

    const saved: any = await Work.findById(claim.workItemId).lean();
    expect(saved).toMatchObject({
      kind: "salvageAppraisal", selectedReportType: "salvage", status: "claimed",
      contract: { id: "contract-sa-1", contractNo: "826100", customerName: "Prairie Mutual", location: "Regina, Saskatchewan, Canada", currency: "CAD" },
      delivery: { status: "not_ready" },
    });
    expect(saved.salvageAppraisal.items).toHaveLength(3);
    expect(saved.activeContractKey).toEqual(expect.any(String));

    const [listed] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(listed).toMatchObject({ status: "claimed", claimedByMe: true, workItemId: claim.workItemId, selectedReportType: "salvage", kind: "salvageAppraisal" });

    const setup: any = await integration.getAuctioneerWorkItemSetup(claim.workItemId, owner);
    expect(setup).toMatchObject({
      kind: "salvageAppraisal", reportType: "salvage", clientSubmissionId: claim.clientSubmissionId,
      requiresScheduleAItem: false, scheduleAChoices: [], lots: [],
      contract: { id: "contract-sa-1", contractNo: "826100" },
      salvageAppraisal: {
        contractNumber: "826100", taxJurisdiction: "Regina, Saskatchewan, Canada", currency: "CAD",
        customer: { company: "Prairie Mutual", address: "1 Main St, Regina, SK" },
      },
    });
    expect(setup.salvageAppraisal.items[1]).toMatchObject({ make: "Ford", odometerShowing: "182000 km" });
  });

  it("refuses a Salvage claim of ordinary work and an appraisal no longer assigned", async () => {
    const owner = String((await createUser("refuse"))._id);
    upstream.listIncomingContracts.mockResolvedValue([ordinaryContract(owner)]);
    const [ordinary] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    await expect(integration.claimAuctioneerIncoming(ordinary.cycleKey, owner, "salvage"))
      .rejects.toMatchObject({ statusCode: 404, code: "auctioneer_incoming_not_found" });

    upstream.listSalvageAppraisals.mockResolvedValue([appraisal()]);
    const rows = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    const offer = rows.find((row: any) => row.kind === "salvageAppraisal")!;
    upstream.listSalvageAppraisals.mockResolvedValue([]);
    await expect(integration.claimAuctioneerIncoming(offer.cycleKey, owner, "salvage"))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it("keeps Salvage work out of lot deliveries", async () => {
    const owner = String((await createUser("deliveries"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId, { approved: false });
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    expect(await integration.listAuctioneerDeliveries(owner)).toEqual([]);
    await expect(integration.queueAuctioneerDelivery(claim.workItemId, owner, { destination: "LottingBoard" }))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_salvage_returns_on_approval" });
  });
});

describe("The Salvage report goes back to the contract", () => {
  it("accepts a report only for the user's open work item and its own submission id", async () => {
    const owner = String((await createUser("link"))._id);
    const other = String((await createUser("link-other"))._id);
    const { claim } = await claimedWork(owner);
    await expect(salvage.assertSalvageAppraisalWorkForReport(claim.workItemId, owner, "some-other-id"))
      .rejects.toMatchObject({ statusCode: 409 });
    await expect(salvage.assertSalvageAppraisalWorkForReport(claim.workItemId, other, claim.clientSubmissionId))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(salvage.assertSalvageAppraisalWorkForReport(claim.workItemId, owner, claim.clientSubmissionId)).resolves.toBeTruthy();

    const reportId = await approvedReport(owner, claim.workItemId, { approved: false });
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    await expect(salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, String(new mongoose.Types.ObjectId())))
      .rejects.toMatchObject({ code: "auctioneer_report_already_linked" });
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ status: "report_created", linkedReportModel: "SalvageReport" });

    const [row] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(row).toMatchObject({ status: "report_created", reportId, salvageReturn: { state: "awaiting_approval" } });
  });

  it("waits for approval, then sends the approved PDF once and marks the work sent", async () => {
    const owner = String((await createUser("send"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId, { approved: false });
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);

    expect(await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).toMatchObject({ queued: false });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
    await PdfReport.updateMany({ report: reportId }, { $set: { approvalStatus: "approved", release_status: "released" } });

    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).resolves.toMatchObject({ queued: true });

    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    const [contractId, pdf, completedBy] = upstream.uploadSalvageAppraisalReportPdf.mock.calls[0];
    expect(contractId).toBe("contract-sa-1");
    expect(Buffer.from(pdf.bytes)).toEqual(PDF);
    expect(pdf.filename).toBe("salvage-826100.pdf");
    expect(completedBy).toBe("Salvage send");
    expect(upstream.readR2ObjectBuffer).toHaveBeenCalledWith("asset-insight-test", expect.stringMatching(/report\.pdf$/), 25 * 1024 * 1024);

    const sent: any = await Work.findById(claim.workItemId).lean();
    expect(sent).toMatchObject({ status: "sent", delivery: { status: "sent" }, salvageReturn: { status: "sent", folderFileId: "folder-1", attempts: 1 } });
    expect(sent.activeContractKey).toBeUndefined();
    expect(sent.salvageReturn.leaseToken).toBeUndefined();

    // Approving again changes nothing for a sent generation.
    await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);

    upstream.listSalvageAppraisals.mockResolvedValue([appraisal({ status: "completed" })]);
    integration.clearAuctioneer2IncomingCacheForUser(owner);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    expect(row).toMatchObject({ status: "sent", workItemId: claim.workItemId, salvageReturn: { state: "sent" } });
  });

  it("refuses an old push even when the same contract appears in the current assignment feed", async () => {
    const owner = String((await createUser("newer-push"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    upstream.listSalvageAppraisals.mockResolvedValue([appraisal({ sentAt: "2026-12-03T18:00:00.000Z" })]);
    await expect(salvage.assertSalvageAppraisalWorkForReport(claim.workItemId, owner, claim.clientSubmissionId))
      .rejects.toMatchObject({ code: "salvage_assignment_changed" });
    await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ salvageReturn: { status: "failed" } });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
  });

  it("refuses a different artifact kind even if it is selected as the current PDF", async () => {
    const owner = String((await createUser("wrong-pdf-kind"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    const pdf = await PdfReport.findOne({ report: reportId, fileType: "pdf" }).lean();
    await PdfReport.collection.updateOne({ _id: pdf!._id }, { $set: { reportModel: "AssetReport", reportType: "Asset" } });
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).resolves.toMatchObject({ queued: false });
    expect(upstream.readR2ObjectBuffer).not.toHaveBeenCalled();
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
  });

  it("keeps a live lease when a newer generation is queued and skips the superseded PDF", async () => {
    const owner = String((await createUser("new-generation"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    let finishRead!: (buffer: Buffer) => void;
    const holdRead = new Promise<Buffer>((resolve) => { finishRead = resolve; });
    const next = Buffer.from("%PDF-1.7\nNew generation\n%%EOF");
    upstream.readR2ObjectBuffer.mockReturnValueOnce(holdRead).mockResolvedValueOnce(next);
    const initialSend = salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    try {
      await vi.waitFor(() => expect(upstream.readR2ObjectBuffer).toHaveBeenCalledTimes(1));
      const prior = await Work.findById(claim.workItemId).lean();
      await approvedReport(owner, claim.workItemId, { reportId, generation: "gen-2:token-2" });
      await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
      expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ salvageReturn: {
        status: "sending", artifactGeneration: "gen-2:token-2", leaseToken: prior?.salvageReturn?.leaseToken,
      } });
      expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
    } finally {
      finishRead(PDF);
      await initialSend;
      await salvage.waitForSalvageReturnsForTests();
    }
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(upstream.uploadSalvageAppraisalReportPdf.mock.calls[0][1].bytes).toEqual(next);
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ salvageReturn: { status: "sent", artifactGeneration: "gen-2:token-2" } });
  });

  it("keeps a failed send visible and sends it again on Retry", async () => {
    const owner = String((await createUser("retry"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    upstream.uploadSalvageAppraisalReportPdf.mockRejectedValueOnce(new Auctioneer2ClientError(
      "SALVAGE_APPRAISAL_NOT_PUSHED: Auctioneer 2.0 has no push of this Salvage Appraisal to Asset Insight.",
      { statusCode: 400, code: "SALVAGE_APPRAISAL_NOT_PUSHED", upstreamStatus: 400 }
    ));

    await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });

    const failed: any = await Work.findById(claim.workItemId).lean();
    expect(failed).toMatchObject({ status: "report_created", salvageReturn: { status: "failed" } });
    expect(failed.salvageReturn.lastError).toContain("SALVAGE_APPRAISAL_NOT_PUSHED");
    const [row] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(row.salvageReturn).toMatchObject({ state: "failed", error: expect.stringContaining("no push") });

    const token = jwt.sign({ id: owner, role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" });
    const response = await request(app)
      .post(`/api/auctioneer/work-items/${claim.workItemId}/salvage-report/retry`)
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ status: "sent", salvageReturn: { state: "sent" } });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(2);
    expect(Buffer.from(upstream.uploadSalvageAppraisalReportPdf.mock.calls[1][1].bytes)).toEqual(PDF);
  });

  it("refuses Retry before the report is approved", async () => {
    const owner = String((await createUser("early"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId, { approved: false });
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    await expect(salvage.retrySalvageAppraisalReturn(claim.workItemId, owner))
      .rejects.toMatchObject({ statusCode: 409, code: "salvage_report_not_approved" });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
  });

  it("repairs a link lost after the report was created", async () => {
    const owner = String((await createUser("repair"))._id);
    const { claim } = await claimedWork(owner);
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({
      status: "sent", linkedReportModel: "SalvageReport", salvageReturn: { status: "sent" },
    });
  });

  it("leaves a Salvage report made from the dashboard alone", async () => {
    const owner = String((await createUser("dashboard"))._id);
    const reportId = await approvedReport(owner, String(new mongoose.Types.ObjectId()));
    await SalvageReport.collection.updateOne({ _id: new mongoose.Types.ObjectId(reportId) }, { $unset: { auctioneerWorkItem: 1 } });
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).resolves.toEqual({ queued: false });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
  });
});
