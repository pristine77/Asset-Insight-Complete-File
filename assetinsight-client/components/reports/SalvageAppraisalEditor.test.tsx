import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SalvageAssessmentInputs, SalvageAssessmentV2 } from "@/lib/salvageAssessment";
import { SalvageService, type SalvageReport, type SalvageUnit } from "@/services/salvage";
import { SalvageAppendicesPanel, SalvageUnitsPreview } from "./SalvageAppraisalEditor";

// Appendices and more units in the Salvage preview (owner, 2026-11-01).
vi.mock("@/components/forms/salvage/ImageAnnotatorModal", () => ({ default: () => null }));

const report = (extra: Partial<SalvageReport> = {}) => ({
  _id: "r1", reportId: "r1", file_number: "F", status: "preview", revision: 4, createdAt: "", imageUrls: [], preview_data: {},
  appendices_version: 2,
  appendices: [
    { id: "a-1", title: "Truck estimate", note: "", kind: "pdf", url: "https://cdn.example/a.pdf", pageCount: 3, filename: "est.pdf", bytes: 10 },
    { id: "a-2", title: "Invoice", note: "", kind: "image", url: "https://cdn.example/b.jpg", pageCount: 1, filename: "inv.jpg", bytes: 10 },
  ],
  ...extra,
}) as SalvageReport;

describe("Salvage appendices panel", () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it("attaches a file with its title and the current version", async () => {
    const add = vi.spyOn(SalvageService, "addAppendix").mockResolvedValue({ data: report({ appendices_version: 3 }) });
    const onReport = vi.fn();
    render(<SalvageAppendicesPanel report={report()} disabled={false} onReport={onReport} />);
    const file = new File(["%PDF-"], "quote.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Appendix file"), { target: { files: [file] } });
    expect(screen.getByLabelText("Title", { selector: "#appendix-new-title" })).toHaveValue("quote");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Attach/ })));
    expect(add).toHaveBeenCalledWith("r1", file, { title: "quote", note: "" }, 2);
    expect(onReport).toHaveBeenCalledWith(expect.objectContaining({ appendices_version: 3 }));
  });

  it("reorders by sending the whole list in its new order", async () => {
    const update = vi.spyOn(SalvageService, "updateAppendices").mockResolvedValue({ data: report() });
    render(<SalvageAppendicesPanel report={report()} disabled={false} onReport={vi.fn()} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Move appendix B up" })));
    expect(update).toHaveBeenCalledWith("r1", [{ id: "a-2", title: "Invoice", note: "" }, { id: "a-1", title: "Truck estimate", note: "" }], 2);
  });

  it("shows the server's reason when a change is refused, and keeps the form", async () => {
    vi.spyOn(SalvageService, "addAppendix").mockRejectedValue({ response: { data: { message: "This PDF has 61 pages; an appendix can have at most 60." } } });
    render(<SalvageAppendicesPanel report={report({ appendices: [] })} disabled={false} onReport={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Appendix file"), { target: { files: [new File(["x"], "big.pdf", { type: "application/pdf" })] } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Attach/ })));
    expect(screen.getByRole("alert")).toHaveTextContent("at most 60");
    expect(screen.getByLabelText("Title", { selector: "#appendix-new-title" })).toHaveValue("big");
  });

  // Owner 2026-12-19: "add attachement to allow more than with a + sign for more".
  it("attaches several files in turn with +, each with the version the one before returned", async () => {
    const add = vi.spyOn(SalvageService, "addAppendix")
      .mockResolvedValueOnce({ data: report({ appendices_version: 3 }) })
      .mockResolvedValueOnce({ data: report({ appendices_version: 4 }) });
    const onReport = vi.fn();
    render(<SalvageAppendicesPanel report={report()} disabled={false} onReport={onReport} />);
    const quote = new File(["%PDF-"], "quote.pdf", { type: "application/pdf" });
    const invoice = new File(["jpg"], "invoice.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Appendix file"), { target: { files: [quote] } });
    fireEvent.click(screen.getByRole("button", { name: "Add another appendix" }));
    expect(screen.getByText("Appendix C")).toBeVisible();
    expect(screen.getByText("Appendix D")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Appendix file 2"), { target: { files: [invoice] } });
    fireEvent.change(screen.getByLabelText("Note", { selector: "#appendix-new-2-note" }), { target: { value: "Paid" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Attach 2/ })));
    expect(add.mock.calls).toEqual([
      ["r1", quote, { title: "quote", note: "" }, 2],
      ["r1", invoice, { title: "invoice", note: "Paid" }, 3],
    ]);
    expect(onReport).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("status")).toHaveTextContent("2 appendices attached.");
    // Back to one empty row.
    expect(screen.getByLabelText("Title", { selector: "#appendix-new-title" })).toHaveValue("");
    expect(screen.queryByLabelText("Appendix file 2")).toBeNull();
  });

  it("keeps a refused file's row, with its reason, after the ones before it attach", async () => {
    vi.spyOn(SalvageService, "addAppendix")
      .mockResolvedValueOnce({ data: report({ appendices_version: 3 }) })
      .mockRejectedValueOnce({ response: { data: { message: "This PDF has 61 pages; an appendix can have at most 60." } } });
    render(<SalvageAppendicesPanel report={report()} disabled={false} onReport={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("Appendix file"), { target: { files: [new File(["x"], "quote.pdf", { type: "application/pdf" })] } });
    fireEvent.click(screen.getByRole("button", { name: "Add another appendix" }));
    fireEvent.change(screen.getByLabelText("Appendix file 2"), { target: { files: [new File(["x"], "big.pdf", { type: "application/pdf" })] } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Attach 2/ })));
    expect(screen.getByRole("alert")).toHaveTextContent('1 attached. "big" was not attached: This PDF has 61 pages');
    expect(screen.getByLabelText("Title", { selector: "#appendix-new-title" })).toHaveValue("big");
    expect(screen.queryByLabelText("Appendix file 2")).toBeNull();
  });

  it("stops adding rows at the report's 20 appendices, and removes a row with its X", () => {
    const many = Array.from({ length: 18 }, (_, i) => ({ id: `a-${i}`, title: `Doc ${i}`, note: "", kind: "pdf" as const, url: "https://cdn.example/a.pdf", pageCount: 1, filename: "a.pdf", bytes: 1 }));
    render(<SalvageAppendicesPanel report={report({ appendices: many })} disabled={false} onReport={vi.fn()} />);
    const plus = screen.getByRole("button", { name: "Add another appendix" });
    fireEvent.click(plus);
    expect(plus).toBeDisabled();
    expect(screen.getByText("A report can have up to 20 appendices.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Remove new appendix T" }));
    expect(plus).toBeEnabled();
    expect(screen.queryByLabelText("Appendix file 2")).toBeNull();
  });
});

