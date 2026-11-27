/**
 * The Proposal Valuation lots table has bigger scroll bars (owner,
 * 2026-11-26: "Bigger scroll bars pls"). Every other scroll bar stays thin.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(process.cwd(), "app/globals.css"), "utf8").replace(/\r\n/g, "\n");
const grid = readFileSync(resolve(process.cwd(), "components/reports/proposal-valuation/ValuationGrid.tsx"), "utf8");

function rule(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing ${selector}`);
  return css.slice(start, css.indexOf("}", start));
}

describe("Proposal Valuation table scroll bars", () => {
  it("the lots table's scroller uses app-scroll-large", () => {
    expect(grid).toContain('aria-label="Proposal valuation lots table"');
    expect(grid).toContain('className="app-scroll-large min-h-0 flex-1 overflow-auto');
  });

  it("puts scrollbar-width and scrollbar-color back to auto, or Chrome ignores the ::-webkit-scrollbar size", () => {
    const block = rule(".app-scroll-large");
    expect(block).toContain("scrollbar-width: auto;");
    expect(block).toContain("scrollbar-color: auto;");
  });

  it("draws a 16px bar with a 12px thumb on a visible track", () => {
    const bar = rule(".app-scroll-large::-webkit-scrollbar");
    expect(bar).toContain("width: 16px;");
    expect(bar).toContain("height: 16px;");
    expect(css).toContain(".app-scroll-large::-webkit-scrollbar-track,\n.app-scroll-large::-webkit-scrollbar-corner {\n  background: var(--app-panel-alt);");
    const thumb = rule(".app-scroll-large::-webkit-scrollbar-thumb");
    expect(thumb).toContain("border: 2px solid transparent;");
    expect(thumb).toContain("background-clip: padding-box;");
    expect(thumb).toContain("min-height: 48px;");
  });

  it("leaves every other scroll bar thin", () => {
    expect(css).toMatch(/^\* \{[^}]*scrollbar-width: thin;/m);
  });
});
