/*
   Appraisals from Auctioneer 2.0 in Incoming (owner 2026-12-03, first named
   Salvage Appraisals). Owner 2026-12-04: "Just Appraisal, remove salvage" —
   worked as an Asset report, pushed to several people (alsoWith) whose
   reports merge into one. These pin how the browser reads them and which
   report types the claim panel offers.
*/
import { beforeEach, describe, expect, it, vi } from "vitest";
import API from "@/lib/api";
import { AuctioneerService, normalizeKind, normalizeReportType } from "./auctioneer";
import {
  defaultIncomingReportType,
  incomingClaimReportType,
  incomingReportTypeOptions,
  salvageAppraisalScope,
} from "./auctioneerReportTypeOptions";

vi.mock("@/lib/api", () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

const salvageSetup = {
  workItemId: "work-salvage",
  cycleKey: "cycle-salvage",
  kind: "salvageAppraisal",
  reportType: "salvage",
  clientSubmissionId: "auctioneer2-abc",
  status: "claimed",
  contract: { id: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual", location: "Regina", eventTitle: "" },
  salvageAppraisal: {
    contractNumber: "C-77",
    contractDate: "2026-12-01",
    taxJurisdiction: "Regina, Saskatchewan, Canada",
    currency: "usd",
    sentAt: "2026-12-03T18:00:00.000Z",
    sentBy: "Office Staff",
    customer: { name: "Pat Adjuster", company: "Prairie Mutual", email: "claims@example.test", phone: "306-555-0100", address: "1 Main St, Regina" },
    event: null,
    items: [
      { id: "item-1", itemNumber: 1, year: 2018, make: "Kenworth", model: "T880", serialNumber: "1NKZX", hoursShowing: "4,210", odometerShowing: "310,000 km", description: "Tandem dump truck" },
      { id: "item-2", itemNumber: 2, make: { bad: true }, description: "  Pup trailer  " },
    ],
  },
  salvageReturn: { state: "awaiting_approval" },
};

describe("Salvage Appraisal kind and report type", () => {
  it.each(["salvageAppraisal", "salvage_appraisal", "Salvage Appraisal", "SALVAGE-APPRAISAL"])(
    "reads %j as a Salvage Appraisal before any lot rule",
    (kind) => {
      // Even a record that also says Schedule A is a Salvage Appraisal when its kind says so.
      expect(normalizeKind(kind, { hasScheduleA: true, hasUnknownLots: true })).toBe("salvageAppraisal");
    }
  );

  it("keeps Schedule A and Unknown Lots work exactly as before", () => {
    expect(normalizeKind("scheduleA", {})).toBe("scheduleA");
    expect(normalizeKind("unknown", {})).toBe("unknown");
    expect(normalizeKind(undefined, { hasUnknownLots: true, hasScheduleA: false })).toBe("unknown");
    expect(normalizeKind(undefined, {})).toBe("scheduleA");
  });

  it.each([["salvage", "salvage"], ["Salvage Report", "salvage"], ["salvage_report", "salvage"], ["asset", "asset"], ["lot-listing", "lotListing"], ["salvager", undefined]])(
    "reads report type %j as %j",
    (value, expected) => {
      expect(normalizeReportType(value)).toBe(expected);
    }
  );
});

describe("Incoming report type options", () => {
  it("offers Asset report only, chosen, for an Appraisal pushed to several people (owner 2026-12-04, 2026-12-19)", () => {
    const item = { kind: "salvageAppraisal" as const, selectedReportType: undefined };
    expect(incomingReportTypeOptions(item)).toEqual([
      { value: "asset", title: "Asset report", hint: "Structured valuation report and media.", disabled: false },
    ]);
    expect(incomingReportTypeOptions({ ...item, reportTypes: ["asset"] })).toEqual(incomingReportTypeOptions(item));
    expect(defaultIncomingReportType(item)).toBe("asset");
    // A Lot listing choice on the row never overrides it.
    expect(defaultIncomingReportType({ kind: "salvageAppraisal", selectedReportType: "lotListing" })).toBe("asset");
    expect(incomingClaimReportType(item, "salvage")).toBe("asset");
    expect(incomingClaimReportType(item, "lotListing")).toBe("asset");
  });

  it("offers Asset report and Salvage, never Lot listing, for an Appraisal pushed to one person (owner 2026-12-19)", () => {
    const item = { kind: "salvageAppraisal" as const, selectedReportType: "asset" as const, reportTypes: ["asset", "salvage"] as ("asset" | "salvage")[] };
    expect(incomingReportTypeOptions(item)).toEqual([
      { value: "asset", title: "Asset report", hint: "Structured valuation report and media.", disabled: false },
      { value: "salvage", title: "Salvage", hint: "Salvage appraisal report for the insurer.", disabled: false },
    ]);
    expect(defaultIncomingReportType(item)).toBe("asset");
    expect(incomingClaimReportType(item, "salvage")).toBe("salvage");
    expect(incomingClaimReportType(item, "asset")).toBe("asset");
    expect(incomingClaimReportType(item, "lotListing")).toBe("asset");
  });

  it("keeps Salvage, locked, for an Appraisal claimed that way before 2026-12-04", () => {
    const item = { kind: "salvageAppraisal" as const, selectedReportType: "salvage" as const };
    expect(incomingReportTypeOptions(item).map((option) => [option.value, option.disabled])).toEqual([["salvage", false]]);
    expect(defaultIncomingReportType(item)).toBe("salvage");
  });

  it.each(["scheduleA", "unknown"] as const)("keeps the two existing options for %s work", (kind) => {
    const options = incomingReportTypeOptions({ kind });
    expect(options.map((option) => [option.value, option.disabled])).toEqual([["asset", false], ["lotListing", false]]);
    expect(defaultIncomingReportType({ kind, selectedReportType: undefined })).toBe("asset");
    expect(defaultIncomingReportType({ kind, selectedReportType: "lotListing" })).toBe("lotListing");
    // Salvage is never the default for ordinary work.
    expect(defaultIncomingReportType({ kind, selectedReportType: "salvage" })).toBe("asset");
  });

  it("names the Schedule A items in the scope line", () => {
    expect(salvageAppraisalScope(3)).toBe("3 Schedule A items · Appraisal");
    expect(salvageAppraisalScope(1)).toBe("1 Schedule A item · Appraisal");
  });
});

describe("AuctioneerService Salvage Appraisal reads", () => {
  beforeEach(() => {
    vi.mocked(API.get).mockReset();
    vi.mocked(API.post).mockReset();
  });

  it("lists a Salvage Appraisal row with its report and return state", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { items: [{
        cycleKey: "cycle-salvage", contractId: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual",
        kind: "salvageAppraisal", lotCount: 2, status: "report_created", claimedByMe: true, workItemId: "work-salvage",
        selectedReportType: "asset", reportId: "report-1", salvageReturn: { state: "failed", error: "Auctioneer 2.0 is unavailable." },
        alsoWith: [{ id: "user-2", name: "Jordan Lee" }, { id: "user-3" }, { name: "No id" }, "not a person"],
      }, {
        cycleKey: "cycle-other", contractId: "contract-78", contractNo: "C-78", customerName: "Other",
        kind: "salvageAppraisal", lotCount: 1, status: "available", salvageReturn: { state: "made-up" },
      }] } },
    });

    const [row, other] = await AuctioneerService.getIncoming(true);

    expect(row).toMatchObject({
      kind: "salvageAppraisal", selectedReportType: "asset", reportId: "report-1", lotCount: 2,
      salvageReturn: { state: "failed", error: "Auctioneer 2.0 is unavailable." },
      alsoWith: [{ id: "user-2", name: "Jordan Lee" }, { id: "user-3" }],
    });
    expect(other.kind).toBe("salvageAppraisal");
    expect(other).not.toHaveProperty("salvageReturn");
    expect(other).not.toHaveProperty("alsoWith");
  });

  it("reads an Appraisal row's offered report types, each once, dropping unknown ones (owner 2026-12-19)", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { items: [
        { cycleKey: "solo", contractId: "c1", contractNo: "C-1", kind: "salvageAppraisal", lotCount: 1, status: "available", reportTypes: ["asset", "salvage", "salvage", "bogus"] },
        { cycleKey: "odd", contractId: "c2", contractNo: "C-2", kind: "salvageAppraisal", lotCount: 1, status: "available", reportTypes: "salvage" },
        { cycleKey: "none", contractId: "c3", contractNo: "C-3", kind: "salvageAppraisal", lotCount: 1, status: "available", reportTypes: ["bogus"] },
      ] } },
    });
    const [solo, odd, none] = await AuctioneerService.getIncoming(true);
    expect(solo.reportTypes).toEqual(["asset", "salvage"]);
    expect(odd).not.toHaveProperty("reportTypes");
    expect(none).not.toHaveProperty("reportTypes");
  });

  it("reads the pushed contract into the setup, with Asset as its report type (owner 2026-12-04)", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: { ...salvageSetup, reportType: undefined } } });

    const setup = await AuctioneerService.getSetup("work-salvage");

    expect(setup).toMatchObject({ kind: "salvageAppraisal", reportType: "asset", clientSubmissionId: "auctioneer2-abc" });
    expect(setup.salvageReturn).toEqual({ state: "awaiting_approval" });
    expect(setup.salvageAppraisal).toEqual({
      contractNumber: "C-77",
      contractDate: "2026-12-01",
      taxJurisdiction: "Regina, Saskatchewan, Canada",
      currency: "USD",
      sentAt: "2026-12-03T18:00:00.000Z",
      sentBy: "Office Staff",
      customer: { name: "Pat Adjuster", company: "Prairie Mutual", email: "claims@example.test", phone: "306-555-0100", address: "1 Main St, Regina" },
      items: [
        { id: "item-1", itemNumber: 1, year: "2018", make: "Kenworth", model: "T880", serialNumber: "1NKZX", hoursShowing: "4,210", odometerShowing: "310,000 km", description: "Tandem dump truck" },
        // A malformed make is dropped, not stringified.
        { id: "item-2", itemNumber: 2, description: "Pup trailer" },
      ],
    });
  });

  it("never reads Salvage Appraisal details into ordinary work", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: { ...salvageSetup, kind: "scheduleA", reportType: "asset" } } });

    const setup = await AuctioneerService.getSetup("work-salvage");

    expect(setup.kind).toBe("scheduleA");
    expect(setup.reportType).toBe("asset");
    expect(setup).not.toHaveProperty("salvageAppraisal");
    expect(setup).not.toHaveProperty("salvageReturn");
  });

  it("keeps a legacy Salvage setup's type and reads who else it went to", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({ data: { success: true, data: { ...salvageSetup, alsoWith: [{ id: "user-2", name: "Jordan Lee" }] } } });

    const setup = await AuctioneerService.getSetup("work-salvage");

    expect(setup).toMatchObject({ reportType: "salvage", alsoWith: [{ id: "user-2", name: "Jordan Lee" }] });
  });

  it("reads a report that is ready for its user to send (owner 2026-12-05)", async () => {
    vi.mocked(API.get).mockResolvedValueOnce({
      data: { success: true, data: { items: [{
        cycleKey: "cycle-salvage", contractId: "contract-77", contractNo: "C-77", kind: "salvageAppraisal", lotCount: 2,
        status: "report_created", claimedByMe: true, workItemId: "work-salvage", selectedReportType: "asset", reportId: "report-1",
        salvageReturn: { state: "ready" },
      }] } },
    });

    const [row] = await AuctioneerService.getIncoming(true);

    expect(row.salvageReturn).toEqual({ state: "ready" });
  });

  it("reads a return finished by another report", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({
      data: { success: true, data: { workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent", withAnotherReport: true } } },
    });

    await expect(AuctioneerService.sendSalvageReturn("work-salvage")).resolves.toMatchObject({
      status: "sent", salvageReturn: { state: "sent", withAnotherReport: true },
    });
  });

  it("retries the send to Auctioneer for the exact work item and reads the outcome", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({
      data: { success: true, data: { workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent", sentAt: "2026-12-03T19:00:00.000Z" } } },
    });

    const result = await AuctioneerService.sendSalvageReturn("work-salvage");

    expect(API.post).toHaveBeenCalledWith(
      "/auctioneer/work-items/work-salvage/salvage-report/send",
      {},
      expect.objectContaining({ timeout: 120_000 })
    );
    expect(result).toEqual({ workItemId: "work-salvage", status: "sent", salvageReturn: { state: "sent", sentAt: "2026-12-03T19:00:00.000Z" } });
  });

  it("refuses a retry answer for another work item", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { success: true, data: { workItemId: "someone-else", status: "sent" } } });

    await expect(AuctioneerService.sendSalvageReturn("work-salvage")).rejects.toThrow(/did not confirm/);
  });
});
