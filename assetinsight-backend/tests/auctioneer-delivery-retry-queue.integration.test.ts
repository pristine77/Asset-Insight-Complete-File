import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import ReportJob from "../src/models/reportJob.model.js";
import AuctioneerWorkItem from "../src/models/auctioneerWorkItem.model.js";
import { AuctioneerDeliveryRetryLater } from "../src/service/auctioneer2DeliveryError.js";
import { createMongoReportJob, startMongoReportWorker } from "../src/utils/reportJobMongoQueue.js";

/*
   A send that waits to try again by itself (A SEND TRIES AGAIN BY ITSELF,
   service/auctioneer2DeliveryError.ts): the job queue gives it one more run,
   not before the time the send chose, and leaves the send's own waiting state
   and reason alone.
*/

let mongo: MongoMemoryServer;

const originalWorkerEnvironment = {
  REPORT_QUEUE_BACKEND: process.env.REPORT_QUEUE_BACKEND,
  REPORT_JOB_CONCURRENCY: process.env.REPORT_JOB_CONCURRENCY,
  REPORT_JOB_POLL_MS: process.env.REPORT_JOB_POLL_MS,
  REPORT_JOB_LEASE_MS: process.env.REPORT_JOB_LEASE_MS,
  REPORT_JOB_HEARTBEAT_MS: process.env.REPORT_JOB_HEARTBEAT_MS,
};

const TIMEOUT_MESSAGE = "Auctioneer 2.0 did not respond before the timeout.";

beforeAll(async () => {
  process.env.REPORT_QUEUE_BACKEND = "mongo";
  process.env.REPORT_JOB_CONCURRENCY = "2";
  process.env.REPORT_JOB_POLL_MS = "10";
  process.env.REPORT_JOB_LEASE_MS = "600000";
  process.env.REPORT_JOB_HEARTBEAT_MS = "60000";
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

beforeEach(async () => {
  await mongoose.connection.db!.dropDatabase();
  await ReportJob.syncIndexes();
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
  for (const [key, value] of Object.entries(originalWorkerEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function deliveryJob(delivery: Record<string, unknown>) {
  // Only the fields the queue reads; the send itself is the handler below.
  const workItemId = new mongoose.Types.ObjectId();
  await AuctioneerWorkItem.collection.insertOne({ _id: workItemId, delivery });
  const job = await createMongoReportJob({
    type: "auctioneer-delivery",
    reportId: new mongoose.Types.ObjectId().toString(),
    payload: { workItemId: String(workItemId) },
    idempotencyKey: `auctioneer-delivery:${workItemId}:hash`,
    maxAttempts: 1,
    priority: 5,
  });
  return { workItemId, jobId: job._id };
}

describe.sequential("The job queue runs a waiting Auctioneer send again", () => {
  it("runs it once more, not before its retry time, and keeps the send's own state", async () => {
    const { workItemId, jobId } = await deliveryJob({ status: "queued" });
    const runs: Array<{ attempts: number; at: number }> = [];
    let retryAt = new Date(0);
    const handler = vi.fn(async (job: any) => {
      runs.push({ attempts: job.attempts, at: Date.now() });
      if (runs.length > 1) return;
      retryAt = new Date(Date.now() + 600);
      // The send saves its waiting state itself before it throws.
      await AuctioneerWorkItem.collection.updateOne({ _id: workItemId }, {
        $set: { "delivery.status": "queued", "delivery.retryAt": retryAt, "delivery.lastError": TIMEOUT_MESSAGE },
      });
      throw new AuctioneerDeliveryRetryLater(TIMEOUT_MESSAGE, retryAt);
    });
    const abortController = new AbortController();
    const worker = startMongoReportWorker({ "auctioneer-delivery": handler }, { signal: abortController.signal });

    try {
      await vi.waitFor(async () => {
        expect(await ReportJob.findById(jobId).lean()).toMatchObject({ status: "queued", attempts: 1, maxAttempts: 2, runAfter: retryAt });
      }, { timeout: 5_000, interval: 10 });
      const waiting = await AuctioneerWorkItem.collection.findOne({ _id: workItemId });
      // Not overwritten with the queue's generic retry wording.
      expect(waiting?.delivery).toMatchObject({ status: "queued", lastError: TIMEOUT_MESSAGE, retryAt });

      await vi.waitFor(async () => {
        expect((await ReportJob.findById(jobId).lean())?.status).toBe("completed");
      }, { timeout: 5_000, interval: 10 });
      expect(runs.map((run) => run.attempts)).toEqual([1, 2]);
      expect(runs[1].at).toBeGreaterThanOrEqual(retryAt.getTime());
    } finally {
      abortController.abort();
      await worker;
    }
  });

  it("still fails a send at once for any other error, and clears an old retry time", async () => {
    const { workItemId, jobId } = await deliveryJob({ status: "sending", retryAt: new Date(Date.now() - 60_000), lastError: TIMEOUT_MESSAGE });
    const handler = vi.fn(async () => {
      throw new Error("The linked Asset Insight report could not be found.");
    });
    const abortController = new AbortController();
    const worker = startMongoReportWorker({ "auctioneer-delivery": handler }, { signal: abortController.signal });

    try {
      await vi.waitFor(async () => {
        expect((await AuctioneerWorkItem.collection.findOne({ _id: workItemId }))?.delivery).toMatchObject({
          status: "failed",
          lastError: "The linked Asset Insight report could not be found.",
        });
      }, { timeout: 5_000, interval: 10 });
      const failed = await AuctioneerWorkItem.collection.findOne({ _id: workItemId });
      expect(failed?.delivery.retryAt).toBeUndefined();
      expect(handler).toHaveBeenCalledTimes(1);
      const job = await ReportJob.findById(jobId).lean();
      expect(job?.maxAttempts).toBe(1);
      expect(job?.runAfter).toBeUndefined();
    } finally {
      abortController.abort();
      await worker;
    }
  });

  it("does not delay other kinds of job that throw a retry-later error", async () => {
    const job = await createMongoReportJob({
      type: "released-appraisal-analysis",
      reportId: new mongoose.Types.ObjectId().toString(),
      payload: {},
      maxAttempts: 1,
    });
    const handler = vi.fn(async () => {
      throw new AuctioneerDeliveryRetryLater(TIMEOUT_MESSAGE, new Date(Date.now() + 60_000));
    });
    const abortController = new AbortController();
    const worker = startMongoReportWorker({ "released-appraisal-analysis": handler }, { signal: abortController.signal });

    try {
      await vi.waitFor(async () => {
        expect((await ReportJob.findById(job._id).lean())?.status).toBe("failed");
      }, { timeout: 5_000, interval: 10 });
      const failed = await ReportJob.findById(job._id).lean();
      expect(failed?.runAfter).toBeUndefined();
      expect(failed?.maxAttempts).toBe(1);
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      abortController.abort();
      await worker;
    }
  });
});