describe("Salvage units in the preview", () => {
  it("adds a unit without photos and edits a unit's fields", () => {
    const onChange = vi.fn();
    const { rerender } = render(<SalvageUnitsPreview units={[]} onChange={onChange} disabled={false} appendices={[]} />);
    fireEvent.click(screen.getByRole("button", { name: /Add unit/ }));
    expect(onChange).toHaveBeenCalledWith([{ research: false }]);
    rerender(<SalvageUnitsPreview units={[{ id: "u2", unit_label: "Lead", imageUrls: ["https://cdn.example/1.jpg"] }]} onChange={onChange} disabled={false} appendices={[]} />);
    fireEvent.change(screen.getByLabelText("Licence plate"), { target: { value: "ABC" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "u2", unit_label: "Lead", imageUrls: ["https://cdn.example/1.jpg"], licence_plate: "ABC" }]);
  });

  // Owner, 2026-12-05: a unit's sections the software drafted are tagged until edited; its shop supplies and tax rates are editable.
  function Units({ initial, onChange }: { initial: SalvageUnit[]; onChange: (units: SalvageUnit[]) => void }) {
    const [units, setUnits] = useState(initial);
    return <SalvageUnitsPreview units={units} onChange={(next) => { onChange(next); setUnits(next); }} disabled={false} appendices={[]} />;
  }
  const drafted: SalvageUnit = {
    id: "u2", unit_label: "Lead trailer", imageUrls: ["https://cdn.example/1.jpg", "https://cdn.example/2.jpg"],
    repair_notes: "PST is not applicable.", tax_rate: 11, photo_captions: [" Serial  plate. ", "Left side."],
    software_drafts: { repair_notes: "PST is not applicable.", tax_rate: 11, photo_captions: ["Serial plate.", "Rear doors."] },
  };
  // Each box's tag is its description (owner 2026-12-19: "mark every box").
  const box = (id: string) => document.getElementById(id)!;

  it("tags a unit's drafted estimate notes, tax rate and captions until each is edited", () => {
    const onChange = vi.fn();
    render(<Units initial={[drafted]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("tab", { name: /Repair estimate/ }));
    expect(box("unit2-repair_notes")).toHaveAccessibleDescription("Software draft");
    expect(box("unit2-tax_rate")).toHaveAccessibleDescription(/^Software draft/);
    fireEvent.click(screen.getByRole("tab", { name: /Photos/ }));
    expect(screen.getByLabelText("Caption for photo 1")).toHaveAccessibleDescription("Software draft");
    expect(screen.getByLabelText("Caption for photo 2")).toHaveAccessibleDescription("Optional");

    fireEvent.change(screen.getByLabelText("Caption for photo 1"), { target: { value: "Serial plate, trailer." } });
    expect(screen.getByLabelText("Caption for photo 1")).toHaveAccessibleDescription("Optional");
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "5" } });
    expect(box("unit2-tax_rate")).toHaveAccessibleDescription(/^Optional/);
    expect(box("unit2-repair_notes")).toHaveAccessibleDescription("Software draft");
    fireEvent.change(screen.getByLabelText(/Estimate notes/), { target: { value: "GST is the responsibility of the insured." } });
    expect(box("unit2-repair_notes")).toHaveAccessibleDescription("Optional");
    expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ tax_rate: 5, repair_notes: "GST is the responsibility of the insured.", photo_captions: ["Serial plate, trailer.", "Left side."] })]);
  });

  it("edits a unit's shop supplies and tax rates, blank as null", () => {
    const onChange = vi.fn();
    render(<Units initial={[{ id: "u3", unit_label: "Pup trailer" }]} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("tab", { name: /Repair estimate/ }));
    expect(screen.queryByText("Software draft")).not.toBeInTheDocument();
    expect(box("unit2-taxes")).not.toHaveAccessibleDescription(/Leave blank to use the rate\./);
    fireEvent.change(screen.getByLabelText(/Shop supplies \(% of labour\)/), { target: { value: "8" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "u3", unit_label: "Pup trailer", shop_supplies_rate: 8 }]);
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "13" } });
    expect(box("unit2-taxes")).toHaveAccessibleDescription("Optional Leave blank to use the rate.");
    fireEvent.change(screen.getByLabelText(/Tax rate \(%\)/), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith([{ id: "u3", unit_label: "Pup trailer", shop_supplies_rate: 8, tax_rate: null }]);
  });

  // Owner 2026-12-23: "A Research tab for Unit 2", as unit 1 has.
  describe("a researched unit", () => {
    const inputs = {
      year: 2022, make: "Kubota", model: "RTV-X1140", trim: null, powertrain: null, vin: null, odometer: 300, odometerUnit: "hr", province: "SK", market: "Regina",
      effectiveDate: "2026-12-20", lossType: "Theft", condition: "Good", damageDescription: null, documentedBrand: null, brandProvince: null, brandEvidenceRef: null,
      currency: "CAD", repairItems: [], labourItems: [], labourRate: null, charges: [], sellerCosts: { fees: null, transport: null, storage: null, disposal: null },
      suppliedComparables: [], suppliedReferences: [], overrides: { preLoss: null, asIs: null },
    } as SalvageAssessmentInputs;
    const conclusion = { amount: 21000, low: 20000, high: 22000, currency: "CAD", priceBasis: "sold", status: "supported", comparableIds: [], method: "Median", referenceIds: [] };
    const assessment = {
      schemaVersion: 2, generatedAt: "2026-12-20T00:00:00.000Z", inputs, researchedInputs: inputs, stale: false, photoFindings: [], candidates: [], comparables: [], references: [],
      valuations: { preLoss: conclusion, asIs: { ...conclusion, amount: null } },
      repairs: { parts: [], labour: [], charges: [], partsTotal: null, labourTotal: null, chargesTotal: null, knownSubtotal: 0, total: null, status: "incomplete" },
      netRecovery: { gross: null, deductions: inputs.sellerCosts, knownDeductions: 0, total: null, status: "incomplete", formula: "" }, limitations: [], research: {},
    } as unknown as SalvageAssessmentV2;
    const unit: SalvageUnit = { id: "u2", unit_label: "Side-by-side", make: "Kubota", vin: "RTV61234", damage_description: "None seen", imageUrls: ["https://cdn.example/1.jpg"], assessment };

    it("edits the unit's own research and leaves its facts there", () => {
      const onChange = vi.fn();
      render(<Units initial={[unit]} onChange={onChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      // A machine's serial number stays a box; make, condition and damage move to the Research tab.
      expect(box("unit2-vin")).toHaveValue("RTV61234");
      expect(box("unit2-make")).toBeNull();
      expect(box("unit2-damage_description")).toBeNull();
      fireEvent.click(screen.getByRole("tab", { name: /Research/ }));
      fireEvent.change(screen.getByLabelText("Assessment model"), { target: { value: "RTV-X1100C" } });
      expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ id: "u2", assessment, assessment_inputs: { ...inputs, model: "RTV-X1100C" } })]);
      expect(screen.getByLabelText("Assessment model")).toHaveValue("RTV-X1100C");
    });

    it("has no Research tab before the unit is researched", () => {
      render(<Units initial={[drafted]} onChange={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      expect(screen.queryByRole("tab", { name: /Research/ })).toBeNull();
      expect(box("unit2-make")).toBeInTheDocument();
    });

    it("chooses Not inspected (stolen) for the unit", () => {
      const onChange = vi.fn();
      render(<Units initial={[unit]} onChange={onChange} />);
      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      fireEvent.click(screen.getByRole("tab", { name: /Inspection/ }));
      fireEvent.change(box("unit2-inspection_status"), { target: { value: "not_inspected_stolen" } });
      expect(onChange).toHaveBeenLastCalledWith([expect.objectContaining({ inspection_status: "not_inspected_stolen" })]);
      expect(screen.getByText(/certifies that this unit was not inspected/)).toBeVisible();
    });
  });
});
