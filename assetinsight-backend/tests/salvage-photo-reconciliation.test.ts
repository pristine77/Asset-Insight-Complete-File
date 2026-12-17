import { describe, expect, it } from "vitest";
import type { SalvagePhotoFinding } from "../src/service/salvageAssessment.js";
import { SalvagePhotoReconciliation } from "../src/service/salvagePhotoReconciliation.js";

const id = (number: number) => "photo-" + String(number).padStart(3, "0");
const photo = (number: number): SalvagePhotoFinding => ({
  photoId: id(number), status: "analyzed", caption: "Angle " + number,
  observations: ["Evidence " + number], facts: [], uncertainties: [],
});
const repair = (description: string, number: number, priorRepairId: string | null = null, labourTask = "") => ({
  description, photoIds: [id(number)], needsPart: true, quantity: 1, labourTask, labourHours: 2, priorRepairId,
});

describe("Salvage photo repair reconciliation", () => {
  it("replays five 100-photo batches exactly with one charge and 500 separate, unchanged photo records", () => {
    const batches = Array.from({ length: 5 }, (_, i) => {
      const photos = Array.from({ length: 100 }, (_, j) => photo(i * 100 + j + 1));
      return { photos, suggestions: [{
        ...repair(i % 2 ? "LH headlamp replacement" : "Replace cracked left headlight", i * 100 + 1, i ? "repair-001" : null),
        photoIds: photos.map(p => p.photoId).reverse(),
      }] };
    });
    const before = structuredClone(batches);
    const fresh = new SalvagePhotoReconciliation();
    const resumed = new SalvagePhotoReconciliation();
    for (const batch of batches) {
      fresh.prompt();
      fresh.addBatch(batch.suggestions, batch.photos);
      // Checkpoint replay doesn't invoke the provider or generate old prompts.
      resumed.addBatch(batch.suggestions, batch.photos);
    }
    expect(fresh.suggestions()).toEqual([{
      description: "Replace cracked left headlight", needsPart: true, quantity: 1,
      labourTask: "", labourHours: 2, photoIds: batches.flatMap(batch => batch.photos.map(p => p.photoId)),
    }]);
    expect(resumed.suggestions()).toEqual(fresh.suggestions());
    expect(resumed.prompt()).toEqual(fresh.prompt());
    expect(batches).toEqual(before);
    expect(fresh.warnings).toEqual([]);
  });

  it("matches reordered part names, legacy responses and repeated same-batch estimates without adding hours or quantities", () => {
    const repairs = new SalvagePhotoReconciliation();
    const first = repair("Replace front bumper", 1, null, "Remove and replace front bumper");
    repairs.addBatch([first, { ...repair("Replace front bumper", 1), quantity: 3, labourHours: 9 }], [photo(1)]);
    repairs.addBatch([{ ...repair("Front bumper replacement", 2), priorRepairId: undefined }], [photo(2)]);
    expect(repairs.suggestions()).toEqual([{
      description: first.description, labourTask: first.labourTask, quantity: 1, labourHours: 2,
      needsPart: true, photoIds: [id(1), id(2)],
    }]);
    expect(repairs.warnings).toHaveLength(1);
    expect(repairs.warnings[0]).toContain("different repair estimates");
  });

  it("keeps different damage on the same part and ignores conflicting links to other parts, units, sides, positions and tasks", () => {
    const repairs = new SalvagePhotoReconciliation();
    repairs.addBatch([repair("Repair dent in left door", 1)], [photo(1)]);
    const distinct = [
      "Repair scratch in left door", "Repair dent in right door", "Repair dent in left door handle",
      "Repair dent in left door lower edge", "Replace dented left door", "Repair dent in left door #1",
      "Repair dent in left door #2", "Repair dent in left door unit 1", "Repair dent in left door unit 2",
    ];
    repairs.addBatch(distinct.map((description, i) => repair(description, i + 2, "repair-001")), distinct.map((_, i) => photo(i + 2)));
    repairs.addBatch([repair("Repair dent in left door", 11, "repair-001", "Repaint left door")], [photo(11)]);
    expect(repairs.suggestions().map(item => item.photoIds)).toEqual(Array.from({ length: 11 }, (_, i) => [id(i + 1)]));
  });

  it("fills missing details without using a generic first repair to absorb conflicting later damage", () => {
    const repairs = new SalvagePhotoReconciliation();
    repairs.addBatch([{ ...repair("Replace rear tyres", 1), quantity: null, labourHours: null }], [photo(1)]);
    repairs.addBatch([{ ...repair("Replace torn rear tyres", 2, "repair-001"), quantity: 2, labourHours: 3 }], [photo(2)]);
    repairs.addBatch([repair("Replace missing rear tyres", 3, "repair-001")], [photo(3)]);
    expect(repairs.suggestions()).toHaveLength(2);
    expect(repairs.suggestions()[0]).toMatchObject({ quantity: 2, labourHours: 3, photoIds: [id(1), id(2)] });
    expect(repairs.suggestions()[1].photoIds).toEqual([id(3)]);
  });

  it("keeps opposite diagonal tyre pairs even though they use the same set of words", () => {
    const repairs = new SalvagePhotoReconciliation();
    repairs.addBatch([{ ...repair("Replace front left and rear right tyres", 1), quantity: 2 }], [photo(1)]);
    repairs.addBatch([{ ...repair("Replace front right and rear left tyres", 2, "repair-001"), quantity: 2 }], [photo(2)]);
    expect(repairs.suggestions().map(row => [row.quantity, row.photoIds])).toEqual([[2, [id(1)]], [2, [id(2)]]]);
    expect(repairs.warnings).toHaveLength(1);
  });

  it("rejects ungrounded evidence, preserves new valid IDs once, and isolates units", () => {
    const repairs = new SalvagePhotoReconciliation();
    repairs.addBatch([repair("Repair hood", 1)], [photo(1)]);
    repairs.addBatch([
      null, {}, repair("Repair glass", 1), repair("Repair glass", 2), repair("Repair glass", 501),
      { ...repair("Repair bonnet", 3), photoIds: [id(1), id(2), id(3), id(3), id(4), "bogus"] },
    ], [{ ...photo(2), status: "not_analyzed" }, photo(3), photo(501)]);
    expect(repairs.suggestions().map(row => row.photoIds)).toEqual([[id(1), id(3)]]);
    const unit = new SalvagePhotoReconciliation();
    expect(unit.prompt()).not.toContain("repair-001");
    unit.addBatch([repair("Repair hood", 4, "repair-001")], [photo(4)]);
    expect(unit.suggestions().map(row => row.photoIds)).toEqual([[id(4)]]);
  });

  it("bounds UTF-8 prior prompts and makes room for evidence on existing repairs after the worksheet fills", () => {
    const repairs = new SalvagePhotoReconciliation();
    const descriptions = Array.from({ length: 402 }, (_, i) => "Panel " + i + " " + "🚙".repeat(140));
    repairs.addBatch(descriptions.slice(0, 201).map(description => repair(description, 1)), [photo(1)]);
    expect(repairs.suggestions()).toHaveLength(200);
    const prompt = repairs.prompt();
    expect(Buffer.byteLength(prompt)).toBeLessThanOrEqual(24 * 1024);
    expect(prompt).toContain("repair-001");
    expect(prompt).not.toContain("repair-200");
    expect(prompt).not.toContain("photo-001");
    prompt.split("\n").slice(1).forEach(line => expect(JSON.parse(line)).toHaveLength(4));
    repairs.addBatch(descriptions.slice(201).map(description => repair(description, 2)), [photo(2)]);
    repairs.addBatch([repair(descriptions[0], 3, "repair-001")], [photo(3)]);
    expect(repairs.suggestions()).toHaveLength(300);
    expect(repairs.suggestions()[0].photoIds).toEqual([id(1), id(3)]);
    expect(repairs.warnings).toHaveLength(2);
  });
});
