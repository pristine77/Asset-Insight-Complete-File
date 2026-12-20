/**
 * Owner, 2026-12-20, on the Unit 1 tabs (Details · Inspection & damage · Repair
 * estimate · Valuation · Photos · Research): "make this tab more obvious so
 * user knows to click at sections". The tabs say to click each one, are
 * numbered, tick the ones already opened, and each tab ends with a Next button.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PreviewTabs } from "./SalvagePreviewParts";

const tabs = [
  { key: "details", label: "Details", content: <p>Details panel</p> },
  { key: "value", label: "Valuation", content: <p>Valuation panel</p> },
  { key: "photos", label: "Photos", count: 7, content: <p>Photos panel</p> },
];

describe("Salvage unit tabs are easy to see and use (owner 2026-12-20)", () => {
  it("tells the user to click each tab and numbers them", () => {
    render(<PreviewTabs id="unit1" label="Unit 1 sections" tabs={tabs} />);
    expect(screen.getByRole("tablist", { name: "Unit 1 sections" })).toHaveAccessibleDescription("This unit has 3 tabs. Click each one to check and edit it.");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["1Details", "2Valuation", "3Photos7"]);
    // The numbers are not read out as part of each tab's name.
    expect(screen.getByRole("tab", { name: "Photos7" })).toBeInTheDocument();
  });

  it("moves to the next tab from a Next button and ticks the tabs already opened", () => {
    render(<PreviewTabs id="unit1" label="Unit 1 sections" tabs={tabs} />);
    fireEvent.click(screen.getByRole("button", { name: "Next: Valuation" }));
    const valuation = screen.getByRole("tab", { name: "Valuation" });
    expect(valuation).toHaveAttribute("aria-selected", "true");
    expect(valuation).toHaveFocus();
    expect(screen.getByText("Valuation panel")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Details" })).toHaveAttribute("title", "Opened");
    expect(screen.getByRole("tab", { name: "Photos7" })).not.toHaveAttribute("title");
    fireEvent.click(screen.getByRole("button", { name: "Next: Photos" }));
    // The last tab has no Next button.
    expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
    expect(screen.getByRole("tab", { name: "Valuation" })).toHaveAttribute("title", "Opened");
  });
});
