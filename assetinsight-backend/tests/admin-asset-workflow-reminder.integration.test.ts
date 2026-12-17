import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const sendEmail = vi.hoisted(() => vi.fn());
vi.mock("../src/utils/sendVerificationEmail.js", async (load) => ({
  ...await load<typeof import("../src/utils/sendVerificationEmail.js")>(),
  sendTransactionalEmail: sendEmail,
}));

let mongo: MongoMemoryServer;
let app: Awaited<typeof import("../src/app.js")>["default"];
let User: typeof import("../src/models/user.model.js")["default"];
let Asset: typeof import("../src/models/asset.model.js")["default"];

const owner = new mongoose.Types.ObjectId();
const approver = new mongoose.Types.ObjectId();
const releaseManager = new mongoose.Types.ObjectId();
const admin = new mongoose.Types.ObjectId();
const superadmin = new mongoose.Types.ObjectId();

const headers = (actor: mongoose.Types.ObjectId) => ({
  Authorization: `Bearer ${jwt.sign({ id: String(actor) }, process.env.JWT_SECRET!, { expiresIn: "30m" })}`,
});

function send(id: unknown, stage: "approval" | "release", manager: unknown, actor = superadmin) {
  return request(app).post(`/api/admin/reports/${id}/workflow-reminder`)
    .set(headers(actor)).send({ stage, expectedManagerId: String(manager) });
}

function report(overrides: Record<string, unknown> = {}) {
  return Asset.create({
    user: owner, status: "pending_approval", job_status: "done", approval_assigned_to: approver,
    grouping_mode: "single_lot", contract_no: "WORKFLOW<&>",
    preview_files: { docx: "https://example.test/report.docx", excel: "https://example.test/report.xlsx", images: "https://example.test/images.zip" },
    ...overrides,
  });
}

