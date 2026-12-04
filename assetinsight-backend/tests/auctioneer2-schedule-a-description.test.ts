import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Auctioneer2ScheduleAItem } from "../src/service/auctioneer2Client.js";
import {
  clearScheduleADescriptionCacheForTests,
  isScheduleAReference,
  scheduleADescriptionFromItems,
  withScheduleADescriptions,
} from "../src/service/auctioneerScheduleADescription.js";

function item(overrides: Partial<Auctioneer2ScheduleAItem>): Auctioneer2ScheduleAItem {
  return {
    lineId: overrides.lineId || "line-1",
    title: "",
    severalLots: false,
    parentLotId: null,
    lotCount: 0,
    sortOrder: 0,
    ...overrides,
  };
}

const blazer = item({
  lineId: "line-blazer", title: "2021 Chevy Blazer", year: "2021", make: "Chevy", model: "Blazer",
  serialNumber: "3746827342374",
});

beforeEach(() => clearScheduleADescriptionCacheForTests());

describe("isScheduleAReference", () => {
  it.each([
    "See Schedule A", "see schedule a", "Sch A", "SCH. A", "See Sched. 'A'", "As per Schedule A.",
    "See attached Schedule A", "Schedule A attached", "  Refer to the Schedule “A”  ", "Schedule A",
  ])("treats %j as only a pointer to Schedule A", (text) => {
    expect(isScheduleAReference(text)).toBe(true);
  });

  it.each([
    "Tractors, see Schedule A", "See Schedule B", "Schedule", "2021 Chevy Blazer", "", "Schedule A - farm equipment",
  ])("keeps %j as the office wrote it", (text) => {
    expect(isScheduleAReference(text)).toBe(false);
  });

  it("ignores values that are not text", () => {
    expect(isScheduleAReference(undefined)).toBe(false);
    expect(isScheduleAReference(42)).toBe(false);
  });
});

describe("scheduleADescriptionFromItems", () => {
  it("names one item by year, make, model and serial", () => {
    expect(scheduleADescriptionFromItems([blazer])).toBe("2021 Chevy Blazer (S/N 3746827342374)");
  });

  it("adds the item's own description when the office filled it in", () => {
    expect(scheduleADescriptionFromItems([{ ...blazer, description: "Leather, sunroof" }]))
      .toBe("2021 Chevy Blazer – Leather, sunroof (S/N 3746827342374)");
  });

  it("builds the name from year, make and model when there is no title", () => {
    expect(scheduleADescriptionFromItems([item({ year: "2019", make: "Kubota", model: "RTV-X1100" })]))
      .toBe("2019 Kubota RTV-X1100");
  });

  it("names the first three items in Schedule A order and counts the rest", () => {
    const items = ["E", "A", "C", "B", "D"].map((name) =>
      item({ lineId: `line-${name}`, title: `Item ${name}`, sortOrder: name.charCodeAt(0) }));
    expect(scheduleADescriptionFromItems(items)).toBe("Item A; Item B; Item C (+2 more)");
  });

  it("counts items with nothing to show among the rest", () => {
    expect(scheduleADescriptionFromItems([item({ title: "Pallet of tools", sortOrder: 1 }), item({ lineId: "x", sortOrder: 2 })]))
      .toBe("Pallet of tools (+1 more)");
  });

  it("is empty when no item has anything to show", () => {
    expect(scheduleADescriptionFromItems([])).toBe("");
    expect(scheduleADescriptionFromItems([item({})])).toBe("");
  });

  it("stays short when the titles are long", () => {
    const long = "x".repeat(150);
    const text = scheduleADescriptionFromItems([
      item({ lineId: "a", title: `First ${long}`, sortOrder: 1 }),
      item({ lineId: "b", title: `Second ${long}`, sortOrder: 2 }),
    ]);
    expect(text.length).toBeLessThanOrEqual(200);
    expect(text.startsWith("First x")).toBe(true);
    expect(text.endsWith("(+1 more)")).toBe(true);
  });

  // A Salvage Appraisal's items (owner 2026-12-03, contract 826081): no title,
  // empty fields as null, ordered by item number (passed as sortOrder).
  it("reads a Salvage Appraisal's items the same way", () => {
    expect(scheduleADescriptionFromItems([
      { year: null, make: null, model: null, description: "Shop tools", serialNumber: null, sortOrder: 2 },
      { year: "2011", make: "Toyota", model: null, description: null, serialNumber: "111111", sortOrder: 1 },
    ])).toBe("2011 Toyota (S/N 111111); Shop tools");
    expect(scheduleADescriptionFromItems([{ year: 2019, make: "CAT", model: "950M" }])).toBe("2019 CAT 950M");
  });
});

