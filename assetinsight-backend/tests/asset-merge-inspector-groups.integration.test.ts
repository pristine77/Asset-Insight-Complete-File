import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import AssetReport from "../src/models/asset.model.js";
import ReportJob from "../src/models/reportJob.model.js";
import User from "../src/models/user.model.js";
import { mergeAssetReports } from "../src/service/assetReportMergeService.js";
import {
  buildDefaultAssetAdminScheduleSheet,
  calculateAssetAdminScheduleSheet,
} from "../src/service/assetAdminScheduleSheetService.js";

/*
   Owner 2026-12-18: a merge of several people's reports keeps each person's
   lots together and labels every lot with who inspected it (website only).
*/
let mongo: MongoMemoryServer;
let previousQueueBackend: string | undefined;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

beforeEach(async () => {
  previousQueueBackend = process.env.REPORT_QUEUE_BACKEND;
  process.env.REPORT_QUEUE_BACKEND = "mongo";
  await mongoose.connection.db!.dropDatabase();
  await Promise.all([AssetReport.syncIndexes(), ReportJob.syncIndexes()]);
});

afterEach(() => {
  if (previousQueueBackend === undefined) delete process.env.REPORT_QUEUE_BACKEND;
  else process.env.REPORT_QUEUE_BACKEND = previousQueueBackend;
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

const CONTRACT = "826999";

async function person(username: string | undefined) {
  const _id = new mongoose.Types.ObjectId();
  await User.collection.insertOne({
    _id,
    email: `${_id}@example.test`,
    authProvider: "google",
    ...(username ? { username } : {}),
  });
  return _id;
}

async function report(ownerId: mongoose.Types.ObjectId, lotNumbers: string[], extra: Record<string, unknown> = {}) {
  const lots = lotNumbers.map((number, index) => ({
    lot_id: `${ownerId}-${number}`,
    mixed_group_index: index + 1,
    lot_number: number,
    title: `${String(ownerId).slice(-4)} asset ${number}`,
    description: `Asset ${number}`,
    estimated_value: "CA$1,000",
    image_indexes: [],
    image_urls: [],
  }));
  return AssetReport.create({
    user: ownerId,
    grouping_mode: "mixed",
    imageUrls: [],
    lots,
    status: "preview",
    job_status: "done",
    contract_no: CONTRACT,
    contract_key: CONTRACT,
    preview_data: { contract_no: CONTRACT, lots, currency: "CAD" },
    ...extra,
  });
}

describe.sequential("a merge of several inspectors' reports", () => {
  it("keeps each person's lots together, primary first, and names who did each lot", async () => {
    const chad = await person("Chad Guay");
    const jay = await person("Jay Francis");
    const riley = await person("Riley McEleney");
    const chadReport = await report(chad, ["1", "2"]);
    const jayReport = await report(jay, ["1", "2", "3"]);
    const rileyReport = await report(riley, ["1"]);

    const result = await mergeAssetReports({
      userId: String(jay),
      sourceReportIds: [String(chadReport._id), String(jayReport._id), String(rileyReport._id)],
      primaryReportId: String(jayReport._id),
      mergeRequestId: "inspector-groups",
    });

    const merged = await AssetReport.findById(result.report._id).lean<any>();
    const lots = merged.preview_data.lots;
    // The old sort by lot number gave Chad 1, Jay 1, Riley 1, Chad 2, ...
    expect(lots.map((lot: any) => [lot.lot_number, lot.merge_source_lot_number, lot.merge_inspected_by])).toEqual([
      ["1", "1", "Jay Francis"],
      ["2", "2", "Jay Francis"],
      ["3", "3", "Jay Francis"],
      ["4", "1", "Chad Guay"],
      ["5", "2", "Chad Guay"],
      ["6", "1", "Riley McEleney"],
    ]);
    // The preview lists lots by group, so the groups follow the merged order.
    expect(lots.map((lot: any) => lot.mixed_group_index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(merged.lots.map((lot: any) => lot.merge_inspected_by)).toEqual(
      lots.map((lot: any) => lot.merge_inspected_by)
    );

    const sheet = buildDefaultAssetAdminScheduleSheet(merged);
    expect(sheet.rows.map((row) => [row.asset_id, row.inspected_by])).toEqual([
      ["1", "Jay Francis"], ["2", "Jay Francis"], ["3", "Jay Francis"],
      ["4", "Chad Guay"], ["5", "Chad Guay"], ["6", "Riley McEleney"],
    ]);
    // A saved sheet can't rename the inspector; the report's lots decide it.
    const edited = calculateAssetAdminScheduleSheet(
      { ...sheet, rows: sheet.rows.map((row) => ({ ...row, inspected_by: "Someone else" })) },
      merged
    );
    expect(edited.rows.map((row) => row.inspected_by)).toEqual(sheet.rows.map((row) => row.inspected_by));
    // Recalculating a server sheet without the report keeps the names.
    expect(calculateAssetAdminScheduleSheet(edited).rows[3].inspected_by).toBe("Chad Guay");
  });

  it("keeps one person's two reports together and in number order", async () => {
    const chad = await person("Chad Guay");
    const jay = await person("Jay Francis");
    const chadFirst = await report(chad, ["3"]);
    const jayReport = await report(jay, ["1"]);
    const chadSecond = await report(chad, ["1", "2"]);

    const result = await mergeAssetReports({
      userId: String(chad),
      sourceReportIds: [String(chadFirst._id), String(jayReport._id), String(chadSecond._id)],
      primaryReportId: String(chadFirst._id),
      mergeRequestId: "inspector-two-reports",
    });

    const merged = await AssetReport.findById(result.report._id).lean<any>();
    expect(merged.preview_data.lots.map((lot: any) => [lot.merge_source_lot_number, lot.merge_inspected_by])).toEqual([
      ["1", "Chad Guay"], ["2", "Chad Guay"], ["3", "Chad Guay"], ["1", "Jay Francis"],
    ]);
  });

  it("uses the report's appraiser when the account has no username", async () => {
    const chad = await person("Chad Guay");
    const noName = await person(undefined);
    const chadReport = await report(chad, ["1"]);
    const otherReport = await report(noName, ["1"], { appraiser: "Riley McEleney" });

    const result = await mergeAssetReports({
      userId: String(chad),
      sourceReportIds: [String(chadReport._id), String(otherReport._id)],
      primaryReportId: String(chadReport._id),
      mergeRequestId: "inspector-appraiser-fallback",
    });

    const merged = await AssetReport.findById(result.report._id).lean<any>();
    expect(merged.preview_data.lots.map((lot: any) => lot.merge_inspected_by)).toEqual([
      "Chad Guay", "Riley McEleney",
    ]);
  });

  it("adds no label when every report is one person's", async () => {
    const chad = await person("Chad Guay");
    const first = await report(chad, ["2"]);
    const second = await report(chad, ["1"]);

    const result = await mergeAssetReports({
      userId: String(chad),
      sourceReportIds: [String(first._id), String(second._id)],
      primaryReportId: String(first._id),
      mergeRequestId: "inspector-single-person",
    });

    const merged = await AssetReport.findById(result.report._id).lean<any>();
    // One person's lots keep the old order, by lot number.
    expect(merged.preview_data.lots.map((lot: any) => lot.merge_source_lot_number)).toEqual(["1", "2"]);
    expect(merged.preview_data.lots.every((lot: any) => lot.merge_inspected_by === undefined)).toBe(true);
    expect(buildDefaultAssetAdminScheduleSheet(merged).rows.every((row) => !("inspected_by" in row))).toBe(true);
  });
});
