import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api", () => ({ default: { get: mocks.get } }));
import {
  DraftMediaMissingError,
  ReportDraftService,
  matchMissingDraftMedia,
  type MissingDraftMedia,
  type ReportDraftRecord,
} from "./reportDrafts";

function fixture(count = 693): ReportDraftRecord {
  return {
    _id: "fixture", user: "owner", clientDraftId: "stable", type: "lotListing",
    storageMode: "r2_media", revision: 1, contractNo: "93257", formData: {},
    createdAt: "", updatedAt: "",
    lots: Array.from({ length: 85 }, (_, i) => ({ id: `lot-${i}`, lotNumber: String(i + 1), coverIndex: 0 })),
    media: Array.from({ length: count }, (_, i) => ({
      clientFileId: `photo-${i}`, lotId: `lot-${i % 75}`, slot: "main" as const,
      index: Math.floor(i / 75), originalOrder: i, name: `${i}.jpg`, mimeType: "image/jpeg", size: 1, lastModified: 1,
    })).reverse(),
  };
}

describe("account draft media restoration", () => {
  beforeEach(() => { mocks.get.mockReset(); });

  it.each(["duplicate-photo", "duplicate-lot", "unknown-lot", "unknown-slot"])("rejects %s mappings before downloading and never silently discards media", async (issue) => {
    const record = fixture(3);
    if (issue === "duplicate-photo") record.media[1].clientFileId = record.media[0].clientFileId;
    if (issue === "duplicate-lot") record.lots[1] = record.lots[0];
    if (issue === "unknown-lot") record.media[0].lotId = "missing-lot";
    if (issue === "unknown-slot") record.media[0].slot = "unknown" as "main";
    await expect(ReportDraftService.restoreLots(record)).rejects.toThrow(/saved draft/);
    expect(mocks.get).not.toHaveBeenCalled();
  });

  it.each([0, 2])("rejects a downloaded size of %i rather than returning an incomplete original", async (size) => {
    mocks.get.mockResolvedValue({ data: new Blob(["x".repeat(size)]) });
    await expect(ReportDraftService.restoreLots(fixture(1))).rejects.toThrow(/Lot 1, photo 1.*incomplete/);
  });

  it("shows the affected lot, photo and safe reason from a binary API error", async () => {
    mocks.get.mockRejectedValue({ response: { status: 502, data: new Blob([JSON.stringify({ code: "DRAFT_MEDIA_UNAVAILABLE", message: "private provider url" })]) } });
    const restoring = ReportDraftService.restoreLots(fixture(1));
    await expect(restoring).rejects.toThrow(/Lot 1, photo 1.*Storage is temporarily unavailable/);
    await expect(restoring).rejects.not.toBeInstanceOf(DraftMediaMissingError);
  });

  it("shows useful retry guidance for older backends returning a generic 404", async () => {
    mocks.get.mockRejectedValue({ response: { status: 404 } });
    await expect(ReportDraftService.restoreLots(fixture(1))).rejects.toThrow(/Retry loading the latest draft/);
  });

  it("restores 693 photos in saved lot order with four concurrent downloads and complete progress", async () => {
    let active = 0, peak = 0;
    mocks.get.mockImplementation(async () => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 0));
      active--;
      return { data: new Blob(["x"], { type: "image/jpeg" }) };
    });
    const progress = vi.fn();
    const lots = await ReportDraftService.restoreLots(fixture(), { onProgress: progress });
    expect(peak).toBe(4);
    expect(lots).toHaveLength(85);
    expect(lots.flatMap((lot) => lot.files || [])).toHaveLength(693);
    expect(lots[0].files?.map((file) => file.name)).toEqual(["0.jpg", "75.jpg", "150.jpg", "225.jpg", "300.jpg", "375.jpg", "450.jpg", "525.jpg", "600.jpg", "675.jpg"]);
    expect(lots.slice(75).every((lot) => lot.files?.length === 0)).toBe(true);
    expect(progress.mock.calls.map(([value]) => value.completed)).toEqual(Array.from({ length: 694 }, (_, i) => i));
    expect(progress).toHaveBeenLastCalledWith({ completed: 693, total: 693 });
  });

  it("cancels in-flight downloads and never starts queued photos after cancellation", async () => {
    const controller = new AbortController();
    mocks.get.mockImplementation((_path, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }));
    const restoring = ReportDraftService.restoreLots(fixture(), { signal: controller.signal });
    const rejected = expect(restoring).rejects.toThrow();
    expect(mocks.get).toHaveBeenCalledTimes(4);
    controller.abort();
    await rejected;
    expect(mocks.get).toHaveBeenCalledTimes(4);
  });

  it("does not return a partially restored lot array if any original fails", async () => {
    mocks.get.mockRejectedValueOnce(new Error("Missing original"))
      .mockResolvedValue({ data: new Blob(["x"]) });
    await expect(ReportDraftService.restoreLots(fixture())).rejects.toThrow("Missing original");
    expect(mocks.get).toHaveBeenCalledTimes(4);
  });

  it("preserves covers, extras and videos without counting or ordering them as main photos", async () => {
    mocks.get.mockResolvedValue({ data: new Blob(["x"]) });
    const record = fixture(3);
    record.lots = [{ id: "lot-0", coverIndex: 0 }];
    record.media = record.media.map((media, index) => ({ ...media, lotId: "lot-0", slot: (["video", "extra", "main"] as const)[index] }));
    const [lot] = await ReportDraftService.restoreLots(record);
    expect(lot.coverIndex).toBe(0);
    expect(lot.files?.map((file) => file.name)).toEqual(["0.jpg"]);
    expect(lot.extraFiles?.map((file) => file.name)).toEqual(["1.jpg"]);
    expect(lot.videoFiles?.map((file) => file.name)).toEqual(["2.jpg"]);
  });
});

