import { describe, expect, it } from "vitest";
import { repeatedLotNumbersMessage } from "./repeatedLotNumbers";

describe("repeated lot numbers", () => {
  it("names every repeated number at once, in order, with how many lots use it", () => {
    expect(repeatedLotNumbersMessage(["11", "5", "Lot 5", "7", "#7", "5", "11", "12"])).toBe(
      "3 lot numbers are used more than once: 5 (3 lots), 7 (2 lots), 11 (2 lots). Give each lot its own number."
    );
  });

  it("keeps the sentence short for one number and for very many", () => {
    expect(repeatedLotNumbersMessage(["12A", "12a", "13"])).toBe("Lot number 12A is used on 2 lots. Give each lot its own number.");
    const many = Array.from({ length: 48 }, (_, index) => index + 1);
    expect(repeatedLotNumbersMessage([...many, ...many])).toMatch(/^48 lot numbers .* 10 \(2 lots\), and 38 more\. Give/);
  });

  it("says nothing when every number is used once or is blank", () => {
    expect(repeatedLotNumbersMessage(["1", "2", "", null, undefined, " "])).toBe("");
  });
});
