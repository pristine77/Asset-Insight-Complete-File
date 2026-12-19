/*
   Appraisals from Auctioneer 2.0 (owner 2026-12-03, first named Salvage
   Appraisals): offered in Incoming beside ordinary work, opened with the
   contract's details, and returned as the approved PDF.

   Owner 2026-12-04: "Just Appraisal, remove salvage", "Allow for Push to
   Asset Insight to send to Multi People" and "the multi people doing same
   report can merge" — claimed as an Asset report, pushed to several people,
   and their reports merged into one that goes back once. Work claimed as a
   Salvage report the day before still finishes that way.

   Auctioneer and R2 are mocked; nothing here reaches a real server.
*/
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Auctioneer2ClientError } from "../src/service/auctioneer2Client.js";
import { salvageReportIdFor } from "../src/utils/salvageReportId.js";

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
let AssetReport: typeof import("../src/models/asset.model.js")["default"];
let reportLink: typeof import("../src/service/auctioneerReportLinkService.js");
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

/** The legacy provider leaves out the assignment group and uses Salvage. */
async function claimedWork(owner: string) {
  upstream.listSalvageAppraisals.mockResolvedValue([appraisal()]);
  const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
  expect(row.selectedReportType).toBe("salvage");
  return { row, claim };
}

function modernAppraisal(assignees: string[], overrides: Record<string, unknown> = {}) {
  return appraisal({ assignedUsers: assignees.map((userId) => ({ userId, userName: null })), ...overrides });
}

const oid = (id: string) => new mongoose.Types.ObjectId(id);

/** An Asset report as generation, approval and (unless told otherwise) release leave it. */
async function assetReport(userId: string, fields: Record<string, unknown> = {}, options: { released?: boolean } = {}) {
  const reportId = new mongoose.Types.ObjectId();
  const base = `https://assetinsight.test/asset/${reportId}/files/v1`;
  const files = { pdf: `${base}/schedule.pdf?v=1`, docx: `${base}/report.docx`, excel: `${base}/report.xlsx`, images: `${base}/photos.zip` };
  await AssetReport.collection.insertOne({
    _id: reportId,
    user: oid(userId),
    contract_no: "826100",
    contract_key: "826100",
    status: "approved",
    release_status: options.released === false ? "pending_release" : "released",
    job_status: "done",
    preview_files: files,
    files,
    is_draft_preview: false,
    createdAt: new Date(),
    ...fields,
  });
  return String(reportId);
}

/**
 * Claims this user's offered Appraisal as an Asset report and makes its
 * report through the ordinary Incoming Asset path (context, then link).
 */
async function appraisalWithReport(owner: string, options: { released?: boolean } = {}) {
  const rows = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
  const row = rows.find((candidate: any) => candidate.kind === "salvageAppraisal")!;
  const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset");
  const details: Record<string, any> = { auctioneer_work_item_id: claim.workItemId, mixed_lots: [{ title: "Loader" }] };
  const work = await reportLink.resolveAuctioneerReportContext({ details, userId: owner, reportType: "asset" });
  const reportId = await assetReport(owner, {
    auctioneerWorkItem: work!._id, client_submission_id: details.client_submission_id, contract_no: details.contract_no,
  }, options);
  await reportLink.linkAuctioneerReport({ item: work!, userId: owner, reportType: "asset", reportId });
  return { row, claim, details, reportId };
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
  ({ default: AssetReport } = await import("../src/models/asset.model.js"));
  reportLink = await import("../src/service/auctioneerReportLinkService.js");
  integration = await import("../src/service/auctioneer2IntegrationService.js");
  salvage = await import("../src/service/auctioneerSalvageAppraisalService.js");
  ({ default: app } = await import("../src/app.js"));
});