/*
  Colin's Asset draft for contract 94726 (2026-12-08): the lots and the list
  of 289 photos were saved, but only the first 20 photos reached storage, and
  every open stopped at "Lot 2, photo 10 … missing from storage".
*/
describe("a draft whose photos partly never reached storage", () => {
  const notInStorage = (code: string) => ({ response: { status: 409, data: new Blob([JSON.stringify({ code })]) } });
  const idIn = (path: string) => decodeURIComponent(path.split("/media/")[1].split("/")[0]);

  /** Photos 1 and 3 of five (lots 2 and 4) never reached storage. */
  function storageWithout(ids: string[], code = "DRAFT_MEDIA_MISSING") {
    mocks.get.mockImplementation(async (path: string) => {
      if (ids.includes(idIn(path))) throw notInStorage(code);
      return { data: new Blob(["x"], { type: "image/jpeg" }) };
    });
  }

  beforeEach(() => { mocks.get.mockReset(); });

  it.each(["DRAFT_MEDIA_MISSING", "DRAFT_MEDIA_UPLOAD_INCOMPLETE", "DRAFT_MEDIA_SIZE_MISMATCH"])(
    "loads the rest and lists each photo not in storage (%s) by lot, place and name",
    async (code) => {
      storageWithout(["photo-1", "photo-3"], code);
      const error = await ReportDraftService.restoreLots(fixture(5)).catch((thrown) => thrown);
      expect(error).toBeInstanceOf(DraftMediaMissingError);
      expect(error.total).toBe(5);
      expect(error.missing).toEqual([
        { clientFileId: "photo-1", lotId: "lot-1", lotLabel: "2", slot: "main", position: 1, name: "1.jpg", size: 1 },
        { clientFileId: "photo-3", lotId: "lot-3", lotLabel: "4", slot: "main", position: 1, name: "3.jpg", size: 1 },
      ]);
      expect([...error.restored.keys()].sort()).toEqual(["photo-0", "photo-2", "photo-4"]);
      expect(mocks.get).toHaveBeenCalledTimes(5);
    }
  );

  it("opens with the chosen photos in their places and without the one still missing, loading nothing twice", async () => {
    storageWithout(["photo-1", "photo-3"]);
    const error: DraftMediaMissingError = await ReportDraftService.restoreLots(fixture(5)).catch((thrown) => thrown);
    mocks.get.mockClear();
    const chosen = new File(["x"], "1.jpg", { type: "image/jpeg" });

    const lots = await ReportDraftService.restoreLots(fixture(5), {
      missingMedia: { replacements: new Map([["photo-1", chosen]]), leaveOut: new Set(["photo-3"]), restored: error.restored },
    });

    expect(lots[0].files?.map((file) => file.name)).toEqual(["0.jpg"]);
    expect(lots[1].files?.[0]).toBe(chosen);
    expect(lots[3].files).toEqual([]);
    expect(lots.flatMap((lot) => lot.files || [])).toHaveLength(4);
    // Only the two that were missing are asked for again, in case they arrived since.
    expect(mocks.get.mock.calls.map(([path]) => idIn(path)).sort()).toEqual(["photo-1", "photo-3"]);
  });

  it("uses a saved original that reached storage since, rather than the chosen copy", async () => {
    storageWithout(["photo-1"]);
    const error: DraftMediaMissingError = await ReportDraftService.restoreLots(fixture(2)).catch((thrown) => thrown);
    storageWithout([]);
    const chosen = new File(["x"], "1.jpg", { type: "image/jpeg" });
    const lots = await ReportDraftService.restoreLots(fixture(2), {
      missingMedia: { replacements: new Map([["photo-1", chosen]]), leaveOut: new Set(["photo-3"]), restored: error.restored },
    });
    expect(lots[1].files).toHaveLength(1);
    expect(lots[1].files?.[0]).not.toBe(chosen);
  });

  it("requires confirmation before omitting a photo that became unavailable after the prompt", async () => {
    storageWithout(["photo-0", "photo-1"]);
    const error = await ReportDraftService.restoreLots(fixture(2), {
      missingMedia: { replacements: new Map(), leaveOut: new Set(["photo-0"]) },
    }).catch((thrown) => thrown);
    expect(error).toBeInstanceOf(DraftMediaMissingError);
    expect(error.missing.map((item: MissingDraftMedia) => item.clientFileId)).toEqual(["photo-0", "photo-1"]);
  });

  it("still asks again when a photo is still missing and the user has not chosen to leave it out", async () => {
    storageWithout(["photo-1"]);
    const restoring = ReportDraftService.restoreLots(fixture(2), {
      missingMedia: { replacements: new Map(), leaveOut: new Set() },
    });
    await expect(restoring).rejects.toBeInstanceOf(DraftMediaMissingError);
  });
});

