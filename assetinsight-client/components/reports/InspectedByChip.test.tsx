import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { InspectedByChip, inspectorRunRange, inspectorRuns, lotInspectedBy } from "./InspectedByChip";

describe("who inspected each lot of a merged report", () => {
  it("reads the name the merge saved, and nothing else", () => {
    expect(lotInspectedBy({ merge_inspected_by: "  Jay   Francis " })).toBe("Jay Francis");
    expect(lotInspectedBy({ merge_inspected_by: 42 })).toBe("");
    expect(lotInspectedBy({ appraiser: "Someone" })).toBe("");
    expect(lotInspectedBy(null)).toBe("");
  });

  it("groups consecutive lots by the same person into one run", () => {
    const lots = [
      { lot_number: "1", merge_inspected_by: "Jay Francis" },
      { lot_number: "2", merge_inspected_by: "Jay Francis" },
      { lot_number: "3", merge_inspected_by: "Chad Guay" },
      { lot_number: "4" },
    ];
    const runs = inspectorRuns(lots, (lot) => String((lot as { lot_number: string }).lot_number));
    expect(runs[0]).toBe(runs[1]);
    expect(runs[0]).toMatchObject({ name: "Jay Francis", start: 0, count: 2 });
    expect(inspectorRunRange(runs[0]!)).toBe("Lots 1 to 2 (2 lots)");
    expect(inspectorRunRange(runs[2]!)).toBe("Lot 3");
    expect(runs[3]).toBeUndefined();
  });

  it("draws a small named label, or nothing without a name", () => {
    const { container, rerender } = render(<InspectedByChip name="Riley McEleney" />);
    expect(screen.getByLabelText("Inspected by Riley McEleney")).toHaveTextContent("Riley McEleney");
    rerender(<InspectedByChip name="" />);
    expect(container).toBeEmptyDOMElement();
  });
});
