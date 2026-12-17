import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import User from "../src/models/user.model.js";

vi.mock("dotenv", () => ({ config: () => ({}), default: { config: () => ({}) } }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: {} }));
const recover = vi.hoisted(() => vi.fn());
vi.mock("../src/service/auctioneerReportRecovery.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/auctioneerReportRecovery.js")>(),
  recoverAuctioneerReport: recover,
}));

const app = express();
const reportId = new mongoose.Types.ObjectId().toHexString();
const revision = "a".repeat(64);
const check = { reportType: "lotListing", action: "check" };
const reconnect = { ...check, action: "reconnect", revision };
const send = { ...reconnect, action: "send", destination: "LottingBoard" };
const operations = { ...send, reportType: "asset", destination: "OpToDoBoard" };
const ids = { user: "", admin: "", blocked: "", superadmin: "" };
let mongo: MongoMemoryServer;

function post(body: object, as: keyof typeof ids | null = "superadmin", id = reportId) {
  const req = request(app).post(`/api/admin/reports/${id}/auctioneer-recovery`);
  if (as) {
    // A stale token can claim superadmin even after a demotion or block.
    const token = jwt.sign({ id: ids[as], role: "superadmin" }, process.env.JWT_SECRET!);
    req.set("Authorization", `Bearer ${token}`);
  }
  return req.send(body);
}

beforeAll(async () => {
  vi.stubEnv("RESEND_API_KEY", "re_recovery_test_only");
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const { default: router } = await import("../src/routes/admin.routes.js");
  app.use(express.json());
  app.use("/api/admin", router);
  for (const name of Object.keys(ids) as (keyof typeof ids)[]) {
    const { insertedId } = await User.collection.insertOne({
      email: `${name}@example.test`, role: name === "blocked" ? "superadmin" : name, isBlocked: name === "blocked",
    });
    ids[name] = insertedId.toString();
  }
});
beforeEach(() => { recover.mockReset(); });
afterAll(async () => {
  await mongoose.disconnect();
  await mongo?.stop();
  vi.unstubAllEnvs();
});

describe("superadmin Auctioneer report recovery", () => {
  it.each([check, reconnect, send])("protects $action using current account status", async (body) => {
    await post(body, null).expect(401);
    for (const role of ["user", "admin", "blocked"] as const) await post(body, role).expect(403);
    expect(recover).not.toHaveBeenCalled();
  });

  it("rejects invalid IDs, overrides, stale request shapes and invalid send settings", async () => {
    await post(check, "superadmin", "invalid").expect(400);
    for (const body of [
      [], { ...check, reportType: "salvage" }, { ...check, action: "force" }, { ...check, actor: ids.user },
      { ...reconnect, revision: undefined }, { ...reconnect, revision: "z".repeat(64) },
      { ...reconnect, destination: "LottingBoard" }, { ...send, revision: revision.slice(1) },
      { ...send, destination: "other" }, { ...send, opTaskDescription: "unexpected" },
      operations, { ...operations, opTaskDescription: "  " }, { ...operations, opTaskDescription: "x".repeat(2001) },
    ]) await post(body).expect(400);
    expect(recover).not.toHaveBeenCalled();
  });

  it.each([check, reconnect, send, { ...operations, opTaskDescription: "  Check VIN  " }])(
    "passes $action for $reportType to the service exactly once as the signed-in superadmin",
    async (body) => {
      const data = { revision };
      recover.mockResolvedValueOnce(data);
      await post(body, "superadmin", reportId.toUpperCase())
        .expect("Cache-Control", "no-store")
        .expect(body.action === "send" ? 202 : 200, { success: true, data });
      expect(recover).toHaveBeenCalledExactlyOnceWith({
        ...body, reportId, actor: ids.superadmin,
        ...("opTaskDescription" in body ? { opTaskDescription: "Check VIN" } : {}),
      });
    }
  );

  it("reports safe conflicts and never leaks or retries unconfirmed writes", async () => {
    const { AuctioneerRecoveryError } = await import("../src/service/auctioneerReportRecovery.js");
    recover.mockRejectedValueOnce(new AuctioneerRecoveryError("Report has changed."))
      .mockRejectedValueOnce(new Error("private provider response"));
    await post(reconnect).expect(409, { success: false, message: "Report has changed." });
    const response = await post(send).expect(503);
    expect(response.body).toMatchObject({ success: false, message: expect.stringMatching(/check.*before retrying/i) });
    expect(response.text).not.toContain("private provider response");
    expect(recover).toHaveBeenCalledTimes(2);
  });
});
