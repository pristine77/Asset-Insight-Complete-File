import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ListNumber, { ListNumberCell, ListNumberHeader, listNumber } from "./ListNumber";

describe("ListNumber", () => {
  it("shows the number and tells assistive technology its place in the list", () => {
    render(<ListNumber value={3} total={15} />);

    const badge = screen.getByRole("img", { name: "3 of 15" });
    expect(badge).toHaveTextContent(/^3$/);
  });

  it("numbers a table row in a narrow # column", () => {
    render(
      <table>
        <thead>
          <tr>
            <ListNumberHeader />
            <th>Name</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <ListNumberCell value={21} total={40} />
            <td>Item</td>
          </tr>
        </tbody>
      </table>
    );

    expect(screen.getByRole("columnheader", { name: "Number" })).toHaveTextContent("#");
    const cell = screen.getAllByRole("cell")[0];
    expect(cell).toHaveAttribute("data-label", "#");
    expect(within(cell).getByRole("img", { name: "21 of 40" })).toHaveTextContent(/^21$/);
  });

  it("carries the count on across pages", () => {
    expect(listNumber(0)).toBe(1);
    expect(listNumber(4)).toBe(5);
    expect(listNumber(0, 2, 20)).toBe(21);
    expect(listNumber(2, 3, 50)).toBe(103);
  });
});
