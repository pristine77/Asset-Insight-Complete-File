/*
 * Owner, 2026-11-28: the dashboard chart runs full width with readable axis
 * labels. The SVG's drawing box follows the card's measured width (one unit
 * per pixel), so its 12px labels are 12px on screen, instead of a fixed
 * 920-wide box scaled down to tiny text or up to oversized text.
 */
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DashboardSeriesPoint } from "@/services/dashboard";
import ActivityChart from "./ActivityChart";

class FakeResizeObserver {
  observe() {}
  disconnect() {}
}

function days(count: number): DashboardSeriesPoint[] {
  return Array.from({ length: count }, (_, index) => ({
    date: new Date(Date.UTC(2026, 9, 29 + index)).toISOString().slice(0, 10),
    reports: index % 4,
    lots: index % 6,
  }));
}

function renderAtWidth(width: number, data: DashboardSeriesPoint[]) {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  render(<ActivityChart data={data} />);
  return screen.getByRole("img", { name: "Lots and reports created by date" });
}

/** Date labels along the bottom axis (the y-axis numbers are plain digits). */
function dateLabels(chart: Element) {
  return Array.from(chart.querySelectorAll("text")).filter((label) => /[A-Za-z]/.test(label.textContent || ""));
}

describe("ActivityChart sizing", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("draws at the full card width and a steady height on a desktop", () => {
    const chart = renderAtWidth(1240, days(31));
    expect(chart).toHaveAttribute("viewBox", "0 0 1240 280");
    // Wide enough for a date about every second day, never every day crammed.
    const labels = dateLabels(chart);
    expect(labels.length).toBeGreaterThan(7);
    expect(labels.length).toBeLessThanOrEqual(17);
  });

  it("keeps labels apart at phone width with a shorter plot", () => {
    const chart = renderAtWidth(340, days(31));
    expect(chart).toHaveAttribute("viewBox", "0 0 340 230");
    const xs = dateLabels(chart).map((label) => Number(label.getAttribute("x")));
    expect(xs.length).toBeGreaterThanOrEqual(2);
    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index] - xs[index - 1]).toBeGreaterThanOrEqual(48);
    }
  });

  it("still labels the first and last day of the range", () => {
    const data = days(31);
    const labels = dateLabels(renderAtWidth(1240, data)).map((label) => label.textContent);
    expect(labels[0]).toBe("29 Oct");
    expect(labels[labels.length - 1]).toBe("28 Nov");
  });
});
