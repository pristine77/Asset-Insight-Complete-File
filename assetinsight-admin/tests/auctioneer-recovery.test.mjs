import assert from "node:assert/strict";
import test from "node:test";
import { auctioneerTarget, isAuctioneerMatch } from "../lib/auctioneerRecovery.ts";
import { readAuctioneerRecoveryRequest } from "../lib/previewResubmitRequest.ts";

const report = { key: "a".repeat(24), contract_no: "826110", reportType: "LotListing",
  approvalStatus: "approved", release_status: "released", files_ready: true, generation_state: "ready" };
const target = { id: report.key, contractNo: "826110", reportType: "lotListing" };
const revision = "e".repeat(64);
const origin = "https://admin.example.test";
const check = { reportType: "lotListing", action: "check" };
const reconnect = { ...check, action: "reconnect", revision };
const send = { ...reconnect, action: "send", destination: "LottingBoard" };
const operations = { ...send, destination: "OpToDoBoard", opTaskDescription: "Check the mileage." };

function read(body, headers = {}) {
  return readAuctioneerRecoveryRequest(new Request(origin + "/api/admin/reports/" + report.key + "/auctioneer-recovery", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...headers },
    body: JSON.stringify(body),
  }));
}

test("offers recovery to Super Admin only for released, ready Asset and Lot Listing reports", () => {
  assert.deepEqual(auctioneerTarget(true, report), target);
  assert.deepEqual(auctioneerTarget(true, { ...report, reportType: "Asset" }), { ...target, reportType: "asset" });
  assert.equal(auctioneerTarget(false, report), null);
  for (const patch of [
    { reportType: "Salvage" }, { reportType: "RealEstate" }, { key: "" }, { contract_no: " " },
    { approvalStatus: "pending" }, { release_status: "pending_release" }, { files_ready: false },
    { generation_state: "processing" }, { generation_state: "error" }, { adminArchivedAt: "2026-12-15" },
  ]) assert.equal(auctioneerTarget(true, { ...report, ...patch }), null);
});

test("validates current contract, match and revision before enabling an action", () => {
  const match = { state: "available", contractNo: report.contract_no, reportLot: "82", auctioneerLot: "1411",
    title: "Truck", serial: "TEST123", photoCount: 53, revision, message: "Match found." };
  assert.equal(isAuctioneerMatch(match, target), true);
  for (const state of ["connected", "queued", "sending", "sent", "blocked"]) {
    assert.equal(isAuctioneerMatch({ ...match, state }, target), true);
  }
  for (const patch of [{ contractNo: "0000" }, { revision: "" }, { state: "unknown" }, { serial: "" },
    { auctioneerLot: "" }, { photoCount: -1 }, { title: {} }, { state: "connected", revision: "expired" }]) {
    assert.equal(isAuctioneerMatch({ ...match, ...patch }, target), false);
  }
});

test("accepts only checks, separately confirmed reconnects and destination-specific sends", async () => {
  for (const reportType of ["asset", "lotListing"]) {
    for (const body of [check, reconnect, send, operations]) {
      assert.deepEqual(await read({ ...body, reportType }), { ...body, reportType });
    }
  }
  for (const invalid of [
    { ...check, reportType: "salvage" }, { ...check, revision }, { ...check, action: "approve" },
    { ...reconnect, revision: "" }, { ...reconnect, actor: "admin" }, { ...reconnect, workItemId: report.key },
    { ...send, destination: "Other" }, { ...send, completeContract: true }, { ...send, opTaskDescription: "note" },
    { ...send, revision: undefined }, { ...operations, opTaskDescription: "   " }, { ...operations, opTaskDescription: "a".repeat(2001) },
  ]) await assert.rejects(read(invalid), { status: 400 });
});

test("rejects foreign origins, wrong media type and oversized bodies before forwarding", async () => {
  await assert.rejects(read(check, { Origin: "https://other.example.test" }), { status: 403 });
  await assert.rejects(read(send, { "Sec-Fetch-Site": "cross-site" }), { status: 403 });
  await assert.rejects(read(send, { "Content-Type": "text/plain" }), { status: 415 });
  await assert.rejects(read({ ...operations, opTaskDescription: "n".repeat(13000) }), { status: 413 });
});