describe("withScheduleADescriptions", () => {
  const user = "65f0c0ffee0000000000aaaa";

  it("replaces 'See Schedule A' and a Schedule A row's blank description, never the office's words", async () => {
    const read = vi.fn(async () => ({ items: [blazer] }));
    const rows = [
      { contractId: "826015", description: "See Schedule A", kind: "unknown" },
      { contractId: "826016", description: "Farm equipment", kind: "unknown" },
      // Blank on a Schedule A contract (owner 2026-12-04, the "—" rows).
      { contractId: "826017", kind: "scheduleA" },
    ];
    const result = await withScheduleADescriptions(rows, user, read);
    expect(result).toEqual([
      { contractId: "826015", description: "2021 Chevy Blazer (S/N 3746827342374)", kind: "unknown" },
      rows[1],
      { contractId: "826017", description: "2021 Chevy Blazer (S/N 3746827342374)", kind: "scheduleA" },
    ]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledWith("826015", "");
    expect(read).toHaveBeenCalledWith("826017", "");
    expect(rows[0].description).toBe("See Schedule A");
  });

  it("reads a blank description only where Auctioneer says the contract has a Schedule A", async () => {
    const read = vi.fn(async () => ({ items: [blazer] }));
    const rows = [
      // An Unknown Number of Lots contract: no read, nothing shown.
      { contractId: "826090", description: "", kind: "unknown" },
      // A row of kind "unknown" whose contract Auctioneer says has a Schedule A.
      { contractId: "826082", description: "  ", kind: "unknown" },
    ];
    const result = await withScheduleADescriptions(rows, user, read, { scheduleAContractIds: new Set(["826082"]) });
    expect(result).toEqual([rows[0], { contractId: "826082", description: "2021 Chevy Blazer (S/N 3746827342374)", kind: "unknown" }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith("826082", "");
  });

  it("reads a Proposal list row's items for this user only", async () => {
    const read = vi.fn(async () => ({ items: [blazer, { ...blazer, assetInsightUserId: user, sentToAssetInsight: true, title: "My mower", serialNumber: undefined }] }));
    const [row] = await withScheduleADescriptions(
      [{ contractId: "826044", description: "Sch A", kind: "unknown", proposalList: true }], user, read);
    expect(read).toHaveBeenCalledWith("826044", user);
    expect(row.description).toBe("My mower");
  });

  it("never shows another user's Proposal items from a whole-contract read", async () => {
    const mine = item({ lineId: "mine", title: "My tractor", assetInsightUserId: user, sentToAssetInsight: true, sortOrder: 1 });
    const theirs = item({ lineId: "theirs", title: "Their loader", assetInsightUserId: "someone-else", sentToAssetInsight: true, sortOrder: 2 });
    const read = vi.fn(async () => ({ items: [mine, theirs] }));
    const [row] = await withScheduleADescriptions([{ contractId: "1", description: "See Schedule A", kind: "unknown" }], user, read);
    expect(row.description).toBe("My tractor");
  });

  it("keeps the office's words when Auctioneer cannot answer or the list is empty", async () => {
    const rows = [{ contractId: "1", description: "See Schedule A", kind: "unknown" }];
    expect(await withScheduleADescriptions(rows, user, async () => undefined)).toEqual(rows);
    expect(await withScheduleADescriptions(rows, user, async () => { throw new Error("down"); })).toEqual(rows);
    expect(await withScheduleADescriptions(rows, user, async () => ({ items: [] }))).toEqual(rows);
  });

  it("does not hold the list up for a slow read, and uses it once it arrives", async () => {
    let finish!: (value: { items: Auctioneer2ScheduleAItem[] }) => void;
    const read = vi.fn(() => new Promise<{ items: Auctioneer2ScheduleAItem[] }>((resolve) => { finish = resolve; }));
    const rows = [{ contractId: "1", description: "See Schedule A", kind: "unknown" }];
    expect(await withScheduleADescriptions(rows, user, read, { waitMs: 5 })).toEqual(rows);
    finish({ items: [blazer] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [row] = await withScheduleADescriptions(rows, user, read, { waitMs: 5 });
    expect(row.description).toBe("2021 Chevy Blazer (S/N 3746827342374)");
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("answers from its cache until Refresh reads again", async () => {
    const read = vi.fn(async () => ({ items: [blazer] }));
    const rows = [{ contractId: "1", description: "See Schedule A", kind: "unknown" }];
    await withScheduleADescriptions(rows, user, read);
    await withScheduleADescriptions(rows, user, read);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockResolvedValueOnce({ items: [{ ...blazer, title: "2022 Chevy Blazer" }] });
    const [row] = await withScheduleADescriptions(rows, user, read, { fresh: true });
    expect(row.description).toBe("2022 Chevy Blazer (S/N 3746827342374)");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not reuse stale text when Refresh fails or an earlier read finishes late", async () => {
    let finish!: (value: { items: Auctioneer2ScheduleAItem[] }) => void;
    const rows = [{ contractId: "1", description: "See Schedule A", kind: "scheduleA" }];
    const slow = () => new Promise<{ items: Auctioneer2ScheduleAItem[] }>((resolve) => { finish = resolve; });
    expect(await withScheduleADescriptions(rows, user, slow, { waitMs: 5 })).toEqual(rows);
    const updated = async () => ({ items: [{ ...blazer, title: "Updated truck", serialNumber: undefined }] });
    const [refreshed] = await withScheduleADescriptions(rows, user, updated, { fresh: true });
    expect(refreshed.description).toBe("Updated truck");

    finish({ items: [blazer] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const [cached] = await withScheduleADescriptions(rows, user, slow);
    expect(cached.description).toBe("Updated truck");
    expect(await withScheduleADescriptions(rows, user, async () => undefined, { fresh: true })).toEqual(rows);
  });

  it("leaves Salvage Appraisal rows alone", async () => {
    const read = vi.fn(async () => ({ items: [blazer] }));
    const rows = [{ contractId: "1", description: "See Schedule A", kind: "salvageAppraisal" }];
    expect(await withScheduleADescriptions(rows, user, read)).toEqual(rows);
    expect(read).not.toHaveBeenCalled();
  });
});
