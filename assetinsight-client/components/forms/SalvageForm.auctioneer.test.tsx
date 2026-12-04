/*
   The Salvage form opened for a Salvage Appraisal from Auctioneer 2.0 (owner
   2026-12-03): it starts from the contract, submits as the work item's one
   report and names the work item, so the approved PDF goes back to the
   contract. Without a work item it behaves exactly as before.
*/
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuctioneerWorkItemSetup } from "@/services/auctioneer";
import { SalvageService } from "@/services/salvage";
import SalvageForm from "./SalvageForm";

const mocks = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() }));
vi.mock("@/context/AuthContext", () => ({ useAuthContext: () => ({ user: {
  _id: "user-1",
  username: "Test Appraiser", email: "test@example.test", contactPhone: "1234567890",
  companyName: "Appraiser Company", companyAddress: "Appraiser address",
} }) }));
vi.mock("@/services/salvage", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/services/salvage")>();
  return { ...original, SalvageService: { create: vi.fn() } };
});
vi.mock("@/components/ui/toast", () => ({ toast: mocks }));
vi.mock("./salvage/SalvageCamera", () => ({ default: () => null }));
vi.mock("./salvage/ImageAnnotatorModal", () => ({ default: () => null }));

const setup = {
  workItemId: "64b7f0c2a1b2c3d4e5f60718",
  cycleKey: "cycle-salvage",
  kind: "salvageAppraisal",
  reportType: "salvage",
  clientSubmissionId: "auctioneer2-work-item-submission",
  status: "claimed",
  contract: { id: "contract-77", contractNo: "C-77", customerName: "Prairie Mutual", eventTitle: "", location: "Regina" },
  lots: [],
  salvageAppraisal: {
    contractNumber: "C-77",
    currency: "USD",
    sentAt: "2026-12-03",
    customer: { company: "Prairie Mutual", address: "1 Main St, Regina", email: "claims@example.test" },
    items: [
      { id: "i1", itemNumber: 1, year: "2018", make: "Kenworth", model: "T880", serialNumber: "1NKZX", description: "Tandem dump truck" },
      { id: "i2", itemNumber: 2, year: "2019", make: "Midland", model: "Pup", serialNumber: "2MDL", description: "Pup trailer" },
    ],
  },
} as AuctioneerWorkItemSetup;

const linkedReportId = "64b7f0c2a1b2c3d4e5f60719";

function value(label: string): string {
  const field = screen.getByText(label, { selector: "label" }).parentElement?.querySelector("input, textarea") as HTMLInputElement | null;
  expect(field).toBeTruthy();
  return field!.value;
}

function unitOne(key: string): string {
  const field = document.getElementById(`salvage-${key}`) as HTMLInputElement | null;
  expect(field).toBeTruthy();
  return field!.value;
}

function fill(label: string, text: string) {
  const field = screen.getByText(label, { selector: "label" }).parentElement?.querySelector("input, textarea");
  fireEvent.change(field!, { target: { value: text } });
}

