import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import API from "@/lib/api";
import { SALVAGE_MAX_IMAGES, SalvageService, type SalvageDetails, type SalvageAssessmentV2 } from "./salvage";

vi.mock("@/lib/api", () => ({ default: { post: vi.fn(), get: vi.fn(), patch: vi.fn() } }));

const details: SalvageDetails = {
  report_date: "2026-09-06", file_number: "SALVAGE-001", date_received: "2026-09-06",
  claim_number: "CLAIM-001", policy_number: "POLICY-001", appraiser_name: "Test Appraiser",
  appraiser_phone: "1234567890", appraiser_email: "appraiser@example.test", adjuster_name: "Adjuster",
  insured_name: "Insured", company_name: "Company", company_address: "Test address",
  appraiser_comments: "Test notes", next_report_due: "2026-09-07", language: "en", currency: "CAD",
};
const photos = (count: number) => Array.from({ length: count }, (_, index) =>
  new File([`photo-${index}`], `photo-${index}.jpg`, { type: "image/jpeg" }));

describe("SalvageService upload contract", () => {
  const accepted = { accepted: true, reportId: "123456789012345678901234", jobId: "job-1", phase: "processing", message: "Accepted" };
  const host = "https://abc.r2.cloudflarestorage.com/photos/";
  const headers = { "Content-Type": "image/jpeg", "If-None-Match": "*", "x-amz-checksum-sha256": "signed-checksum" };
  type Entry = { fileId: string; name: string; type: string; fieldname: string; size: number; sha256?: string };
  const targets = (files: Entry[], uploaded = 0) => ({
    data: { data: { sessionId: "sid", files: files.map(({ fileId, type }, index) => index < uploaded ? { fileId, uploaded: true } :
      { fileId, contentType: type, uploadUrl: host + fileId, headers: { ...headers, "Content-Type": type } }) } },
  });
  const sent: { method: string; url: string; body: File; headers: Record<string, string> }[] = [];
  let active = 0, peak = 0, status = 200;
  beforeEach(() => {
    active = peak = sent.length = 0;
    status = 200;
    vi.stubGlobal("XMLHttpRequest", class {
      headers: Record<string, string> = {};
      url = "";
      method = "";
      upload = {};
      status = 0;
      onload?: () => void;
      onerror?: () => void;
      open(method: string, url: string) { this.method = method; this.url = url; }
      setRequestHeader(key: string, value: string) { this.headers[key] = value; }
      send(body: File) {
        sent.push({ body, headers: this.headers, method: this.method, url: this.url });
        peak = Math.max(peak, ++active);
        queueMicrotask(() => {
          active--;
          this.status = status;
          if (status) this.onload?.();
          else this.onerror?.();
        });
      }
    });
    vi.mocked(API.post).mockReset().mockImplementation(async (url, body) =>
      url === "/salvage/upload-session" ? targets((body as { files: Entry[] }).files) : { data: accepted });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("keeps reports without photos on the existing metadata-only path", async () => {
    await expect(SalvageService.create(details, [])).resolves.toEqual(accepted);
    const [url, body] = vi.mocked(API.post).mock.calls[0];
    expect(url).toBe("/salvage");
    expect(JSON.parse(String((body as FormData).get("details")))).toEqual(details);
    expect((body as FormData).getAll("images")).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it.each([1, 10, 50, 51, 200, SALVAGE_MAX_IMAGES])("sends all %i photos to R2 with bounded concurrency and no photo bytes to the API", async (count) => {
    const images = photos(count);
    const onUploadProgress = vi.fn();
    await expect(SalvageService.create({ ...details, client_submission_id: "stable" }, images, { onUploadProgress })).resolves.toEqual(accepted);
    const calls = vi.mocked(API.post).mock.calls;
    expect(calls.map(([url]) => url)).toEqual(["/salvage/upload-session", "/salvage/upload-session/sid/complete"]);
    const body = calls[0][1] as { details: SalvageDetails; files: Entry[] };
    expect(body.details).toEqual({ ...details, client_submission_id: "stable" });
    expect(body.files.map(({ name }) => name)).toEqual(images.map(({ name }) => name));
    expect(body.files.every((item, index) => item.fileId === `images-${index}` && item.fieldname === "images"
      && item.type === "image/jpeg" && item.size === images[index].size && !("file" in item))).toBe(true);
    expect(JSON.stringify(body).length).toBeLessThan(250_000);
    expect(calls[1][1]).toEqual({});
    expect(peak).toBe(Math.min(count, 4));
    expect(sent).toHaveLength(count);
    expect(sent.every((item, index) => item.body === images[index] && item.method === "PUT" && item.url === host + body.files[index].fileId)).toBe(true);
    expect(sent[0].headers).toEqual(headers);
    const values = onUploadProgress.mock.calls.map(([fraction]) => fraction);
    expect(values).toEqual(values.slice().sort((a, b) => a - b));
    expect(values.at(-1)).toBe(1);
    expect(values.at(-2)).toBeLessThan(1);
  });

  it("hashes the clean files in order without buffering the whole set", async () => {
    const { createHash, webcrypto } = await import("node:crypto");
    vi.stubGlobal("crypto", webcrypto);
    const files = photos(3);
    let reading = 0;
    files.forEach((file, i) => Object.defineProperty(file, "arrayBuffer", { value: async () => {
      expect(++reading).toBe(1);
      await Promise.resolve();
      reading--;
      return new TextEncoder().encode(`photo-${i}`).buffer;
    } }));
    await SalvageService.create({ ...details, client_submission_id: "checksum" }, files);
    const manifest = (vi.mocked(API.post).mock.calls[0][1] as { files: Entry[] }).files;
    expect(manifest.map((file) => file.sha256)).toEqual(files.map((_, i) => createHash("sha256").update(`photo-${i}`).digest("hex")));
  });

  it("fits 500 heavily annotated photos in a small manifest without mutating any captions or damage extents", async () => {
    const points: [number, number][] = Array.from({ length: 400 }, (_, i) => {
      const t = Math.PI * i / 200;
      return [Number((0.51 + 0.12 * Math.cos(t)).toFixed(4)), Number((0.51 + 0.24 * Math.sin(t)).toFixed(4))];
    });
    const marks = Array.from({ length: 250 }, (_, photoIndex) => ({ photoIndex, loops: Array.from({ length: 4 }, () => ({ points })) }));
    const marked = { ...details, damage_marks: marks, additional_units: [{ damage_marks: marks, photo_captions: ["Trailer"] }] };
    await SalvageService.create(marked, photos(250), undefined, [photos(250)]);
    const payload = (vi.mocked(API.post).mock.calls[0][1] as { details: SalvageDetails }).details;
    expect(JSON.stringify(payload).length).toBeLessThan(2_100_000);
    for (const unit of [payload, payload.additional_units![0]]) {
      expect(unit.damage_marks).toHaveLength(250);
      const loop = unit.damage_marks![249].loops[3];
      expect(loop.points.length).toBeLessThanOrEqual(60);
      expect(loop.points[0]).toEqual(points[0]);
      expect(loop.points.at(-1)).toEqual(points.at(-1));
      for (const axis of [0, 1]) {
        const before = points.map(point => point[axis]);
        const after = loop.points.map(point => point[axis]);
        expect([Math.min(...after), Math.max(...after)]).toEqual([Math.min(...before), Math.max(...before)]);
      }
    }
    expect(payload.additional_units![0].photo_captions).toEqual(["Trailer"]);
    expect(marked.damage_marks[0].loops[0].points).toHaveLength(400);
  });

  it("allows one additional unit to use all 500 slots and preserves its photo order", async () => {
    const unitImages = photos(500);
    await SalvageService.create({ ...details, additional_units: [{ unit_label: "Trailer" }] }, [], undefined, [unitImages]);
    const body = vi.mocked(API.post).mock.calls[0][1] as { files: Entry[]; details: SalvageDetails };
    expect(body.details.additional_units).toEqual([{ unit_label: "Trailer", photo_count: 500 }]);
    expect(body.files.every(({ fieldname }) => fieldname === "unit_images")).toBe(true);
    expect(sent.every((item, index) => item.body === unitImages[index])).toBe(true);
  });

  it("enforces a shared report cap, per-file safety and ownership before posting", async () => {
    await expect(SalvageService.create(details, photos(501))).rejects.toThrow("up to 500 images");
    await expect(SalvageService.create({ ...details, additional_units: [{}] }, photos(499), undefined, [photos(2)])).rejects.toThrow("up to 500 images");
    await expect(SalvageService.create(details, [], undefined, [photos(1)])).rejects.toThrow("belong to a unit");
    const large = photos(1)[0];
    Object.defineProperty(large, "size", { value: 25 * 1024 * 1024 + 1 });
    await expect(SalvageService.create(details, [large])).rejects.toThrow("25 MB");
    await expect(SalvageService.create(details, [new File([], "empty.jpg")])).rejects.toThrow("empty");
    await expect(SalvageService.create(details, [new File(["x"], "x.pdf", { type: "application/pdf" })])).rejects.toThrow("supported photo");
    await expect(SalvageService.create(details, photos(1), { authSession: { revision: -1 } })).rejects.toThrow();
    expect(API.post).not.toHaveBeenCalled();
    expect(sent).toHaveLength(0);
  });

  it("uses a valid image extension when the browser did not supply a MIME type", async () => {
    await SalvageService.create(details, [new File(["image"], "photo.HEIC")]);
    expect(sent[0].headers["Content-Type"]).toBe("image/heic");
  });

  it("skips verified objects and completes a conditional retry only after server confirmation", async () => {
    status = 412;
    vi.mocked(API.post).mockImplementationOnce(async (_, body) => targets((body as { files: Entry[] }).files, 2));
    const files = photos(3);
    await expect(SalvageService.create(details, files)).resolves.toEqual(accepted);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toBe(files[2]);
    expect(API.post).toHaveBeenLastCalledWith("/salvage/upload-session/sid/complete", {});
  });

  it("refuses a rejected receipt even if the storage server returned 412", async () => {
    status = 412;
    vi.mocked(API.post).mockImplementationOnce(async (_, body) => targets((body as { files: Entry[] }).files))
      .mockResolvedValueOnce({ data: { ...accepted, accepted: false } });
    await expect(SalvageService.create(details, photos(1))).rejects.toThrow("did not confirm");
    expect(sent).toHaveLength(1);
  });

  it("keeps captures intact after failed direct uploads without relaying them through the server", async () => {
    status = 0;
    await expect(SalvageService.create(details, photos(1))).rejects.toThrow("upload failed");
    expect(API.post).toHaveBeenCalledTimes(1);
    expect(sent).toHaveLength(3);
  });

  it("refuses missing or non-storage upload targets before sending a byte", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { data: { sessionId: "sid", files: [] } } })
      .mockResolvedValueOnce({ data: { data: { sessionId: "sid", files: [{ fileId: "images-0", uploadUrl: "https://unrelated.example/path" }] } } });
    await expect(SalvageService.create(details, photos(1))).rejects.toThrow("could not be prepared");
    await expect(SalvageService.create(details, photos(1))).rejects.toThrow("could not be prepared");
    expect(sent).toHaveLength(0);
  });

  it("returns the original receipt on an accepted retry and never starts another transfer", async () => {
    vi.mocked(API.post).mockResolvedValueOnce({ data: { data: { ...accepted, alreadyQueued: true } } });
    await expect(SalvageService.create(details, photos(2))).resolves.toMatchObject({ reportId: accepted.reportId, jobId: accepted.jobId, phase: "processing" });
    expect(API.post).toHaveBeenCalledOnce();
    expect(sent).toHaveLength(0);
  });
});

describe("SalvageService revision-safe lifecycle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(API.patch).mockResolvedValue({ data: { data: { _id: "report", revision: 2 } } });
    vi.mocked(API.post).mockResolvedValue({ data: { data: { _id: "report", revision: 2 } } });
    vi.mocked(API.get).mockResolvedValue({ data: { data: { _id: "report", revision: 2 } } });
  });

  it("sends only editable preview fields with the observed revision, not media or ownership", async () => {
    await SalvageService.savePreview("report/one", {
      file_number: "REVIEWED", year: "2020", valuation: { fairMarketValue: "CAD 1000" },
      item_condition: "Damaged", damage_description: "Left door", repair_facility: "Reviewed shop",
      actual_cash_value: 1200, recommended_reserve: 500, repair_estimate: { taxes: 20 },
      parts_subtotal: 99999, labour_total: 99999,
      user: "other-user", status: "approved", imageUrls: ["https://example.test/private.jpg"],
      aiExtractedDetails: { original: true }, comparableItems: [], revision: 100,
    }, 0);
    expect(API.patch).toHaveBeenCalledWith("/salvage/report%2Fone/preview", {
      data: { file_number: "REVIEWED", year: "2020", valuation: { fairMarketValue: "CAD 1000" },
        item_condition: "Damaged", damage_description: "Left door", repair_facility: "Reviewed shop",
        actual_cash_value: 1200, recommended_reserve: 500, repair_estimate: { taxes: 20 } }, baseRevision: 0,
    });
    expect(API.post).not.toHaveBeenCalled();
  });

  it("uses explicit submit/resubmit and retry of the same report, without another create", async () => {
    await SalvageService.submit("report", 3);
    await SalvageService.submit("report", 4, true);
    await SalvageService.retry("report");
    expect(vi.mocked(API.post).mock.calls).toEqual([
      ["/salvage/report/submit", { baseRevision: 3 }],
      ["/salvage/report/resubmit", { baseRevision: 4 }],
      ["/salvage/report/retry", {}],
    ]);
  });
  it("cancels the displayed generation and resumes stopped work with revision fencing", async () => {
    await SalvageService.cancel("report/one", 7, "current-job");
    await SalvageService.retry("report/one", 8);
    expect(vi.mocked(API.post).mock.calls).toEqual([
      ["/salvage/report%2Fone/cancel", { baseRevision: 7, jobId: "current-job" }],
      ["/salvage/report%2Fone/retry", { baseRevision: 8 }],
    ]);
  });

  it("saves editable assessment inputs but never provider-owned assessment results", async () => {
    await SalvageService.savePreview("report", { assessment_inputs: { province: "ON", market: "Toronto", odometer: null, vehicleOverrides: { engineModel: "Appraiser verified", vin: null } }, assessment: {} as SalvageAssessmentV2 }, 4);
    expect(API.patch).toHaveBeenCalledWith("/salvage/report/preview", { data: { assessment_inputs: { province: "ON", market: "Toronto", odometer: null, vehicleOverrides: { engineModel: "Appraiser verified", vin: null } } }, baseRevision: 4 });
    expect(API.post).not.toHaveBeenCalled();
  });

  it("sends only allowlisted report context with revision, never rendered enrichment", async () => {
    await SalvageService.savePreview("report", {
      report_context: { intended_use: "Insurance review", pre_loss_condition: null, scope_of_work: "" },
      report_enrichment: { schemaVersion: 1, sections: [] },
    }, 8);
    expect(API.patch).toHaveBeenCalledWith("/salvage/report/preview", { baseRevision: 8,
      data: { report_context: { intended_use: "Insurance review", pre_loss_condition: null, scope_of_work: "" } } });
    expect(API.post).not.toHaveBeenCalled();
  });

  it("uses the canonical authenticated list and preview endpoints", async () => {
    await SalvageService.getReports();
    await SalvageService.getPreview("report/one");
    expect(API.get).toHaveBeenNthCalledWith(1, "/salvage");
    expect(API.get).toHaveBeenNthCalledWith(2, "/salvage/report%2Fone/preview");
  });
  it("researches only through an explicit revision-bound request with stable retry identity", async () => {
    await SalvageService.research("report/one", 7, "research-attempt-1");
    await SalvageService.research("report/one", 7, "research-attempt-1");
    expect(API.post).toHaveBeenNthCalledWith(1, "/salvage/report%2Fone/research", { baseRevision: 7, client_request_id: "research-attempt-1" });
    expect(vi.mocked(API.post).mock.calls[1]).toEqual(vi.mocked(API.post).mock.calls[0]);
    expect(API.patch).not.toHaveBeenCalled();
  });
});