beforeAll(async () => {
  process.env.DEVICE_APPROVAL_ENFORCEMENT = "off";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  ({ default: app } = await import("../src/app.js"));
  ({ default: User } = await import("../src/models/user.model.js"));
  ({ default: Asset } = await import("../src/models/asset.model.js"));
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  sendEmail.mockReset().mockResolvedValue("delivery-fixture");
  await User.collection.insertMany([
    { _id: owner, username: "Report owner", email: "owner@example.test", role: "user", isVerified: true, reportApprover: approver, releaseManager },
    { _id: approver, username: "Approval manager", email: "approver@example.test", role: "admin" },
    { _id: releaseManager, username: "Release manager", email: "release@example.test", role: "user" },
    { _id: admin, username: "Administrator", email: "admin@example.test", role: "admin" },
    { _id: superadmin, username: "Superadmin", email: "superadmin@example.test", role: "superadmin" },
  ]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

it("binds approval reminders to the saved manager and respects approval access", async () => {
  const saved = await report();
  expect((await request(app).post(`/api/admin/reports/${saved._id}/workflow-reminder`)).status).toBe(401);
  expect((await send(saved._id, "approval", approver, owner)).status).toBe(403);
  expect((await send(saved._id, "approval", approver, admin)).status).toBe(403);
  expect((await send(saved._id, "approval", releaseManager)).status).toBe(409);
  expect((await send(saved._id, "release", releaseManager)).status).toBe(409);
  expect(sendEmail).not.toHaveBeenCalled();

  const response = await send(saved._id, "approval", approver);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({ sent: true, message: "Reminder emailed to Approval manager." });
  expect(sendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    to: "approver@example.test", htmlContent: expect.stringContaining("/approvals"),
  }));
  expect(sendEmail.mock.calls[0][0].htmlContent).toContain("WORKFLOW&lt;&amp;&gt;");
  expect(await Asset.findById(saved._id).lean()).toMatchObject({
    status: "pending_approval", approval_assigned_to: approver, updatedAt: saved.updatedAt,
  });
});

it("shows configured names in the Asset preview list, drawer and admin data view", async () => {
  const saved = await report({ status: "preview", approval_assigned_to: null });
  const expected = {
    approval_manager_name: "Approval manager", approval_manager_assignment: "configured", approval_manager_id: null,
    release_manager_name: "Release manager", release_manager_assignment: "configured", release_manager_id: null,
    workflow_reminder_stage: null,
  };
  const [list, drawer, full, employee] = await Promise.all([
    request(app).get("/api/admin/preview-reports?reportType=Asset").set(headers(admin)),
    request(app).get(`/api/admin/preview-reports/${saved._id}`).set(headers(admin)),
    request(app).get(`/api/admin/reports/${saved._id}/preview`).set(headers(superadmin)),
    request(app).get(`/api/reports/${saved._id}/preview`).set(headers(owner)),
  ]);
  for (const response of [list, drawer, full, employee]) expect(response.status, JSON.stringify(response.body)).toBe(200);
  expect(list.body.items.find((item: any) => item.id === String(saved._id))).toMatchObject(expected);
  expect(drawer.body.report).toMatchObject(expected);
  expect(full.body).toMatchObject(expected);
  expect(employee.body).not.toHaveProperty("approval_manager_name");
  expect(employee.body).not.toHaveProperty("release_manager_name");
  expect(sendEmail).not.toHaveBeenCalled();
});

it("keeps a waiting preview's saved assignment authoritative", async () => {
  const saved = await report({ approval_assigned_to: admin });
  const detail = () => request(app).get(`/api/admin/preview-reports/${saved._id}`).set(headers(superadmin));
  expect((await detail()).body.report).toMatchObject({
    approval_manager_name: "Administrator", approval_manager_assignment: "assigned", workflow_reminder_stage: "approval",
  });
  await Asset.updateOne({ _id: saved._id }, { $set: { approval_assigned_to: null, status: "approved", release_status: "pending_release" } });
  expect((await detail()).body.report).toMatchObject({
    approval_manager_name: null, release_manager_name: null, release_manager_id: null, workflow_reminder_stage: null,
  });
  expect(sendEmail).not.toHaveBeenCalled();
});

it("reminds the saved release manager only after approval, with a separate cooldown", async () => {
  const saved = await report();
  expect((await send(saved._id, "approval", approver)).status).toBe(200);
  await Asset.updateOne({ _id: saved._id }, { $set: {
    status: "approved", release_status: "pending_release", release_assigned_to: releaseManager,
  } });
  expect((await send(saved._id, "approval", approver)).status).toBe(409);
  expect((await send(saved._id, "release", releaseManager, admin)).status).toBe(200);
  expect(sendEmail.mock.calls[1][0]).toMatchObject({ to: "release@example.test", htmlContent: expect.stringContaining("/releases") });
  const cooldown = await send(saved._id, "release", releaseManager);
  expect(cooldown.status).toBe(429);
  expect(Number(cooldown.headers["retry-after"])).toBeGreaterThan(0);
  expect(sendEmail).toHaveBeenCalledTimes(2);
});

it("allows one delivery for simultaneous admin clicks", async () => {
  const saved = await report();
  const attempts = await Promise.all([send(saved._id, "approval", approver), send(saved._id, "approval", approver, approver)]);
  expect(attempts.filter(result => result.status === 200)).toHaveLength(1);
  expect(attempts.some(result => result.status === 409 || result.status === 429)).toBe(true);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

it("reuses the provider key after an unconfirmed send", async () => {
  const saved = await report();
  sendEmail.mockResolvedValueOnce(null);
  expect((await send(saved._id, "approval", approver)).status).toBe(502);
  expect((await send(saved._id, "approval", approver)).status).toBe(429);
  await Asset.collection.updateOne({ _id: saved._id }, { $set: { "workflow_reminders.approval.attemptedAt": new Date(Date.now() - 65_000) } });
  expect((await send(saved._id, "approval", approver)).status).toBe(200);
  expect(sendEmail.mock.calls[0][0].idempotencyKey).toBe(sendEmail.mock.calls[1][0].idempotencyKey);
});

it("does not reuse an unconfirmed email key after the address changes", async () => {
  const saved = await report();
  sendEmail.mockResolvedValueOnce(null);
  expect((await send(saved._id, "approval", approver)).status).toBe(502);
  await Asset.collection.updateOne({ _id: saved._id }, { $set: { "workflow_reminders.approval.attemptedAt": new Date(Date.now() - 65_000) } });
  await User.updateOne({ _id: approver }, { $set: { email: "new-approver@example.test" } });
  expect((await send(saved._id, "approval", approver)).status).toBe(429);
  expect(sendEmail).toHaveBeenCalledTimes(1);
});

it("rejects in-flight, archived, released, unassigned, and unavailable-manager reports", async () => {
  const [processing, archived, released, unassigned, ready] = await Promise.all([
    report({ job_status: "processing" }), report({ adminArchivedAt: new Date() }),
    report({ status: "approved", release_status: "released", release_assigned_to: releaseManager }),
    report({ approval_assigned_to: null }), report(),
  ]);
  expect((await send(processing._id, "approval", approver)).status).toBe(409);
  expect((await send(archived._id, "approval", approver)).status).toBe(404);
  expect((await send(released._id, "release", releaseManager)).status).toBe(409);
  expect((await send(unassigned._id, "approval", approver)).status).toBe(409);
  await User.updateOne({ _id: approver }, { $set: { isBlocked: true } });
  expect((await send(ready._id, "approval", approver)).status).toBe(409);
  expect(sendEmail).not.toHaveBeenCalled();
});