describe("Salvage form for an Auctioneer 2.0 Salvage Appraisal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(SalvageService.create).mockReset();
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((file: File) => `blob:${file.name}`) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
  });

  it("opens filled from the contract with the claim fields left blank", () => {
    render(<SalvageForm auctioneer={setup} />);

    expect(screen.getByRole("heading", { name: "From Auctioneer 2.0 · Salvage Appraisal C-77" })).toBeVisible();
    expect(screen.getByText(/Prepared for Prairie Mutual \(claims@example\.test\)\. 2 Schedule A items are filled in as units\./)).toBeVisible();
    expect(screen.getByText(/lists this contract in US dollars/)).toBeVisible();
    expect(value("File Number")).toBe("C-77");
    expect(value("Date Received")).toBe("2026-12-03");
    expect(value("Company Name")).toBe("Prairie Mutual");
    expect(value("Company Address")).toBe("1 Main St, Regina");
    // Unit 1 by id: units 2 onward carry the same labels.
    expect(unitOne("unit_label")).toBe("Tandem dump truck");
    expect(unitOne("year")).toBe("2018");
    expect(unitOne("make")).toBe("Kenworth");
    expect(unitOne("item_model")).toBe("T880");
    expect(unitOne("vin")).toBe("1NKZX");
    expect(unitOne("item_type")).toBe("");
    for (const label of ["Claim Number", "Policy Number", "Adjuster Name", "Insured Name"]) expect(value(label)).toBe("");
    expect(screen.getByRole("region", { name: "Unit 2" })).toHaveTextContent("Unit 2 — Pup trailer");
  });

  it("submits as the work item's report and names the work item", async () => {
    vi.mocked(SalvageService.create).mockResolvedValue({ reportId: linkedReportId, jobId: "job-77", phase: "processing", message: "Accepted" });
    const onReportAccepted = vi.fn();
    render(<SalvageForm auctioneer={setup} onReportAccepted={onReportAccepted} />);
    for (const [label, text] of [["Claim Number", "CLAIM-9"], ["Policy Number", "POL-9"], ["Adjuster Name", "Adjuster"], ["Insured Name", "Insured Person"], ["Appraiser Comments", "Notes"]]) {
      fill(label, text);
    }

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Report" })));

    expect(SalvageService.create).toHaveBeenCalledTimes(1);
    const [details, images, , unitImages] = vi.mocked(SalvageService.create).mock.calls[0];
    expect(details).toMatchObject({
      client_submission_id: "auctioneer2-work-item-submission",
      auctioneer_work_item_id: "64b7f0c2a1b2c3d4e5f60718",
      file_number: "C-77",
      claim_number: "CLAIM-9",
      insured_name: "Insured Person",
      company_name: "Prairie Mutual",
      year: "2018",
      make: "Kenworth",
      item_model: "T880",
      vin: "1NKZX",
      currency: "CAD",
    });
    expect(details.additional_units).toEqual([
      expect.objectContaining({ unit_label: "Pup trailer", year: "2019", make: "Midland", item_model: "Pup", vin: "2MDL", research: false }),
    ]);
    expect(images).toEqual([]);
    expect(unitImages).toEqual([[]]);
    expect(onReportAccepted).toHaveBeenCalledWith(linkedReportId);
  });

  it("keeps entered data when the server gives no confirmed report receipt", async () => {
    vi.mocked(SalvageService.create).mockResolvedValue({ message: "Unconfirmed upload" });
    const onReportAccepted = vi.fn();
    render(<SalvageForm auctioneer={setup} onReportAccepted={onReportAccepted} />);
    for (const [label, text] of [["Claim Number", "CLAIM-9"], ["Policy Number", "POL-9"], ["Adjuster Name", "Adjuster"], ["Insured Name", "Insured Person"], ["Appraiser Comments", "Notes"]]) {
      fill(label, text);
    }

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Report" })));

    expect(onReportAccepted).not.toHaveBeenCalled();
    expect(value("Appraiser Comments")).toBe("Notes");
    expect(value("Claim Number")).toBe("CLAIM-9");
    expect(screen.getByText(/upload receipt could not be confirmed/)).toBeVisible();
  });

  it("keeps an ordinary Salvage report unchanged: no contract note, no identity fields, a fresh submission id", async () => {
    vi.mocked(SalvageService.create).mockResolvedValue({ reportId: "salvage-1", message: "Accepted" });
    render(<SalvageForm />);

    expect(screen.queryByRole("heading", { name: /From Auctioneer 2\.0/ })).not.toBeInTheDocument();
    for (const key of ["item_type", "year", "make", "item_model", "vin"]) {
      expect(document.getElementById(`salvage-${key}`)).toBeNull();
    }
    for (const [label, text] of [["File Number", "F-1"], ["Claim Number", "C-1"], ["Policy Number", "P-1"], ["Adjuster Name", "A"], ["Insured Name", "I"], ["Appraiser Comments", "N"]]) {
      fill(label, text);
    }
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Create Report" })));

    const [details] = vi.mocked(SalvageService.create).mock.calls[0];
    expect(details.client_submission_id).toBeTruthy();
    expect(details.client_submission_id).not.toBe("auctioneer2-work-item-submission");
    expect(details).not.toHaveProperty("auctioneer_work_item_id");
    for (const key of ["year", "make", "item_model", "vin", "item_type"]) expect(details).not.toHaveProperty(key);
  });
});
