/**
 * A wrong address gets the website's own "page not found" with a way back to
 * the dashboard (owner, 2026-11-28, "do 5-9").
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import NotFound, { metadata } from "./not-found";

describe("page not found", () => {
  it("names the problem and links back to the dashboard", () => {
    render(<NotFound />);
    expect(screen.getByText("404")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    expect(screen.getByText("The address may be old or mistyped.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to dashboard" })).toHaveAttribute("href", "/dashboard");
    expect(screen.getByRole("img", { name: "Asset Insight" })).toBeInTheDocument();
    expect(metadata.title).toBe("Page not found");
  });

  it("styles the way back with the site's primary-button classes", () => {
    render(<NotFound />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    // A plain link's Tailwind text colour loses to globals.css "a { color: inherit }"
    // (dark text on blue); app-button--primary sets the white itself.
    expect(screen.getByRole("link", { name: "Back to dashboard" })).toHaveClass("app-button", "app-button--primary");
  });
});