describe("matching chosen files to the missing photos", () => {
  const missingPhoto = (id: string, name: string, size: number): MissingDraftMedia =>
    ({ clientFileId: id, lotId: "lot", lotLabel: "1", slot: "main", position: 1, name, size });
  const file = (name: string, bytes: number) => new File(["x".repeat(bytes)], name, { type: "image/jpeg" });

  it("matches by name and size, ignores every other file, and keeps earlier matches", () => {
    const missing = [missingPhoto("a", "20261117_100502.jpg", 3), missingPhoto("b", "20261117_100511.jpg", 4)];
    const first = matchMissingDraftMedia(missing, [file("20261117_100502.jpg", 3), file("holiday.jpg", 3)]);
    expect([...first.keys()]).toEqual(["a"]);
    const second = matchMissingDraftMedia(missing, [file("20261117_100511.JPG", 4)], first);
    expect(second.get("a")).toBe(first.get("a"));
    expect(second.get("b")?.name).toBe("20261117_100511.JPG");
  });

  it("matches by name alone only when that name is unique on both sides", () => {
    const resized = file("20261117_100502.jpg", 2);
    expect(matchMissingDraftMedia([missingPhoto("a", "20261117_100502.jpg", 3)], [resized]).get("a")).toBe(resized);
    expect(matchMissingDraftMedia(
      [missingPhoto("a", "IMG_0001.jpg", 3), missingPhoto("b", "IMG_0001.jpg", 5)],
      [file("IMG_0001.jpg", 2)]
    ).size).toBe(0);
    expect(matchMissingDraftMedia(
      [missingPhoto("a", "IMG_0001.jpg", 3)],
      [file("IMG_0001.jpg", 2), file("IMG_0001.jpg", 4)]
    ).size).toBe(0);
  });

  it("uses each chosen file once", () => {
    const missing = [missingPhoto("a", "same.jpg", 3), missingPhoto("b", "same.jpg", 3)];
    const matched = matchMissingDraftMedia(missing, [file("same.jpg", 3)]);
    expect(matched.size).toBe(1);
  });
});