beforeEach(async () => {
  await salvage.waitForSalvageReturnsForTests();
  await mongoose.connection.db!.dropDatabase();
  await Work.createIndexes();
  const { default: Admission } = await import("../src/models/reportSubmissionAdmission.model.js");
  await Admission.createIndexes();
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
      selectedReportType: "salvage",
      reportTypes: ["salvage"],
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
    // form keep the office's words.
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

  /* Owner 2026-12-04: "Just Appraisal, remove salvage." */
  it("is claimed as an Asset report, once, and opens with the contract's details", async () => {
    const owner = String((await createUser("claim"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    expect(row).toMatchObject({ selectedReportType: "asset", reportTypes: ["asset", "salvage"] });

    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "lotListing"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_appraisal_asset_report_required" });

    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset");
    expect(claim).toMatchObject({ cycleKey: row.cycleKey, kind: "salvageAppraisal", reportType: "asset", status: "claimed" });
    expect(await integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset")).toEqual(claim);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "lotListing"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_report_type_locked" });
    expect(await Work.countDocuments()).toBe(1);

    const saved: any = await Work.findById(claim.workItemId).lean();
    expect(saved).toMatchObject({
      kind: "salvageAppraisal", selectedReportType: "asset", status: "claimed",
      contract: { id: "contract-sa-1", contractNo: "826100", customerName: "Prairie Mutual", eventId: "event-9", location: "Regina, Saskatchewan, Canada", currency: "CAD" },
      delivery: { status: "not_ready" },
    });
    expect(saved.salvageAppraisal.items).toHaveLength(3);
    expect(saved.activeContractKey).toEqual(expect.any(String));

    const [listed] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(listed).toMatchObject({ status: "claimed", claimedByMe: true, workItemId: claim.workItemId, selectedReportType: "asset", kind: "salvageAppraisal" });

    const setup: any = await integration.getAuctioneerWorkItemSetup(claim.workItemId, owner);
    expect(setup).toMatchObject({
      kind: "salvageAppraisal", reportType: "asset", clientSubmissionId: claim.clientSubmissionId,
      requiresScheduleAItem: false, scheduleAChoices: [], lots: [], canResumeUpload: false,
      contract: { id: "contract-sa-1", contractNo: "826100", customerName: "Prairie Mutual", eventTitle: "Salvage Sale", eventDate: "2026-12-10" },
      salvageAppraisal: {
        contractNumber: "826100", taxJurisdiction: "Regina, Saskatchewan, Canada", currency: "CAD",
        customer: { company: "Prairie Mutual", address: "1 Main St, Regina, SK" },
      },
    });
    expect(setup.salvageAppraisal.items[1]).toMatchObject({ make: "Ford", odometerShowing: "182000 km" });
  });

  // Owner 2026-12-19: "Salvage is only done by one person. No need for merging."
  it("is claimed as a Salvage report by the one person it was pushed to", async () => {
    const owner = String((await createUser("solo-salvage"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });

    const claim = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
    expect(claim).toMatchObject({ cycleKey: row.cycleKey, kind: "salvageAppraisal", reportType: "salvage", status: "claimed" });
    expect(await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage")).toEqual(claim);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_report_type_locked", message: expect.stringMatching(/already opened this Appraisal as Salvage/) });
    expect(await Work.countDocuments()).toBe(1);

    const [listed] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(listed).toMatchObject({ status: "claimed", claimedByMe: true, workItemId: claim.workItemId, selectedReportType: "salvage" });
    const setup: any = await integration.getAuctioneerWorkItemSetup(claim.workItemId, owner);
    expect(setup).toMatchObject({ kind: "salvageAppraisal", reportType: "salvage", clientSubmissionId: claim.clientSubmissionId });
    expect(setup.salvageAppraisal.items).toHaveLength(3);

    // Its Salvage report is accepted for the work item and goes back once approved.
    await expect(salvage.assertSalvageAppraisalWorkForReport(claim.workItemId, owner, claim.clientSubmissionId)).resolves.toBeTruthy();
    const reportId = await approvedReport(owner, claim.workItemId);
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).resolves.toMatchObject({ queued: true });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ status: "sent", salvageReturn: { status: "sent" } });
    expect(upstream.uploadSalvageAppraisalReportPdf.mock.calls[0][1].filename).toBe("salvage-826100.pdf");
  });

  // 2026-12-19 deep check: a lost link, a report not yet approved and a PDF over 25 MB each say what to do.
  it("links a Salvage report again when its link was lost, so Incoming opens it and Send works", async () => {
    const owner = String((await createUser("relink-salvage"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    const claim: any = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
    const reportId = salvageReportIdFor(owner, claim.clientSubmissionId);
    await SalvageReport.collection.insertOne({ _id: new mongoose.Types.ObjectId(reportId) } as any);
    await approvedReport(owner, claim.workItemId, { reportId });
    // The upload answered, but the work item was never linked.
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ status: "claimed" });

    const [listed] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(listed).toMatchObject({ workItemId: claim.workItemId, reportId });
    await salvage.retrySalvageAppraisalReturn(claim.workItemId, owner);
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ status: "sent", linkedReportId: new mongoose.Types.ObjectId(reportId) });
  });

  it("tells the one person what to do while the Salvage report waits for approval, and when its PDF is over 25 MB", async () => {
    const owner = String((await createUser("wait-salvage"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    const claim: any = await integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage");
    const reportId = await approvedReport(owner, claim.workItemId, { approved: false });
    await salvage.linkSalvageReportToWorkItem(claim.workItemId, owner, reportId);
    await expect(salvage.retrySalvageAppraisalReturn(claim.workItemId, owner))
      .rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(/waiting for approval\. Once it is approved and released, press Send in Incoming/) });

    await PdfReport.updateMany({ report: reportId }, { $set: { approvalStatus: "approved", release_status: "released" } });
    upstream.readR2ObjectBuffer.mockRejectedValueOnce(new Error("R2 object exceeds the 26214400-byte read limit"));
    await salvage.retrySalvageAppraisalReturn(claim.workItemId, owner);
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({
      salvageReturn: { status: "failed", lastError: expect.stringMatching(/larger than the 25 MB Auctioneer 2\.0 accepts\. Remove some photos or appendices/) },
    });
  });

  it("keeps an Appraisal pushed to several people an Asset report, so their reports can merge", async () => {
    const owner = String((await createUser("shared-salvage"))._id);
    const other = String((await createUser("shared-salvage-2"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner, other])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    expect(row).toMatchObject({ selectedReportType: "asset", reportTypes: ["asset"] });

    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "salvage"))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_appraisal_asset_report_required", message: expect.stringMatching(/Salvage is done by one person/) });
    expect(await Work.countDocuments()).toBe(0);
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
    await expect(integration.claimAuctioneerIncoming(offer.cycleKey, owner, "asset"))
      .rejects.toMatchObject({ statusCode: 404 });
  });

  it("claims an Appraisal offered longer ago than its list is cached", async () => {
    const owner = String((await createUser("stale-cache"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const [row] = await integration.listAuctioneerIncoming(true, owner, { includeSalvage: true });
    salvage.clearSalvageAppraisalCacheForUser(owner);
    await expect(integration.claimAuctioneerIncoming(row.cycleKey, owner, "asset"))
      .resolves.toMatchObject({ kind: "salvageAppraisal", reportType: "asset" });
  });

  it("keeps Appraisal work out of lot deliveries and continuations", async () => {
    const owner = String((await createUser("deliveries"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const { claim, reportId } = await appraisalWithReport(owner, { released: false });
    expect(await integration.listAuctioneerDeliveries(owner)).toEqual([]);
    await expect(integration.getAuctioneerDeliverySummary(claim.workItemId, owner))
      .rejects.toMatchObject({ statusCode: 404 });
    await expect(integration.queueAuctioneerDelivery(claim.workItemId, owner, { destination: "LottingBoard" }))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_salvage_returns_on_approval" });
    await expect(integration.continueAuctioneerWorkItem(claim.workItemId, owner, { reportId }))
      .rejects.toMatchObject({ statusCode: 409, code: "auctioneer_appraisal_single_report" });
    await integration.refreshAuctioneerDeliveryReadinessForReport(reportId);
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ delivery: { status: "not_ready" } });
  });
});

describe("An Appraisal's Asset report goes back to the contract (owner 2026-12-04)", () => {
  it("opens with Auctioneer's contract number and goes back once, after approval and release", async () => {
    const owner = String((await createUser("asset-send"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([owner])]);
    const { claim, details, reportId } = await appraisalWithReport(owner, { released: false });

    // The ordinary Incoming Asset path fills the report from the contract.
    expect(details).toMatchObject({
      contract_no: "826100", client_name: "Prairie Mutual", owner_name: "Prairie Mutual", prepared_for: "Prairie Mutual",
      effective_date: "2026-12-10", location: "Regina, Saskatchewan, Canada", currency: "CAD",
      client_submission_id: claim.clientSubmissionId,
    });
    expect(details.mixed_lots[0].source_key).toBe(`${claim.workItemId}:unknown:1`);
    expect(await Work.findById(claim.workItemId).lean()).toMatchObject({ status: "report_created", linkedReportModel: "AssetReport" });
    const [waiting] = await integration.listAuctioneerIncoming(false, owner, { includeSalvage: true });
    expect(waiting).toMatchObject({ status: "report_created", reportId, salvageReturn: { state: "awaiting_approval" } });

    // Approved but not released: nothing goes yet.
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true }))
      .resolves.toMatchObject({ queued: false, reason: expect.stringContaining("not released") });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();

    await AssetReport.collection.updateOne({ _id: oid(reportId) }, { $set: { release_status: "released" } });
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true }))
      .resolves.toMatchObject({ queued: true, workItemId: claim.workItemId });

    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    const [contractId, pdf, completedBy] = upstream.uploadSalvageAppraisalReportPdf.mock.calls[0];
    expect(contractId).toBe("contract-sa-1");
    expect(Buffer.from(pdf.bytes)).toEqual(PDF);
    expect(pdf.filename).toBe("appraisal-826100.pdf");
    expect(completedBy).toBe("Salvage asset-send");
    expect(upstream.readR2ObjectBuffer).toHaveBeenCalledWith("asset-insight-test", `asset/${reportId}/files/v1/schedule.pdf`, 25 * 1024 * 1024);
    const sent: any = await Work.findById(claim.workItemId).lean();
    expect(sent).toMatchObject({ status: "sent", delivery: { status: "sent" }, salvageReturn: { status: "sent", attempts: 1 } });
    expect(String(sent.salvageReturn.reportId)).toBe(reportId);
    expect(sent.activeContractKey).toBeUndefined();

    // Approving or releasing again sends nothing more.
    await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
  });

  // Owner 2026-12-05: "we need to send them back like lot listing, Asset".
  it("waits for its user to send it from Incoming once approved and released", async () => {
    const owner = await createUser("user-sends");
    const ownerId = String(owner._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([ownerId])]);
    const { claim, reportId } = await appraisalWithReport(ownerId, { released: false });
    const authorization = `Bearer ${jwt.sign({ id: ownerId, role: "user" }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`;
    const incoming = async () => (await request(app).get("/api/auctioneer/incoming?includeSalvage=1&refresh=true")
      .set("Authorization", authorization)).body.data.find((row: any) => row.workItemId === claim.workItemId);

    // Approved, not released: not ready, and Send says why.
    expect(await incoming()).toMatchObject({ status: "report_created", salvageReturn: { state: "awaiting_approval" } });
    const early = await request(app).post(`/api/auctioneer/work-items/${claim.workItemId}/salvage-report/send`).set("Authorization", authorization);
    expect(early.status).toBe(409);
    expect(early.body.message || early.body.error?.message).toContain("not released");

    // Release sends nothing by itself; Incoming then offers Send.
    const { releaseReportGroupById } = await import("../src/service/reportReleaseService.js");
    // The fields a real Asset report has, so the release path can save it.
    await AssetReport.collection.updateOne({ _id: oid(reportId) }, { $set: { grouping_mode: "mixed", imageUrls: [] } });
    await releaseReportGroupById(reportId, { _id: owner._id, role: "admin" }, { isAdmin: true });
    await salvage.waitForSalvageReturnsForTests();
    expect(await AssetReport.collection.findOne({ _id: oid(reportId) })).toMatchObject({ release_status: "released" });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
    expect(await incoming()).toMatchObject({ status: "report_created", salvageReturn: { state: "ready" } });

    // The user's Send uploads it once and finishes the work.
    const sent = await request(app).post(`/api/auctioneer/work-items/${claim.workItemId}/salvage-report/send`).set("Authorization", authorization);
    expect(sent.status).toBe(200);
    expect(sent.body.data).toMatchObject({ workItemId: claim.workItemId, status: "sent", salvageReturn: { state: "sent", attempts: 1 } });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(upstream.uploadSalvageAppraisalReportPdf.mock.calls[0][0]).toBe("contract-sa-1");

    // Sending again sends nothing more.
    const again = await request(app).post(`/api/auctioneer/work-items/${claim.workItemId}/salvage-report/send`).set("Authorization", authorization);
    expect(again.status).toBe(200);
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
  });

  it("offers Send on the merged report's people once the merged report is approved and released", async () => {
    const first = String((await createUser("send-merge-a"))._id);
    const second = String((await createUser("send-merge-b"))._id);
    upstream.listSalvageAppraisals.mockImplementation(async () => [modernAppraisal([first, second])]);
    const mine = await appraisalWithReport(first, { released: false });
    const theirs = await appraisalWithReport(second, { released: false });
    const merged = await assetReport(first, { is_merged_report: true, merged_from_report_ids: [oid(mine.reportId), oid(theirs.reportId)] }, { released: false });
    const rowFor = async (userId: string, workItemId: string) =>
      (await integration.listAuctioneerIncoming(true, userId, { includeSalvage: true })).find((row: any) => row.workItemId === workItemId);

    expect(await rowFor(second, theirs.claim.workItemId)).toMatchObject({ salvageReturn: { state: "awaiting_approval" } });
    await AssetReport.collection.updateOne({ _id: oid(merged) }, { $set: { release_status: "released" } });
    expect(await rowFor(second, theirs.claim.workItemId)).toMatchObject({ salvageReturn: { state: "ready" } });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();

    const sent = await salvage.retrySalvageAppraisalReturn(theirs.claim.workItemId, second);
    expect(sent).toMatchObject({ status: "sent" });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(await rowFor(first, mine.claim.workItemId)).toMatchObject({ status: "sent", salvageReturn: { state: "sent" } });
  });

  it("leaves an ordinary Asset report alone", async () => {
    const owner = String((await createUser("asset-ordinary"))._id);
    const reportId = await assetReport(owner, { auctioneerWorkItem: new mongoose.Types.ObjectId(), client_submission_id: "auctioneer2-x" });
    await expect(salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true })).resolves.toEqual({ queued: false });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
  });

  it("sends a report merged from two people's Appraisal reports once and finishes both", async () => {
    const first = String((await createUser("merge-a"))._id);
    const second = String((await createUser("merge-b"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([appraisal({ assignedUsers: [
      { userId: first, userName: "Salvage merge-a" }, { userId: second, userName: "Salvage merge-b" },
    ] })]);
    const mine = await appraisalWithReport(first, { released: false });
    const theirs = await appraisalWithReport(second, { released: false });
    // Each person sees who else it went to.
    expect(mine.row.alsoWith).toEqual([{ id: second, name: "Salvage merge-b" }]);
    expect(theirs.row.alsoWith).toEqual([{ id: first, name: "Salvage merge-a" }]);
    expect(mine.claim.workItemId).not.toBe(theirs.claim.workItemId);

    const merged = await assetReport(first, {
      is_merged_report: true, merged_from_report_ids: [oid(mine.reportId), oid(theirs.reportId)], client_submission_id: "merge:request-1",
    });

    // A source report released after the merge does not go back by itself.
    await AssetReport.collection.updateMany({ _id: { $in: [oid(mine.reportId), oid(theirs.reportId)] } }, { $set: { release_status: "released" } });
    await expect(salvage.queueSalvageAppraisalReturnForReport(mine.reportId, { awaitSend: true }))
      .resolves.toMatchObject({ queued: false, reason: expect.stringContaining("merged into another report") });
    await expect(salvage.queueSalvageAppraisalReturnForReport(theirs.reportId, { awaitSend: true }))
      .resolves.toMatchObject({ queued: false });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();

    await expect(salvage.queueSalvageAppraisalReturnForReport(merged, { awaitSend: true }))
      .resolves.toMatchObject({ queued: true, workItemId: mine.claim.workItemId });

    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    const [contractId, pdf, completedBy] = upstream.uploadSalvageAppraisalReportPdf.mock.calls[0];
    expect(contractId).toBe("contract-sa-1");
    expect(pdf.filename).toBe("appraisal-826100.pdf");
    expect(completedBy).toBe("Salvage merge-a, Salvage merge-b");
    expect(upstream.readR2ObjectBuffer).toHaveBeenCalledWith("asset-insight-test", `asset/${merged}/files/v1/schedule.pdf`, 25 * 1024 * 1024);

    const carrier: any = await Work.findById(mine.claim.workItemId).lean();
    const other: any = await Work.findById(theirs.claim.workItemId).lean();
    expect(carrier).toMatchObject({ status: "sent", delivery: { status: "sent" }, salvageReturn: { status: "sent", attempts: 1 } });
    expect(String(carrier.salvageReturn.reportId)).toBe(merged);
    expect(other).toMatchObject({ status: "sent", delivery: { status: "sent" }, salvageReturn: { status: "sent", folderFileId: "folder-1" } });
    expect(String(other.salvageReturn.sentWithWorkItemId)).toBe(mine.claim.workItemId);
    expect(other.activeContractKey).toBeUndefined();

    // Nothing more goes, whichever report is approved or released again.
    for (const reportId of [merged, mine.reportId, theirs.reportId]) {
      await salvage.queueSalvageAppraisalReturnForReport(reportId, { awaitSend: true });
    }
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);

    const [row] = await integration.listAuctioneerIncoming(true, second, { includeSalvage: true });
    expect(row).toMatchObject({ status: "sent", workItemId: theirs.claim.workItemId, salvageReturn: { state: "sent", withAnotherReport: true } });
  });

  it("finishes everyone with the first report that goes back; a later one sends nothing", async () => {
    const first = String((await createUser("first-a"))._id);
    const second = String((await createUser("first-b"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second])]);
    const mine = await appraisalWithReport(first);
    const theirs = await appraisalWithReport(second, { released: false });

    await expect(salvage.queueSalvageAppraisalReturnForReport(mine.reportId, { awaitSend: true })).resolves.toMatchObject({ queued: true });
    expect(await Work.findById(theirs.claim.workItemId).lean()).toMatchObject({ status: "sent", salvageReturn: { status: "sent" } });

    await AssetReport.collection.updateOne({ _id: oid(theirs.reportId) }, { $set: { release_status: "released" } });
    await expect(salvage.queueSalvageAppraisalReturnForReport(theirs.reportId, { awaitSend: true }))
      .resolves.toMatchObject({ queued: false, reason: expect.stringContaining("already went back") });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
  });

  it("serializes separately released PDFs from two appraisers and returns only one", async () => {
    const first = String((await createUser("parallel-a"))._id);
    const second = String((await createUser("parallel-b"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second])]);
    const mine = await appraisalWithReport(first);
    const theirs = await appraisalWithReport(second);

    let complete!: (value: { folderFileId: string; fileUrl: string; alreadyStored: boolean }) => void;
    const response = new Promise<{ folderFileId: string; fileUrl: string; alreadyStored: boolean }>((resolve) => { complete = resolve; });
    upstream.uploadSalvageAppraisalReportPdf.mockReturnValueOnce(response);
    const sendFirst = salvage.queueSalvageAppraisalReturnForReport(mine.reportId, { awaitSend: true });
    let sendSecond: ReturnType<typeof salvage.queueSalvageAppraisalReturnForReport> | undefined;
    try {
      await vi.waitFor(() => expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1));
      sendSecond = salvage.queueSalvageAppraisalReturnForReport(theirs.reportId, { awaitSend: true });
      await vi.waitFor(async () => expect(await Work.findById(theirs.claim.workItemId).lean())
        .toMatchObject({ salvageReturn: { status: "pending" } }));
      expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    } finally {
      complete({ folderFileId: "folder-1", fileUrl: "https://files.example/826100.pdf", alreadyStored: false });
      await Promise.all([sendFirst, sendSecond]);
    }
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(await Work.findById(theirs.claim.workItemId).lean()).toMatchObject({
      status: "sent",
      salvageReturn: { attempts: 0, sentWithWorkItemId: oid(mine.claim.workItemId) },
    });
  });

  it("keeps a different PDF out when the first appraiser's upload is ambiguous", async () => {
    const first = String((await createUser("ambiguous-a"))._id);
    const second = String((await createUser("ambiguous-b"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second])]);
    const mine = await appraisalWithReport(first);
    const theirs = await appraisalWithReport(second);
    upstream.uploadSalvageAppraisalReportPdf.mockRejectedValueOnce(new Auctioneer2ClientError("Lost upload reply.", {
      statusCode: 502, code: "auctioneer2_unreachable", ambiguousWrite: true,
    }));
    await salvage.queueSalvageAppraisalReturnForReport(mine.reportId, { awaitSend: true });
    await salvage.queueSalvageAppraisalReturnForReport(theirs.reportId, { awaitSend: true });

    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
    expect(await Work.findById(theirs.claim.workItemId).lean()).toMatchObject({
      status: "report_created",
      salvageReturn: { status: "failed" },
    });
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second], { status: "completed" })]);
    await salvage.retrySalvageAppraisalReturn(mine.claim.workItemId, first);
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(2);
    expect(upstream.uploadSalvageAppraisalReportPdf.mock.calls[1][2]).toBe("Salvage ambiguous-a");
    expect(await Work.findById(theirs.claim.workItemId).lean()).toMatchObject({
      status: "sent",
      salvageReturn: { sentWithWorkItemId: oid(mine.claim.workItemId) },
    });
  });

  it("does not mark a later push sent from an earlier PDF on the same contract", async () => {
    const first = String((await createUser("push-a"))._id);
    const second = String((await createUser("push-b"))._id);
    upstream.listSalvageAppraisals.mockImplementation(async (userId: string) => [userId === first
      ? modernAppraisal([first, second])
      : modernAppraisal([first, second], { sentAt: "2026-12-04T10:00:00.000Z" })]);
    const older = await appraisalWithReport(first);
    const newer = await appraisalWithReport(second);

    await salvage.queueSalvageAppraisalReturnForReport(older.reportId, { awaitSend: true });
    expect(await Work.findById(newer.claim.workItemId).lean()).toMatchObject({ status: "report_created" });

    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second], {
      sentAt: "2026-12-04T10:00:00.000Z", status: "completed",
    })]);
    const [row] = await integration.listAuctioneerIncoming(true, second, { includeSalvage: true });
    expect(row).toMatchObject({ status: "report_created", workItemId: newer.claim.workItemId });
    await salvage.queueSalvageAppraisalReturnForReport(newer.reportId, { awaitSend: true });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
  });

  it("returns the outermost merged report rather than an intermediate merge", async () => {
    const first = String((await createUser("nested-a"))._id);
    const second = String((await createUser("nested-b"))._id);
    const third = String((await createUser("nested-c"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second, third])]);
    const mine = await appraisalWithReport(first, { released: false });
    const next = await appraisalWithReport(second, { released: false });
    const last = await appraisalWithReport(third, { released: false });
    const intermediate = await assetReport(first, {
      is_merged_report: true, merged_from_report_ids: [oid(mine.reportId), oid(next.reportId)],
    });
    const final = await assetReport(first, {
      is_merged_report: true, merged_from_report_ids: [oid(intermediate), oid(last.reportId)],
    });

    await expect(salvage.queueSalvageAppraisalReturnForReport(intermediate, { awaitSend: true }))
      .resolves.toMatchObject({ queued: false, reason: expect.stringContaining("merged into") });
    expect(upstream.uploadSalvageAppraisalReportPdf).not.toHaveBeenCalled();
    await salvage.queueSalvageAppraisalReturnForReport(final, { awaitSend: true });
    expect(upstream.readR2ObjectBuffer).toHaveBeenCalledWith(
      "asset-insight-test", `asset/${final}/files/v1/schedule.pdf`, 25 * 1024 * 1024,
    );
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(1);
  });

  it("sends the merged report on Retry from a person whose report was merged", async () => {
    const first = String((await createUser("retry-merge-a"))._id);
    const second = String((await createUser("retry-merge-b"))._id);
    upstream.listSalvageAppraisals.mockResolvedValue([modernAppraisal([first, second])]);
    const mine = await appraisalWithReport(first, { released: false });
    const theirs = await appraisalWithReport(second, { released: false });
    const merged = await assetReport(first, {
      is_merged_report: true, merged_from_report_ids: [oid(mine.reportId), oid(theirs.reportId)], client_submission_id: "merge:request-2",
    });
    upstream.uploadSalvageAppraisalReportPdf.mockRejectedValueOnce(new Auctioneer2ClientError(
      "SALVAGE_APPRAISAL_NOT_PUSHED: Auctioneer 2.0 has no push of this Appraisal to Asset Insight.",
      { statusCode: 400, code: "SALVAGE_APPRAISAL_NOT_PUSHED", upstreamStatus: 400 }
    ));
    await salvage.queueSalvageAppraisalReturnForReport(merged, { awaitSend: true });
    expect(await Work.findById(mine.claim.workItemId).lean()).toMatchObject({ status: "report_created", salvageReturn: { status: "failed" } });

    const retried = await salvage.retrySalvageAppraisalReturn(theirs.claim.workItemId, second);

    expect(retried).toMatchObject({ status: "sent", salvageReturn: { state: "sent", withAnotherReport: true } });
    expect(upstream.uploadSalvageAppraisalReportPdf).toHaveBeenCalledTimes(2);
    expect(await Work.findById(mine.claim.workItemId).lean()).toMatchObject({ status: "sent", salvageReturn: { status: "sent" } });
  });
});

describe("Work claimed as a Salvage report (2026-12-03) still goes back to the contract", () => {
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
