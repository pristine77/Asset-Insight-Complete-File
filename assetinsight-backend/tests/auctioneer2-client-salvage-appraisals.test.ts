/*
   Auctioneer 2.0 Salvage Appraisal endpoints (owner 2026-12-03): the list a
   user is offered and the approved report PDF that goes back to the contract.
   fetch is stubbed; nothing here reaches a real Auctioneer.
*/
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Auctioneer2ClientError,
  SALVAGE_REPORT_REFUSALS,
  listSalvageAppraisals,
  submitLot,
  uploadSalvageAppraisalReportPdf,
} from "../src/service/auctioneer2Client.js";

const ENV_KEYS = ["AUCTIONEER2_API_BASE_URL", "AUCTIONEER2_API_KEY", "AUCTIONEER2_FEATURE_ENABLED"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const PDF = new TextEncoder().encode("%PDF-1.7\nsalvage report\n%%EOF");

function appraisal(overrides: Record<string, unknown> = {}) {
  return {
    contractId: "contract-sa-1",
    contractNumber: 826100,
    contractType: "SalvageAppraisal",
    kind: "salvageAppraisal",
    status: "assigned",
    description: " Flood damaged loader ",
    contractDate: "2026-12-01",
    notes: null,
    taxJurisdiction: "Regina, Saskatchewan, Canada",
    currency: "CAD",
    sentAt: "2026-12-03T15:00:00.000Z",
    sentBy: "Office User",
    customer: { name: "Pat Adjuster", company: "Prairie Mutual", email: "claims@example.test", phone: "306-555-0100", address: "1 Main St, Regina, SK" },
    event: { id: "event-9", title: "Salvage Sale", eventNumber: "EVT-30001", eventDate: "2026-12-10" },
    items: [
      { id: "item-1", itemNumber: 1, year: 2019, make: "CAT", model: "950M", serialNumber: "CAT0950MXYZ", description: "Wheel loader", hoursShowing: "4,210", odometerShowing: null },
      { year: "2020", make: "No id" },
    ],
    ...overrides,
  };
}

describe("Auctioneer 2.0 Salvage Appraisals (owner 2026-12-03)", () => {
  beforeEach(() => {
    process.env.AUCTIONEER2_API_BASE_URL = "https://auctioneer.example/api/external";
    process.env.AUCTIONEER2_API_KEY = "test-secret";
    process.env.AUCTIONEER2_FEATURE_ENABLED = "true";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("lists the user's Salvage Appraisals and drops rows it cannot work", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({
      success: true,
      salvageAppraisals: [
        appraisal(),
        appraisal({ contractId: "contract-sa-1", description: "Repeat row" }),
        appraisal({ contractId: "", description: "No contract" }),
        appraisal({ contractId: "contract-other", contractType: "Standard", kind: undefined }),
        appraisal({ contractId: "contract-odd", status: "cancelled" }),
        appraisal({ contractId: "contract-foreign", assetInsightUserId: "another-user" }),
        appraisal({ contractId: "contract-usd", status: "completed", currency: "USD", customer: null, event: null, items: [] }),
        "not a row",
      ],
    }));
    vi.stubGlobal("fetch", fetchMock);

    const rows = await listSalvageAppraisals("user-1", { includeCompleted: true });

    expect(rows.map((row) => row.contractId)).toEqual(["contract-sa-1", "contract-usd"]);
    expect(rows[0]).toEqual({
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
      items: [{
        id: "item-1", itemNumber: 1, year: "2019", make: "CAT", model: "950M", serialNumber: "CAT0950MXYZ",
        description: "Wheel loader", hoursShowing: "4,210", odometerShowing: null,
      }],
    });
    expect(rows[1]).toMatchObject({ status: "completed", currency: "USD", customer: null, event: null, items: [] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://auctioneer.example/api/external/salvage-appraisals?userId=user-1&includeCompleted=true");
    expect((init.headers as Headers).get("X-API-Key")).toBe("test-secret");
  });

  it.each([
    ["an unsuccessful body", { success: false, salvageAppraisals: [] }],
    ["no list", { success: true }],
  ])("refuses %s", async (_label, body) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json(body)));
    await expect(listSalvageAppraisals("user-1")).rejects.toMatchObject({ code: "auctioneer2_invalid_response" });
  });

  it("uploads the report as multipart reportPdf with completedBy", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ success: true, folderFileId: "folder-1", fileUrl: "https://files.example/1.pdf", alreadyStored: false }, 201));
    vi.stubGlobal("fetch", fetchMock);

    await expect(uploadSalvageAppraisalReportPdf("contract/sa", { bytes: PDF, filename: "salvage-826100.pdf" }, "Femi"))
      .resolves.toEqual({ folderFileId: "folder-1", fileUrl: "https://files.example/1.pdf", alreadyStored: false });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://auctioneer.example/api/external/salvage-appraisals/contract%2Fsa/report-pdf");
    expect(init.method).toBe("POST");
    expect((init.headers as Headers).get("Content-Type")).toBeNull();
    const form = init.body as FormData;
    const file = form.get("reportPdf") as File;
    expect(file.name).toBe("salvage-826100.pdf");
    expect(file.type).toBe("application/pdf");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(PDF);
    expect(form.get("completedBy")).toBe("Femi");
  });

  it("reads a repeat of the same bytes as already stored", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ success: true, folderFileId: "folder-1", fileUrl: "https://files.example/1.pdf", alreadyStored: true })));
    await expect(uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }))
      .resolves.toMatchObject({ alreadyStored: true });
  });

  it("does not treat a response without a file receipt as confirmed storage", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ success: true })));
    await expect(uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }))
      .rejects.toMatchObject({ code: "auctioneer2_invalid_response", ambiguousWrite: true });
  });

  it("explains Auctioneer's own refusals and shows its other wording without internals", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "This Salvage Appraisal was never pushed to Asset Insight." }, 400)));
    await expect(uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }))
      .rejects.toMatchObject({ code: "SALVAGE_APPRAISAL_NOT_PUSHED", statusCode: 400 });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Contract not found" }, 404)));
    await expect(uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }))
      .rejects.toMatchObject({ code: "SALVAGE_APPRAISAL_NOT_FOUND", statusCode: 409 });

    // Owner 2026-12-17 (826258): Auctioneer's own reason is shown everywhere;
    // only keys, addresses, HTML and program internals stay private.
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "This Appraisal report was already replaced today" }, 400)));
    const error = await uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }).catch((caught) => caught);
    expect(error).toBeInstanceOf(Auctioneer2ClientError);
    expect(error.message).toBe("Auctioneer 2.0 rejected the request with status 400: This Appraisal report was already replaced today.");

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Upload failed at http://10.0.0.4/internal" }, 400)));
    const hidden = await uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }).catch((caught) => caught);
    expect(hidden.message).toBe("Auctioneer 2.0 rejected the request with status 400.");
  });

  it("marks a lost answer as a write that may have happened", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("socket hang up")));
    await expect(uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }))
      .rejects.toMatchObject({ code: "auctioneer2_unreachable", ambiguousWrite: true });
  });

  /*
     Owner 2026-12-04, "Just Appraisal, remove salvage": Auctioneer now says
     "Appraisal". Each refusal keeps its code whichever wording arrives.
  */
  it.each([
    ["This contract is not a Salvage Appraisal.", "SALVAGE_APPRAISAL_TYPE_CHANGED"],
    ["This contract is not an Appraisal.", "SALVAGE_APPRAISAL_TYPE_CHANGED"],
    ["This Salvage Appraisal was never pushed to Asset Insight.", "SALVAGE_APPRAISAL_NOT_PUSHED"],
    ["This Appraisal was never pushed to Asset Insight.", "SALVAGE_APPRAISAL_NOT_PUSHED"],
    ["A Salvage report PDF file is required (field reportPdf).", "SALVAGE_REPORT_PDF_REJECTED"],
    ["An Appraisal report PDF file is required (field reportPdf).", "SALVAGE_REPORT_PDF_REJECTED"],
  ])("reads %j as %s", async (message, code) => {
    expect(SALVAGE_REPORT_REFUSALS.filter((refusal) => refusal.pattern.test(message)).map((refusal) => refusal.code)).toEqual([code]);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: message }, 400)));
    const error = await uploadSalvageAppraisalReportPdf("contract-sa", { bytes: PDF, filename: "r.pdf" }).catch((caught) => caught);
    expect(error).toMatchObject({ code, statusCode: 400 });
    // What the user reads says Appraisal, never Salvage.
    expect(error.message).not.toMatch(/Salvage Appraisal|Salvage report/);
  });

  it("keeps everyone the Appraisal was pushed to (owner 2026-12-04, several people)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({
      success: true,
      salvageAppraisals: [appraisal({
        assignedUsers: [
          { userId: "user-1", userName: "Femi" },
          { userId: " user-2 ", userName: null },
          { userId: "USER-2", userName: "Duplicate" },
          { userName: "No id" },
          "not a person",
        ],
      })],
    })));
    const [row] = await listSalvageAppraisals("user-1");
    expect(row.assignedUsers).toEqual([
      { userId: "user-1", userName: "Femi" },
      { userId: "user-2", userName: null },
    ]);
  });

  it("names Auctioneer's refusal of lots for a Salvage Appraisal", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ error: "Contract 826100 is a Salvage Appraisal and takes no lots.", code: "SALVAGE_APPRAISAL_NO_LOTS" }, 409)));
    await expect(submitLot({ contractId: "contract-sa" })).rejects.toMatchObject({ code: "SALVAGE_APPRAISAL_NO_LOTS", statusCode: 409 });
  });
});
