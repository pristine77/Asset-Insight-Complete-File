import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn(), retrieve: vi.fn(), prepare: vi.fn(), fetch: vi.fn(), fx: vi.fn(), vin: vi.fn() }));
vi.mock("../src/utils/openaiClient.js", () => ({ default: { models: { retrieve: mocks.retrieve }, responses: { create: mocks.create } } }));
vi.mock("../src/service/salvageImagePreparation.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/salvageImagePreparation.js")>(), prepareSalvagePhotos: mocks.prepare,
}));
vi.mock("../src/service/salvageEvidenceFetch.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/salvageEvidenceFetch.js")>(), fetchSalvageEvidence: mocks.fetch, fetchSalvageExchangeRate: mocks.fx,
}));
// The public VIN decoder is never called from tests.
vi.mock("../src/service/salvageVinDecode.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/service/salvageVinDecode.js")>(), decodeSalvageVin: mocks.vin,
}));
import { runEnterpriseSalvageAssessment, verifySalvageCandidate } from "../src/service/salvageResearchPipeline.js";
import { clearSalvageModelAccessCache, ensureSalvageModelAccess, newSalvageResearchCheckpoint, SalvageModelAccessError, salvageModel, SalvageResearchLimitError, SalvageResearchExecution } from "../src/service/salvageResearchExecution.js";
import { validateSalvageAssessment, refreshSalvageAssessment } from "../src/service/salvageAssessment.js";
import { salvagePhotoBatches } from "../src/service/salvageImagePreparation.js";

const response = (data: any, extra = {}) => ({ id: "resp-fixture", status: "completed", output_text: JSON.stringify(data),
  output: [], ...extra });
const subject = { year: 2011, make: "Chevrolet", model: "Equinox", odometer: 150000, odometerUnit: "km", province: "ON", market: "Ottawa", effectiveDate: "2026-09-08" };
const request = { input: "Fixture only", max_output_tokens: 100, text: { format: { type: "json_schema" as const, name: "fixture", schema: { type: "object" }, strict: true } } };

beforeEach(() => {
  vi.clearAllMocks(); vi.unstubAllEnvs();
  clearSalvageModelAccessCache(); mocks.retrieve.mockImplementation(async (model: string) => ({ id: model }));
  mocks.prepare.mockImplementation(async (urls: string[]) => urls.map(() => ({ buffer: Buffer.from("fixture"), width: 1, height: 1 })));
  mocks.fetch.mockRejectedValue(new Error("No source fixture")); mocks.fx.mockResolvedValue(null); mocks.vin.mockResolvedValue(null);
  mocks.create.mockImplementation(async (params: any) => {
    const name = params.text.format.name;
    if (name === "salvage_photo_observations") {
      const ids = params.input[0].content.filter((part: any) => part.type === "input_text" && /^photo-/.test(part.text)).map((part: any) => part.text);
      return response({ photos: ids.map((photoId: string) => ({ photoId, observations: ["Front bumper visible."], facts: [], uncertainties: [] })), repairSuggestions: [] });
    }
    if (name === "salvage_research_plan") return response({ summary: "Local market evidence first.", missingFacts: [], priorities: ["Verify identity"], limitations: [] });
    if (name === "salvage_market_candidates") return response({ candidates: [], expansionReasons: [], limitations: [] },
      { output: [{ type: "web_search_call", action: { type: "search", sources: [{ url: "https://public.example.com/market" }] } }] });
    if (name === "salvage_repair_source_evidence") return response({ parts: [], limitations: [] },
      { output: [{ type: "web_search_call", action: { type: "search", sources: [{ url: "https://public.example.com/parts" }] } }] });
    return response({ issues: [], summary: "No unsupported prices supplied." });
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe("Salvage execution and recovery", () => {
  it("verifies model access before work and caches only successful retrievals", async () => {
    mocks.retrieve.mockRejectedValueOnce({ status: 401 });
    const execution = new SalvageResearchExecution(newSalvageResearchCheckpoint("hash"), vi.fn());
    await expect(execution.json("stage", request)).rejects.toThrow(SalvageModelAccessError);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(execution.checkpoint.calls).toHaveLength(0);
    await ensureSalvageModelAccess("gpt-6.1-terra");
    await ensureSalvageModelAccess("gpt-6.1-terra");
    expect(mocks.retrieve).toHaveBeenCalledTimes(2);
  });
  it("uses Terra for both Salvage analysis and search and refuses unsupported overrides", () => {
    vi.stubEnv("OPENAI_PRIMARY_MODEL", "gpt-5.6-terra");
    expect(salvageModel()).toBe("gpt-6.1-terra");
    expect(salvageModel(true)).toBe("gpt-6.1-terra");
    vi.stubEnv("OPENAI_SALVAGE_MODEL", "gpt-6-astra");
    expect(() => salvageModel()).toThrow(SalvageModelAccessError);
    vi.stubEnv("OPENAI_SALVAGE_SEARCH_MODEL", "unknown-unsupported");
    expect(() => salvageModel(true)).toThrow(SalvageModelAccessError);
  });
  it("accepts a dated Terra snapshot but refuses a different variant in the access check", async () => {
    mocks.retrieve.mockResolvedValueOnce({ id: "gpt-6.1-terra-healthcare" }).mockResolvedValueOnce({ id: "gpt-6.1-terra-2026-12-01" });
    await expect(ensureSalvageModelAccess(salvageModel())).rejects.toThrow(SalvageModelAccessError);
    await expect(ensureSalvageModelAccess(salvageModel())).resolves.toBeUndefined();
  });
  it("retains search evidence and execution state", async () => {
    mocks.create.mockResolvedValue(response({ ok: true }, { output: [
      { type: "web_search_call", action: { type: "search", sources: [{ url: "https://example.com/listing" }] } },
      { type: "web_search_call", action: { type: "open_page", url: "https://example.com/listing" } },
    ] }));
    const checkpoint = newSalvageResearchCheckpoint("hash");
    const result = await new SalvageResearchExecution(checkpoint, vi.fn()).json("search", request, { search: true });
    expect(result).toEqual({ data: { ok: true }, consultedUrls: ["https://example.com/listing"], searchPerformed: true });
    expect(Object.keys(checkpoint.calls[0]!).sort()).toEqual(["consultedUrls", "id", "result", "searchPerformed", "stage", "status"]);
    expect(Object.keys(checkpoint).sort()).toEqual(["calls", "deadlineAt", "inputHash", "photoBatchSize", "runId", "schemaVersion", "stages", "startedAt", "warnings"]);
  });
  it("does not infer a search from an unknown action", async () => {
    mocks.create.mockResolvedValue(response({ ok: true }, { output: [{ type: "web_search_call", action: { type: "future_action" } }] }));
    expect((await new SalvageResearchExecution(newSalvageResearchCheckpoint("hash"), vi.fn()).json("search", request)).searchPerformed).toBe(false);
  });
  it("persists intent before dispatch and reuses completed output without another call", async () => {
    const checkpoint = newSalvageResearchCheckpoint("hash");
    const save = vi.fn(async (saved) => { if (saved.calls[0]?.status === "reserved") expect(mocks.create).not.toHaveBeenCalled(); });
    await new SalvageResearchExecution(checkpoint, save).json("stage", request);
    expect(save.mock.calls[0]![0].calls[0].status).toBe("reserved");
    await new SalvageResearchExecution(structuredClone(checkpoint), vi.fn()).json("stage", request);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create.mock.calls[0]![1]).toMatchObject({ maxRetries: 0 });
    expect(mocks.create.mock.calls[0]![0]).toMatchObject({ model: "gpt-6.1-terra", store: false });
  });
  it("does not dispatch if intent persistence fails", async () => {
    const execution = new SalvageResearchExecution(newSalvageResearchCheckpoint("hash"), async () => { throw new Error("Lease lost"); });
    await expect(execution.json("stage", request)).rejects.toThrow("Lease lost");
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it("stops after an ambiguous response, including on worker restart", async () => {
    const checkpoint = newSalvageResearchCheckpoint("hash");
    mocks.create.mockRejectedValue(new Error("Network timeout"));
    await expect(new SalvageResearchExecution(checkpoint, vi.fn()).json("stage", request)).rejects.toThrow("outcome is uncertain");
    expect(checkpoint.calls[0]!.status).toBe("uncertain");
    await expect(new SalvageResearchExecution(checkpoint, vi.fn()).json("another", request)).rejects.toThrow("uncertain outcome");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 404])("surfaces model rejection %s without fallback", async (status) => {
    const checkpoint = newSalvageResearchCheckpoint("hash");
    mocks.create.mockRejectedValue({ status });
    await expect(new SalvageResearchExecution(checkpoint, vi.fn()).json("stage", request)).rejects.toThrow(SalvageModelAccessError);
    expect(checkpoint.calls[0]!.status).toBe("rejected");
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("does not replay malformed output but accepts a valid response without replaying the failed one", async () => {
    const checkpoint = newSalvageResearchCheckpoint("hash");
    mocks.create.mockResolvedValue(response({}, { output_text: "invalid" }));
    const execution = new SalvageResearchExecution(checkpoint, vi.fn());
    await expect(execution.json("bad", request)).rejects.toThrow("invalid");
    await expect(execution.json("bad", request)).rejects.toThrow("will not be requested again");
    expect(mocks.create).toHaveBeenCalledTimes(1);
    mocks.create.mockResolvedValue(response({ ok: true }));
    expect((await execution.json("valid", request)).data).toEqual({ ok: true });
  });
  it("bounds deadline, calls, text and image batch size before dispatch", async () => {
    const checkpoint = newSalvageResearchCheckpoint("hash");
    const execution = new SalvageResearchExecution(checkpoint, vi.fn());
    checkpoint.deadlineAt = new Date(0).toISOString();
    await expect(execution.json("stage", request)).rejects.toThrow("deadline");
    checkpoint.deadlineAt = new Date(Date.now() + 60_000).toISOString();
    await expect(execution.json("large", { ...request, input: "x".repeat(180_001) })).rejects.toThrow("request size");
    await expect(execution.json("photos", request, { imageCount: 11 })).rejects.toThrow("bounded image count");
    checkpoint.calls = Array.from({ length: 14 }, (_, i) => ({ id: String(i), stage: String(i), status: "rejected" }));
    await expect(execution.json("next", request)).rejects.toThrow("call limit");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});

describe("Enterprise Salvage orchestration", () => {
  it("extracts vehicle/engine/workbook values from all photos, leaves unreadable values unknown and retains corrections on research", async () => {
    const defaultCreate = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name !== "salvage_photo_observations") return defaultCreate(params);
      const ids = params.input[0].content.filter((part: any) => part.type === "input_text" && /^photo-/.test(part.text)).map((part: any) => part.text);
      return response({ photos: ids.map((photoId: string) => ({ photoId, observations: [], uncertainties: [], facts: photoId === "photo-011" ? [
        { field: "engineDisplacement", value: "6.7 L", evidence: "Engine label: 6.7 L" },
        { field: "engineMake", value: "Cummins", evidence: "Engine plate: Cummins" },
        { field: "vin", value: null, evidence: "VIN label unreadable" },
        { field: "spec:Wheelbase", value: "145 in", evidence: "Body label wheelbase: 145 in" },
      ] : photoId === "photo-001" ? [
        { field: "category", value: "Cars", evidence: "Four-door passenger car body visible." },
        { field: "make", value: "Ford", evidence: "Ford badge" },
        { field: "model", value: "Focus", evidence: "Focus badge" },
        { field: "year", value: "2020", evidence: "Probably a 2020 model" },
      ] : [] })), repairSuggestions: [] });
    });
    const imageUrls = Array.from({ length: 11 }, (_, i) => `fixture-${i}`);
    const first: any = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { province: "AB", market: "Calgary" } }, imageUrls, onCheckpoint: vi.fn() });
    const fields = first.assessment.vehicleDetails.fields;
    expect(fields.find((f: any) => f.key === "vin")).toMatchObject({ value: null, status: "unknown" });
    expect(fields.find((f: any) => f.key === "year")).toMatchObject({ value: null, status: "unknown" });
    expect(fields.find((f: any) => f.key === "engineDisplacement")).toMatchObject({ value: "6.7 L", status: "observed", evidence: [expect.objectContaining({ photoId: "photo-011", accepted: true })] });
    expect(fields.find((f: any) => f.key === "spec:Wheelbase")).toMatchObject({ value: "145 in", status: "observed" });
    expect(first.assessment_inputs).toMatchObject({ make: "Ford", model: "Focus", year: null, vin: null });
    expect(first.imageUrls).toEqual(imageUrls);
    const researchInput = mocks.create.mock.calls.find(([p]) => p.text.format.name === "salvage_research_plan")?.[0].input;
    expect(JSON.parse(researchInput).subject.vehicleSpecifications).toMatchObject({ engineMake: "Cummins", engineDisplacement: "6.7 L" });
    expect(JSON.parse(researchInput).subject.vehicleSpecifications).not.toHaveProperty("vin");
    const second: any = await runEnterpriseSalvageAssessment({ snapshot: { ...first,
      assessment_inputs: { ...first.assessment_inputs, vehicleOverrides: { model: "Appraiser correction", engineDisplacement: null } } }, imageUrls, onCheckpoint: vi.fn() });
    expect(second.assessment_inputs.model).toBe("Appraiser correction");
    expect(second.assessment.vehicleDetails.fields.find((f: any) => f.key === "engineDisplacement")).toMatchObject({ value: null, status: "manual" });
    expect(second.assessment.vehicleDetails.fields.find((f: any) => f.key === "make").status).toBe("observed");
    expect(second.assessment.vehicleDetails.fields.find((f: any) => f.key === "model").evidence).toEqual(fields.find((f: any) => f.key === "model").evidence);
    expect(mocks.create.mock.calls.find(([p]) => p.text.format.name === "salvage_photo_observations")?.[0].input[0].content[0].text).toContain("Never infer year, engine");
  });
  it.each([0, 1, 30, 31, 49, 50, 51, 99, 100, 101, 200])("retains %i original photos and analyzes batches of at most 100", async (count) => {
    const urls = Array.from({ length: count }, (_, i) => `https://assetinsight.pro/salvage/photo-${i}.jpg`);
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: urls, onCheckpoint: vi.fn() });
    expect(result.imageUrls).toEqual(urls);
    const assessment = result.assessment as any;
    expect(assessment.schemaVersion).toBe(2); expect(assessment.photoFindings).toHaveLength(count);
    expect(assessment.photoFindings.map((item: any) => item.photoId)).toEqual(urls.map((_, i) => `photo-${String(i + 1).padStart(3, "0")}`));
    expect(mocks.prepare.mock.calls).toHaveLength(Math.ceil(count / 100));
    expect(mocks.prepare.mock.calls.every(([photos]) => photos.length <= 100)).toBe(true);
    expect(mocks.prepare.mock.calls.flatMap(([photos]) => photos)).toEqual(urls);
    expect(assessment.research.analyzedPhotos).toBe(count);
  });
  it("rejects 501 without uploading or calling AI", async () => {
    await expect(runEnterpriseSalvageAssessment({ snapshot: {}, imageUrls: Array(501).fill("unused"), onCheckpoint: vi.fn() })).rejects.toThrow("500");
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.prepare).not.toHaveBeenCalled();
  });
  it("returns saved completed results without provider calls or changing manual identity", async () => {
    let checkpoint: any;
    const options = { snapshot: { assessment_inputs: subject, item_model: "Appraiser model" }, imageUrls: [], onCheckpoint: async (value: any) => { checkpoint = value; } };
    const result = await runEnterpriseSalvageAssessment(options);
    const callCount = mocks.create.mock.calls.length;
    expect(await runEnterpriseSalvageAssessment({ ...options, checkpoint })).toEqual(result);
    expect(mocks.create.mock.calls.length).toBe(callCount); expect(result.item_model).toBe("Equinox");
  });
  it("keeps every photo with explicit not-analyzed flags after a deadline stop", async () => {
    vi.spyOn(SalvageResearchExecution.prototype, "assertRemaining").mockImplementation(() => { throw new SalvageResearchLimitError("The research deadline was reached."); });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: ["a", "b"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    expect(assessment.research.status).toBe("partial");
    expect(assessment.photoFindings.map((photo: any) => photo.status)).toEqual(["not_analyzed", "not_analyzed"]);
    expect(result.imageUrls).toEqual(["a", "b"]); expect(mocks.create).not.toHaveBeenCalled();
  });
  it("never sends private metadata or VIN into web searches", async () => {
    await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...subject, vin: "2CNALDEC1B6123456" },
      appraiser_email: "private@example.com", client_address: "123 Secret Road", claim_number: "SECRET-CLAIM" }, imageUrls: [], onCheckpoint: vi.fn() });
    const searches = mocks.create.mock.calls.filter(([params]) => params.tools?.length);
    // Two market searches, each widened once because the fixture finds no
    // usable listing (owner 2026-12-19), plus the estimate of the figures still blank (2026-12-12).
    expect(searches.map(([params]) => params.text.format.name)).toEqual(["salvage_market_candidates", "salvage_market_candidates", "salvage_market_candidates", "salvage_market_candidates", "salvage_software_estimates"]);
    const payload = JSON.stringify(searches);
    for (const privateValue of ["private@example.com", "123 Secret Road", "SECRET-CLAIM", "2CNALDEC1B6123456"]) expect(payload).not.toContain(privateValue);
    const markets = searches.filter(([params]) => params.text.format.name === "salvage_market_candidates");
    expect(markets.every(([params]) => params.max_tool_calls === 4 && params.text.format.strict && params.tool_choice === "required")).toBe(true);
    expect(markets.map(([params]) => JSON.parse(params.input).task.includes("search wider"))).toEqual([false, true, false, true]);
    expect(searches[4]![0]).toMatchObject({ max_tool_calls: 3, tool_choice: "auto", text: { format: { strict: true } } });
    expect(payload).toContain("Verify identity");
    // Only the public VIN decoder receives the VIN.
    expect(mocks.vin).toHaveBeenCalledWith("2CNALDEC1B6123456", expect.any(Number));
  });
  it("drafts photo-linked repair lines as software estimates and keeps verified parts prices", async () => {
    const original = mocks.create.getMockImplementation()!;
    const url = "https://parts.example.com/equinox-bumper";
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name === "salvage_photo_observations") return response({ photos: [{ photoId: "photo-001", caption: "Broken front bumper", observations: ["Front bumper is broken."], facts: [], uncertainties: [] }],
        repairSuggestions: [{ description: "Replace front bumper", photoIds: ["photo-001"], needsPart: true, quantity: 1, labourTask: "Remove and replace front bumper", labourHours: 2.24 },
          { description: "Realign hood", photoIds: ["photo-001"], needsPart: false, quantity: null, labourTask: "", labourHours: 1 },
          { description: "Replace front bumper", photoIds: ["photo-001"], needsPart: true, quantity: 3, labourTask: "", labourHours: 9 }] });
      if (params.text.format.name === "salvage_repair_source_evidence") return response({ parts: [{ description: "Replace front bumper", url, title: "Front bumper",
        unitPrice: 120, currency: "CAD", priceQuote: "CAD 120", compatibilityQuote: "2011 Chevrolet Equinox" }], limitations: [] },
      { output: [{ type: "web_search_call", action: { type: "search", sources: [{ url }] } }] });
      return original(params);
    });
    mocks.fetch.mockImplementation(async (target: string) => {
      if (target !== url) throw new Error("Unavailable fixture");
      return { url, text: "Front bumper for 2011 Chevrolet Equinox. Price CAD 120", accessedAt: "2026-09-08", contentHash: "fixture" };
    });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: ["fixture-photo"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    // One part line (the hood needs no part, the duplicate bumper is dropped); quantity and hours are estimates.
    expect(assessment.inputs.repairItems).toHaveLength(1);
    expect(assessment.inputs.repairItems[0]).toMatchObject({ description: "Replace front bumper", quantity: 1, unitPrice: 120, estimate: "software",
      appraiserReason: "Software estimate from photo 1; check before relying on it." });
    expect(assessment.inputs.labourItems.map((line: any) => [line.description, line.hours, line.rate, line.estimate]))
      .toEqual([["Remove and replace front bumper", 2.2, null, "software"], ["Realign hood", 1, null, "software"]]);
    expect(assessment.references.some((ref: any) => ref.kind === "photo" && ref.photoIds.includes("photo-001"))).toBe(true);
    expect(assessment.repairs.parts[0]).toMatchObject({ total: 120, estimate: "software" });
    // No labour rate was entered, so labour uses the software's standard CAD 150 an hour, marked as an estimate.
    expect(assessment.repairs.labour.map((line: any) => [line.rate, line.rateEstimated, line.total])).toEqual([[150, true, 330], [150, true, 150]]);
    expect(assessment.softwareEstimates.labourRate).toMatchObject({ amount: 150 });
    expect(result.software_drafts).toMatchObject({ photo_captions: ["Broken front bumper"], tax_rate: 13 });
    const repairRequest = mocks.create.mock.calls.find(([params]) => params.text.format.name === "salvage_repair_source_evidence")![0];
    expect(repairRequest.input).toContain("no Markdown, citation syntax, quotation wrappers");
  });
  // Owner 2026-12-23: two stolen units appraised from the insured's photos.
  it("researches only the pre-loss value of a stolen unit nobody inspected", async () => {
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => params.text.format.name === "salvage_photo_observations"
      ? response({ photos: [{ photoId: "photo-001", caption: "Left side", observations: ["Clean."], facts: [], uncertainties: [] }],
        repairSuggestions: [{ description: "Replace front bumper", photoIds: ["photo-001"], needsPart: true, quantity: 1, labourTask: "Replace bumper", labourHours: 2 }] })
      : original(params));
    const run = async (status: string) => {
      mocks.create.mockClear();
      const result = await runEnterpriseSalvageAssessment({ snapshot: { ...(status ? { inspection_status: status } : {}), assessment_inputs: subject }, imageUrls: ["fixture-photo"], onCheckpoint: vi.fn() });
      const calls = mocks.create.mock.calls.map(([params]) => ({ name: params.text.format.name as string, text: JSON.stringify(params.input) }));
      return { assessment: result.assessment as any, calls, searches: calls.filter((call) => call.name === "salvage_market_candidates") };
    };
    const inspected = await run(""), stolen = await run("not_inspected_stolen");
    const baskets = (searches: { text: string }[]) => new Set(searches.flatMap((call) => call.text.match(/pre_loss|as_is/g) || []));
    expect(baskets(inspected.searches)).toContain("as_is");
    expect(stolen.searches.length).toBeGreaterThan(0);
    expect(stolen.searches.length).toBeLessThan(inspected.searches.length);
    expect(stolen.assessment.inputs).toMatchObject({ inspectionStatus: "not_inspected_stolen", repairItems: [], labourItems: [] });
    expect(stolen.assessment.valuations.asIs.amount).toBeNull();
    expect(stolen.calls.find((call) => call.name === "salvage_photo_observations")!.text).toContain("nobody has inspected it");
    // Without the choice, nothing a report sends or saves mentions it.
    expect(JSON.stringify(inspected.calls)).not.toMatch(/stolen/i);
    expect(inspected.assessment.inputs).not.toHaveProperty("inspectionStatus");
  });
  it("isolates unverified model search claims from report limitations and verified references", async () => {
    const original = mocks.create.getMockImplementation()!;
    const claim = "Copart vehicle 555 sold for CAD 4500. ([Copart](https://example.com/555?utm_source=x)) [1]";
    const unsafe = "Inspect [private](http://127.0.0.1/internal) and <script>alert(1)</script> [blocked](javascript:alert(1))";
    mocks.create.mockImplementation(async (params: any) => {
      const value = await original(params);
      if (params.text.format.name === "salvage_research_plan") return response({ summary: "AI proposed plan", missingFacts: [], priorities: [], limitations: ["Planner supplied an unverified claim"] });
      if (params.text.format.name === "salvage_market_candidates") return { ...value, output_text: JSON.stringify({ candidates: [], expansionReasons: [unsafe], limitations: [claim] }) };
      if (params.text.format.name === "salvage_quality_review") return response({ summary: "AI review summary", issues: [{ message: "Reviewer unsupported external claim", candidateIds: ["invented"], photoIds: [] }] });
      return value;
    });
    let checkpoint: any;
    const options = { snapshot: { assessment_inputs: subject }, imageUrls: [], onCheckpoint: async (saved: any) => { checkpoint = saved; } };
    const result = await runEnterpriseSalvageAssessment(options);
    const assessment = result.assessment as any;
    expect(result.analysis_warning).not.toContain("Copart");
    expect(result.analysis_warning).not.toContain("Planner supplied");
    expect(result.analysis_warning).not.toContain("Reviewer unsupported");
    expect(result.analysis_warning).toContain("no comparable candidates eligible");
    expect(result.analysis_warning).toContain("Quality review raised 1 unverified concern");
    expect(result.analysis_warning).not.toMatch(/\bAI\b|OpenAI|GPT-/);
    expect(assessment.references).toEqual([]);
    expect(assessment.research.preLossSearch.verification).toBe("unverified_provider_narrative");
    expect(assessment.research.preLossSearch.limitations[0]).toEqual({ text: "Copart vehicle 555 sold for CAD 4500. (Copart)", urls: ["https://example.com/555"] });
    expect(assessment.research.preLossSearch.expansionReasons[0].urls).toEqual([]);
    expect(JSON.stringify(assessment.research.preLossSearch)).not.toMatch(/127\.0\.0\.1|javascript:|<script>|\[1\]/);
    expect(assessment.research.qualityReview.issues[0]).toMatchObject({ text: "Reviewer unsupported external claim", candidateIds: [] });
    // Replay a pre-fix checkpoint: old promoted prose is removed without new calls.
    const callCount = mocks.create.mock.calls.length;
    delete checkpoint.result;
    checkpoint.warnings.push(claim, "Planner supplied an unverified claim", "Reviewer unsupported external claim");
    const replayed = await runEnterpriseSalvageAssessment({ ...options, checkpoint });
    expect(mocks.create.mock.calls).toHaveLength(callCount);
    expect(replayed.analysis_warning).not.toMatch(/Copart|Planner supplied|Reviewer unsupported/);
  });
  it("keeps repair search narrative unverified when no structured price was admitted", async () => {
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => params.text.format.name === "salvage_repair_source_evidence"
      ? response({ parts: [], limitations: ["A dealer allegedly sells an engine for CAD 9000"] }, { output: [{ type: "web_search_call", action: { type: "search", sources: [{ url: "https://example.com/parts" }] } }] })
      : original(params));
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...subject, repairItems: [{ description: "Engine", quantity: null, unitPrice: null }] } }, imageUrls: [], onCheckpoint: vi.fn() });
    expect(result.analysis_warning).not.toContain("dealer allegedly");
    expect((result.assessment as any).research.repairSearch).toMatchObject({ verification: "unverified_provider_narrative", limitations: [{ text: "A dealer allegedly sells an engine for CAD 9000" }] });
    expect((result.assessment as any).repairs.total).toBeNull();
  });
  it("identifies batch range and total without treating other batches as missing photos", async () => {
    await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: Array.from({ length: 101 }, (_, index) => `fixture-${index}`), onCheckpoint: vi.fn() });
    const photos = mocks.create.mock.calls.filter(([params]) => params.text.format.name === "salvage_photo_observations");
    expect(photos[0][0].input[0].content[0].text).toContain("photos 1–100 of 101 total");
    expect(photos[1][0].input[0].content[0].text).toContain("photos 101–101 of 101 total");
    expect(photos[0][0].input[0].content[0].text).toContain("must not be described as missing");
    mocks.create.mock.calls.filter(([params]) => params.text.format.name === "salvage_market_candidates")
      .forEach(([params]) => expect(params.input).toContain("no Markdown, citation syntax, quotation wrappers"));
  });
  it("does not admit provincial navigation text and repairs an old navigation-only checkpoint on replay", async () => {
    const url = "https://www.ontario.ca/page/mandatory-vehicle-branding-program";
    const policy = "Vehicles branded salvage cannot be registered for road use until they are rebuilt and pass the required structural inspection.";
    mocks.fetch.mockResolvedValue({ url, text: "Home Menu Salvage Contact Login Print Accessibility", accessedAt: "2026-09-08" });
    let checkpoint: any;
    const options = { snapshot: { assessment_inputs: subject }, imageUrls: [], onCheckpoint: async (saved: any) => { checkpoint = saved; } };
    const result = await runEnterpriseSalvageAssessment(options);
    expect((result.assessment as any).research.provincialGuidance).toBeNull();
    expect((result.assessment as any).references).toEqual([]);
    const callCount = mocks.create.mock.calls.length;
    delete checkpoint.result;
    checkpoint.stages.provinceReference = { id: "ref-province-on", excerpt: "Home Menu Salvage Contact Login Print Accessibility", url };
    mocks.fetch.mockResolvedValue({ url, text: policy, accessedAt: "2026-09-08" });
    const replayed = await runEnterpriseSalvageAssessment({ ...options, checkpoint });
    expect(mocks.create.mock.calls).toHaveLength(callCount);
    expect((replayed.assessment as any).references[0]).toMatchObject({ id: "ref-province-on", excerpt: policy });
  });
  it("protects known legacy human identity when new form inputs contain unknown placeholders", async () => {
    const result = await runEnterpriseSalvageAssessment({ snapshot: { year: "2011", make: "Chevrolet", item_model: "Equinox",
      assessment_inputs: { year: null, make: null, model: null, province: "ON", market: "Ottawa" } }, imageUrls: [], onCheckpoint: vi.fn() });
    expect(result).toMatchObject({ year: "2011", make: "Chevrolet", item_model: "Equinox" });
  });
  it.each(["no_action", "no_sources"])("marks missing required public search evidence (%s) partial without inventing candidates", async (missing) => {
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      const value = await original(params);
      if (params.text.format.name !== "salvage_market_candidates") return value;
      return { ...value, output: missing === "no_action" ? [] : [{ type: "web_search_call", action: { type: "search", sources: [] } }] };
    });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: [], onCheckpoint: vi.fn() });
    expect((result.assessment as any).research.status).toBe("partial");
    expect((result.assessment as any).candidates).toEqual([]);
    expect(result.analysis_warning).toContain(missing === "no_action" ? "confirmed web-search action" : "consulted public source URLs");
  });
  it("builds nested strict schemas with every property required and no additional properties", async () => {
    await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: ["fixture-photo"], onCheckpoint: vi.fn() });
    const check = (schema: any) => {
      if (schema.type === "object") {
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(Object.keys(schema.properties));
        Object.values(schema.properties).forEach(check);
      }
      if (schema.type === "array") { expect(schema.maxItems).toBeGreaterThan(0); check(schema.items); }
    };
    mocks.create.mock.calls.forEach(([params]) => check(params.text.format.schema));
  });
  it("marks research partial when the final quality step reaches an execution limit", async () => {
    const original = SalvageResearchExecution.prototype.json;
    vi.spyOn(SalvageResearchExecution.prototype, "json").mockImplementation(function (this: SalvageResearchExecution, stage, ...args) {
      if (stage === "quality-review") throw new SalvageResearchLimitError("The research deadline was reached.");
      return original.call(this, stage, ...args);
    });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: [], onCheckpoint: vi.fn() });
    expect((result.assessment as any).research.status).toBe("partial");
    expect(mocks.create.mock.calls.some(([params]) => params.text.format.name === "salvage_quality_review")).toBe(false);
  });
  it.each([0, 1, 2, 10, 11, 30, 31, 49, 50, 51, 499, 500])("photo batching preserves all indexes at count %i", (count) => {
    const urls = Array.from({ length: count }, (_, i) => String(i));
    const batches = salvagePhotoBatches(urls);
    expect(batches.flatMap((batch) => batch.urls)).toEqual(urls);
    expect(batches.every((batch) => batch.urls.length <= 100)).toBe(true);
  });
});

describe("Retrieved comparable evidence", () => {
  const url = "https://auction.example.com/lot/123";
  const candidate = { title: "2011 Chevrolet Equinox", url, price: 4500, currency: "CAD", priceBasis: "sold", year: 2011, make: "Chevrolet", model: "Equinox",
    fieldEvidence: [{ field: "price", quote: "Sold CAD 4,500" }, { field: "currency", quote: "Sold CAD 4,500" }, { field: "priceBasis", quote: "Sold CAD 4,500" },
      { field: "year", quote: "2011 Chevrolet Equinox" }, { field: "make", quote: "2011 Chevrolet Equinox" }, { field: "model", quote: "2011 Chevrolet Equinox" }] };
  it("requires actual source text, not only model-provided citation URLs", async () => {
    mocks.fetch.mockResolvedValue({ url, text: "2011 Chevrolet Equinox. Sold CAD 4,500.", accessedAt: "2026-09-08", contentHash: "fixturehash" });
    const good = await verifySalvageCandidate(candidate, "as_is", [url], Date.now() + 10000);
    expect(good.candidate).toMatchObject({ price: 4500, verification: "verified" });
    expect(good.reference?.excerpt).toContain("Sold CAD 4,500");
    mocks.fetch.mockResolvedValue({ url, text: "2011 Chevrolet Equinox. Price unavailable.", accessedAt: "2026-09-08" });
    const bad = await verifySalvageCandidate(candidate, "as_is", [url], Date.now() + 10000);
    expect(bad.candidate.price).toBeNull(); expect(bad.candidate.priceBasis).toBe("unknown");
    expect(bad.candidate.evidence.price).toBeUndefined();
  });
  it.each(["Winning bid CAD 4,500", "Not sold CAD 4,500", "Sold CAD 4,500 pending approval", "Current bid CAD 4,500"])('does not accept "%s" as completed sale', async (quote) => {
    mocks.fetch.mockResolvedValue({ url, text: `2011 Chevrolet Equinox. ${quote}`, accessedAt: "2026-09-08" });
    const value = { ...candidate, fieldEvidence: [{ field: "priceBasis", quote }] };
    expect((await verifySalvageCandidate(value, "as_is", [url], Date.now() + 10000)).candidate.priceBasis).toBe("unknown");
  });
  // Owner 2026-12-19: "do auto adjustment. Like AWD adjusted to FWD".
  it("carries the research's priced differences as software adjustments", async () => {
    mocks.fetch.mockResolvedValue({ url, text: "2011 Chevrolet Equinox. Sold CAD 4,500.", accessedAt: "2026-09-08", contentHash: "fixturehash" });
    const priced = { ...candidate, adjustments: [{ description: "Drive: AWD to FWD", amount: -1500.4, reason: "AWD adds about CA$1,500 on this model." },
      { description: "", amount: 300, reason: "No description" }, { description: "Same colour", amount: 0, reason: "No difference" }] };
    const { candidate: result } = await verifySalvageCandidate(priced, "as_is", [url], Date.now() + 10000);
    expect(result.adjustments).toEqual([{ description: "Drive: AWD to FWD", amount: -1500, referenceIds: [],
      appraiserReason: "Software adjustment: AWD adds about CA$1,500 on this model.", estimate: "software" }]);
  });
  it("keeps details the page does not quote, unverified, but never an unquoted price or date", async () => {
    mocks.fetch.mockResolvedValue({ url, text: "Chevrolet Equinox for sale.", accessedAt: "2026-09-08", contentHash: "fixturehash" });
    const { candidate: result } = await verifySalvageCandidate({ ...candidate, trim: "LT AWD", eventDate: "2026-09-01" }, "as_is", [url], Date.now() + 10000);
    expect(result).toMatchObject({ trim: "LT AWD", year: 2011, price: null, priceBasis: "unknown", eventDate: null });
    expect(result.evidence.trim).toBeUndefined();
  });
  it("does not fetch an unattributed or private URL", async () => {
    expect((await verifySalvageCandidate(candidate, "as_is", [], Date.now() + 10000)).candidate.verification).toBe("unverified");
    expect((await verifySalvageCandidate({ ...candidate, url: "http://127.0.0.1/" }, "as_is", ["http://127.0.0.1/"], Date.now() + 10000)).candidate.url).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});


describe("bounded marked-photo requests", () => {
  const urls = Array.from({ length: 10 }, (_, index) => `marked-photo-${index + 1}`);
  const marks = urls.map((_, photoIndex) => ({ photoIndex,
    loops: Array.from({ length: 4 }, () => ({ points: [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]] as [number, number][] })),
    regions: Array.from({ length: 4 }, () => ({ x: 0.1, y: 0.1, width: 0.1, height: 0.1 })),
  }));
  const photoRequests = () => mocks.create.mock.calls.map(([params]) => params as any)
    .filter((params) => params.text.format.name === "salvage_photo_observations");
  const prepare = () => mocks.prepare.mockImplementation(async (batch: string[], options: any) => batch.map((url, index) => ({
    buffer: Buffer.from(url), width: 1, height: 1,
    damageCrops: (options.damageMarks[index]?.regions || []).map((_: unknown, area: number) => Buffer.from(`${url}-crop-${area + 1}`)),
  })));

  it("combines ten marked originals and their forty close-ups into one inspection", async () => {
    expect(salvagePhotoBatches([...urls, "last-photo"]).map((batch) => [batch.startIndex, batch.urls.length])).toEqual([[0, 11]]);
    expect(salvagePhotoBatches([...urls, "last-photo"], marks).map((batch) => [batch.startIndex, batch.urls.length]))
      .toEqual([[0, 11]]);
    prepare();
    let checkpoint: any;
    const result: any = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls: urls, damageMarks: marks,
      onCheckpoint: async (saved) => { checkpoint = saved; } });
    const calls = photoRequests();
    expect(calls).toHaveLength(1);
    expect(calls.map((params) => params.input[0].content.filter((part: any) => part.type === "input_image").length)).toEqual([50]);
    const contents = calls.flatMap((params) => params.input[0].content);
    expect(contents.filter((part: any) => part.type === "input_text" && /marked damage area/.test(part.text))).toHaveLength(40);
    expect(contents.filter((part: any) => part.type === "input_text" && /^photo-\d{3}$/.test(part.text)).map((part: any) => part.text))
      .toEqual(urls.map((_, index) => `photo-${String(index + 1).padStart(3, "0")}`));
    expect(mocks.prepare.mock.calls.flatMap(([batch]) => batch)).toEqual(urls);
    expect(result.assessment.photoFindings).toHaveLength(10);
    expect(result.aiExtractedDetails.photoFindings).toHaveLength(10);
    expect(result.assessment.photoFindings.every((photo: any) => photo.status === "analyzed")).toBe(true);
    expect(checkpoint.result).toBeDefined();
    expect(result.analysis_warning).not.toMatch(/call limit|bounded request/i);
  });

  it("fits 500 originals with 2,000 damage crops into separate bounded calls", async () => {
    const imageUrls = Array.from({ length: 500 }, (_, i) => "marked-" + i);
    const damageMarks = imageUrls.map((_, photoIndex) => ({ ...marks[0], photoIndex }));
    prepare();
    let checkpoint: any;
    const result: any = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: subject }, imageUrls, damageMarks,
      onCheckpoint: async (saved) => { checkpoint = saved; } });
    const photos = photoRequests();
    expect(photos).toHaveLength(25);
    expect(photos.every(p => p.input[0].content.filter((part: any) => part.type === "input_image").length === 100)).toBe(true);
    expect(mocks.prepare.mock.calls.flatMap(([batch]) => batch)).toEqual(imageUrls);
    expect(result.assessment.research).toMatchObject({ status: "complete", analyzedPhotos: 500 });
    expect(checkpoint.photoBatchSize).toBe(100);
  }, 30_000);

  it("resumes a legacy ten-input checkpoint without skipping photos or repeating marked stages", async () => {
    prepare();
    let checkpoint: any, interrupted = false;
    const options = { snapshot: { assessment_inputs: subject }, imageUrls: urls, damageMarks: marks,
      onCheckpoint: async (saved: any) => {
        checkpoint = structuredClone(saved);
        if (!interrupted && saved.calls.some((call: any) => call.stage === "photos-2" && call.status === "complete")) {
          interrupted = true; throw new Error("Synthetic interruption after checkpoint persistence");
        }
      } };
    // Capture the initial validated hash, then simulate a run saved by the ten-input planner.
    let legacy: any;
    await expect(runEnterpriseSalvageAssessment({ ...options, onCheckpoint: async saved => {
      legacy = saved;
      delete legacy.photoBatchSize;
      throw new Error("legacy start");
    } })).rejects.toThrow("legacy start");
    await expect(runEnterpriseSalvageAssessment({ ...options, checkpoint: legacy })).rejects.toThrow("Synthetic interruption");
    const completed = structuredClone(checkpoint);
    const result: any = await runEnterpriseSalvageAssessment({ ...options, checkpoint: completed });
    expect(photoRequests()).toHaveLength(5);
    expect(result.assessment.photoFindings.map((photo: any) => photo.photoId)).toEqual(urls.map((_, index) => `photo-${String(index + 1).padStart(3, "0")}`));
    expect(checkpoint.calls.filter((call: any) => /^photos-/.test(call.stage)).map((call: any) => call.stage)).toEqual(["photos-0", "photos-2", "photos-4", "photos-6", "photos-8"]);
  });
});

describe("Full report when details are missing (owner, 2026-12-12)", () => {
  const VIN = "1B3LC56B49N537773";
  const decoded = { vin: VIN, source: "NHTSA vPIC", decodedAt: "2026-12-12T15:22:00.000Z", url: `https://vpic.nhtsa.dot.gov/decoder/Decoder?VIN=${VIN}`,
    values: { year: "2009", make: "Dodge", model: "Avenger", trim: "SXT" } };
  const estimates = { preLoss: { amount: 4200, low: 3500, high: 5000, rationale: "Typical Saskatchewan asking prices." },
    asIs: { amount: 900, low: 600, high: 1200, rationale: "Similar damaged sedans at salvage auctions." },
    labourRate: { amount: 125, rationale: "Typical Saskatchewan collision shop rate." },
    parts: [{ description: "Replace the buckled hood.", unitPrice: 450, rationale: "Aftermarket hood price." }],
    sellerCosts: { fees: { amount: 150, rationale: "Seller fee." }, transport: { amount: 200, rationale: "Tow." }, storage: { amount: 60, rationale: "Storage." }, disposal: { amount: 0, rationale: "None." } } };
  const withEstimates = (data: unknown = estimates) => {
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name === "salvage_photo_observations") return response({ photos: [{ photoId: "photo-001", caption: "Front damage", observations: ["Hood is buckled."], facts: [], uncertainties: [] }],
        repairSuggestions: [{ description: "Replace the buckled hood.", photoIds: ["photo-001"], needsPart: true, quantity: 1, labourTask: "Fit and align the hood.", labourHours: 4 }] });
      if (params.text.format.name === "salvage_software_estimates") return response(data, { output: [{ type: "web_search_call", action: { type: "search", sources: [{ url: "https://public.example.com/prices" }] } }] });
      return original(params);
    });
  };
  const snapshot = { assessment_inputs: { vin: VIN, make: "Dodge", province: "SK", market: "Prince Albert", effectiveDate: "2026-12-12", lossType: "Collision" } };

  it("fills year, model and trim from the VIN and searches comparables with them", async () => {
    mocks.vin.mockResolvedValue(decoded);
    withEstimates();
    const result = await runEnterpriseSalvageAssessment({ snapshot, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    expect(assessment.inputs).toMatchObject({ year: 2009, make: "Dodge", model: "Avenger", trim: "SXT" });
    expect(assessment.vinDecode).toMatchObject({ vin: VIN, source: "NHTSA vPIC" });
    expect(assessment.vehicleDetails.fields.find((field: any) => field.key === "model")).toMatchObject({ value: "Avenger", status: "decoded" });
    expect(assessment.references.find((reference: any) => reference.id === "ref-vin-decode")).toMatchObject({ url: decoded.url, excerpt: expect.stringContaining("Model: Avenger") });
    const markets = mocks.create.mock.calls.filter(([params]) => params.text.format.name === "salvage_market_candidates");
    // Each basket is searched, then widened once: the fixture finds no listing (owner 2026-12-19).
    expect(markets).toHaveLength(4);
    expect(JSON.parse(markets[0]![0].input).subject).toMatchObject({ year: 2009, model: "Avenger" });
    expect(assessment.limitations.map((item: any) => item.code)).not.toContain("SUBJECT_IDENTITY_INCOMPLETE");
  });

  it("decodes a VIN read beside its label when the note does not repeat it, so comparables are searched (report 11111, 2026-12-20)", async () => {
    mocks.vin.mockResolvedValue(decoded);
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name === "salvage_photo_observations") return response({ photos: [{ photoId: "photo-001", caption: "Door label", observations: ["Door jamb label."],
        facts: [{ field: "vin", value: VIN, evidence: "The number is printed beside 'VIN' and below the barcode." }], uncertainties: [] }], repairSuggestions: [] });
      return original(params);
    });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...snapshot.assessment_inputs, vin: null } }, imageUrls: ["a"], onCheckpoint: vi.fn() });
    expect(mocks.vin).toHaveBeenCalledWith(VIN, expect.any(Number));
    const assessment = result.assessment as any;
    expect(assessment.inputs).toMatchObject({ vin: VIN, year: 2009, model: "Avenger" });
    expect(assessment.limitations.map((item: any) => item.message)).not.toContain("Make and model are needed for market matching; automated comparable searches were not run.");
    expect(mocks.create.mock.calls.some(([params]) => params.text.format.name === "salvage_market_candidates")).toBe(true);
  });

  it("comes out full at Low confidence when no comparable qualifies", async () => {
    withEstimates();
    const result = await runEnterpriseSalvageAssessment({ snapshot, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    expect(assessment.valuations.preLoss).toMatchObject({ amount: 4200, status: "software_estimate" });
    expect(assessment.valuations.asIs).toMatchObject({ amount: 900, status: "software_estimate" });
    expect(assessment.inputs.repairItems[0]).toMatchObject({ unitPrice: 450, estimate: "software", appraiserReason: expect.stringContaining("Unit price is a software estimate: Aftermarket hood price.") });
    // 4 h of labour at the standard CAD 150, not the CAD 125 the model returned.
    expect(assessment.repairs).toMatchObject({ labourTotal: 600, total: 1050, status: "complete" });
    expect(assessment.softwareEstimates.labourRate).toMatchObject({ amount: 150 });
    expect(assessment.netRecovery).toMatchObject({ total: 490, status: "complete" });
    expect(assessment.confidence.level).toBe("Low");
    expect((result.valuation as any).confidence_level).toBe("Low");
    // No model and no decode: no market search, so both values are estimates.
    expect(mocks.create.mock.calls.some(([params]) => params.text.format.name === "salvage_market_candidates")).toBe(false);
    expect(assessment.limitations.map((item: any) => item.message)).toContain("Make and model are needed for market matching; automated comparable searches were not run.");
    const request = JSON.parse(mocks.create.mock.calls.find(([params]) => params.text.format.name === "salvage_software_estimates")![0].input);
    // The model is no longer asked for a labour rate.
    expect(request.needed).toMatchObject({ preLoss: true, asIs: true, labourRate: false, parts: ["Replace the buckled hood."], sellerCosts: ["fees", "transport", "storage", "disposal"] });
    expect(request.task).not.toContain("labourRate");
  });

  it("searches on make and model when the year is unknown", async () => {
    withEstimates();
    await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...snapshot.assessment_inputs, model: "Avenger" } }, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const markets = mocks.create.mock.calls.filter(([params]) => params.text.format.name === "salvage_market_candidates");
    expect(markets).toHaveLength(4);
    expect(JSON.parse(markets[0]![0].input).task).toContain("The subject's model year is unknown");
  });

  it("asks only for what is blank and ignores anything else it returns", async () => {
    withEstimates();
    const documented = (amount: number) => ({ description: "Documented", amount, referenceIds: [], appraiserReason: "Auction house invoice, December 2026." });
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...snapshot.assessment_inputs, labourRate: 140,
      sellerCosts: { fees: documented(300), transport: documented(100), storage: documented(0), disposal: documented(0) } } }, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const request = JSON.parse(mocks.create.mock.calls.find(([params]) => params.text.format.name === "salvage_software_estimates")![0].input);
    expect(request.needed).toMatchObject({ labourRate: false, sellerCosts: [] });
    const assessment = result.assessment as any;
    expect(assessment.softwareEstimates.labourRate).toBeNull();
    expect(assessment.repairs.labour[0]).toMatchObject({ rate: 140, total: 560 });
    expect(assessment.netRecovery.deductions.fees).toMatchObject({ amount: 300 });
  });

  it("keeps the evidence of saved lines on Research again, so their totals stay (report 11111)", async () => {
    withEstimates();
    const savedRef = { id: "ref-photo-saved0000000001", kind: "photo", url: null, title: "Visible repair concern: Replace the buckled hood.", publisher: null,
      accessedAt: "2026-12-12T15:20:00.000Z", excerpt: "Hood is buckled.", photoIds: ["photo-001"] };
    const unused = { ...savedRef, id: "ref-photo-unused000000001", title: "Visible repair concern: something removed since." };
    const inputs = { ...snapshot.assessment_inputs, model: "Avenger", year: 2009, repairItems: [{ description: "Replace the buckled hood.", quantity: 1, unitPrice: null,
      referenceIds: [savedRef.id], appraiserReason: "Software estimate from photo 1; check before relying on it.", estimate: "software" }],
      labourItems: [], charges: [], sellerCosts: { fees: null, transport: null, storage: null, disposal: null }, overrides: { preLoss: null, asIs: null }, suppliedComparables: [], suppliedReferences: [] };
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: inputs, assessment: { schemaVersion: 2, references: [savedRef, unused] } }, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    expect(assessment.references.map((reference: any) => reference.id)).toContain(savedRef.id);
    expect(assessment.references.map((reference: any) => reference.id)).not.toContain(unused.id);
    expect(assessment.repairs.parts[0]).toMatchObject({ unitPrice: 450, total: 450 });
    expect(assessment.repairs.labour[0].referenceIds).toEqual([savedRef.id]);
    expect(assessment.references.filter((ref: any) => ref.kind === "photo")).toHaveLength(1);
    // Plus the labour line drafted from the photo in this run: 4 h at the standard CAD 150.
    expect(assessment.repairs).toMatchObject({ partsTotal: 450, labourTotal: 600, status: "complete", total: 1050 });
  });

  it("retains the original part evidence and links new labour to changed observations of the same photo", async () => {
    withEstimates();
    const options = { snapshot, imageUrls: ["a"], onCheckpoint: vi.fn() };
    const first = await runEnterpriseSalvageAssessment(options);
    const assessment = first.assessment as any;
    const originalId = assessment.repairs.parts[0].referenceIds[0];
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      const value = await original(params);
      if (params.text.format.name !== "salvage_photo_observations") return value;
      const observations = JSON.parse(value.output_text);
      observations.photos[0].observations = ["The front edge of the hood is buckled."];
      return response(observations);
    });
    const rerun = await runEnterpriseSalvageAssessment({ ...options, snapshot: {
      assessment, assessment_inputs: { ...assessment.inputs, labourItems: [] },
    } });
    const updated = rerun.assessment as any;
    const newId = updated.repairs.labour[0].referenceIds[0];
    expect(updated.repairs.parts[0].referenceIds).toEqual([originalId]);
    expect(newId).not.toEqual(originalId);
    expect(updated.references.find((ref: any) => ref.id === originalId).excerpt).toBe("Hood is buckled.");
    expect(updated.references.find((ref: any) => ref.id === newId).excerpt).toBe("The front edge of the hood is buckled.");
    expect(updated.repairs.total).toBe(1050);
  });

  it("drafts the report text when the quality check returns nothing usable", async () => {
    withEstimates();
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => params.text.format.name === "salvage_quality_review"
      ? response({}, { status: "incomplete", output_text: "{\"summ" }) : original(params));
    const result = await runEnterpriseSalvageAssessment({ snapshot: { assessment_inputs: { ...snapshot.assessment_inputs, model: "Avenger", year: 2009 } }, imageUrls: ["a"], onCheckpoint: vi.fn() });
    const assessment = result.assessment as any;
    expect(mocks.create.mock.calls.find(([params]) => params.text.format.name === "salvage_quality_review")![0].max_output_tokens).toBe(24_000);
    expect(mocks.create.mock.calls.some(([params]) => params.text.format.name === "salvage_report_drafts")).toBe(true);
    expect(assessment.limitations.map((item: any) => item.message)).toContain("The independent quality check did not return a usable answer; the appraiser should review the conclusions. No facts were invented.");
    expect(assessment.limitations.map((item: any) => item.message).join(" ")).not.toContain("quality-review response");
    expect(assessment.research.status).toBe("complete");
  });

  it("resumes after an incomplete quality check without repeating the check or losing the report drafts", async () => {
    withEstimates();
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name === "salvage_quality_review") return response({}, { status: "incomplete", output_text: "" });
      if (params.text.format.name === "salvage_report_drafts") return response({ comments: "Hood damage observed.", repairNotes: "Confirm fit." });
      return original(params);
    });
    let checkpoint: any;
    const options = { snapshot, imageUrls: ["a"], onCheckpoint: async (saved: any) => {
      if (!checkpoint && saved.calls.some((call: any) => call.stage === "quality-review" && call.failure === "invalid_structured_response")) {
        checkpoint = saved;
        throw new Error("Interrupted after saving the quality check");
      }
    } };
    await expect(runEnterpriseSalvageAssessment(options)).rejects.toThrow("Interrupted after saving");
    const result = await runEnterpriseSalvageAssessment({ ...options, checkpoint });
    const calls = mocks.create.mock.calls.map(([params]) => params.text.format.name);
    expect(calls.filter(name => name === "salvage_quality_review")).toHaveLength(1);
    expect(calls.filter(name => name === "salvage_report_drafts")).toHaveLength(1);
    expect(result.software_drafts).toMatchObject({ appraiser_comments: "Hood damage observed.", repair_notes: "Confirm fit." });
    expect(result.analysis_warning).toContain("The independent quality check did not return a usable answer");
  });

  it("finishes the report when the estimate answer is unusable", async () => {
    withEstimates({ nonsense: true });
    const result = await runEnterpriseSalvageAssessment({ snapshot, imageUrls: ["a"], onCheckpoint: vi.fn() });
    expect((result.assessment as any).valuations.asIs.status).toBe("insufficient_evidence");
    expect((result.assessment as any).research.status).toBe("complete");
  });
});

describe("Salvage search safeguards", () => {
  it("redacts identifiers in search text and maps estimated prices to the original lines", async () => {
    const vin = "1B3LC56B49N537773";
    const original = mocks.create.getMockImplementation()!;
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name === "salvage_photo_observations") return response({ photos: [
        { photoId: "photo-001", observations: [`Dented hood ${vin} 555-111-2222`], facts: [], uncertainties: [] }
      ], repairSuggestions: [] });
      if (params.text.format.name === "salvage_software_estimates") {
        const parts = JSON.parse(params.input).needed.parts;
        expect(parts[0]).not.toEqual(parts[1]);
        return response({ parts: [{ description: parts[1], unitPrice: 75, rationale: "Retail quote" }] });
      }
      return original(params);
    });
    const rows = [`Hood ${vin}`, "Hood test@example.org"].map(description => ({ description, quantity: 1 }));
    const result = await runEnterpriseSalvageAssessment({ snapshot: { claim_number: "ZC-001",
      insured_name: "Person (Test)", assessment_inputs: { ...subject, vin, repairItems: rows, labourItems: [{ description: "Fit hood Person (Test) ZC-001", hours: 1 }] } },
      imageUrls: ["a"], onCheckpoint: vi.fn() });
    const searches = mocks.create.mock.calls.filter(([params]) => params.tools?.length);
    // Two market searches widened once each, repair evidence and the estimates.
    expect(searches).toHaveLength(6);
    for (const value of [vin, "555-111-2222", "test@example.org", "ZC-001", "Person (Test)"]) expect(JSON.stringify(searches)).not.toContain(value);
    const lines = (result.assessment as any).inputs.repairItems;
    expect(lines[0]).toMatchObject({ description: rows[0].description, unitPrice: null });
    expect(lines[1]).toMatchObject({ description: rows[1].description, unitPrice: 75, estimate: "software" });
  });

  it("keeps the last review slot when estimates run and reuses completed optional work", async () => {
    const checkpoint = newSalvageResearchCheckpoint("test");
    const execution = new SalvageResearchExecution(checkpoint, vi.fn());
    for (let i = 0; i < 11; i++) await execution.json(`step-${i}`, request);
    await execution.json("software-estimates", request);
    await execution.json("quality-review", request);
    await execution.json("report-drafts", request);
    await execution.json("software-estimates", request);
    await expect(execution.json("one-more", request)).rejects.toThrow("call limit");
    expect(mocks.create).toHaveBeenCalledTimes(14);
  });
});

describe("large Salvage inspections", () => {
  const urls = Array.from({ length: 500 }, (_, i) => `https://r2.example.invalid/salvage/000000000000000000000001/originals/${i + 1}-${"f".repeat(64)}.jpg`);
  const ids = urls.map((_, i) => "photo-" + String(i + 1).padStart(3, "0"));
  it("inspects 500 photos with Terra, resumes once, and uses the last photo in review, captions, estimates and VIN", async () => {
    const normal = mocks.create.getMockImplementation()!;
    const vin = "2CNALDEC1B6123456";
    const clock = Date.now();
    let inspected = 0;
    vi.spyOn(Date, "now").mockImplementation(() => clock + inspected * 5 * 60_000);
    mocks.create.mockImplementation(async (params: any) => {
      if (params.text.format.name !== "salvage_photo_observations") return normal(params);
      inspected++;
      const photoIds: string[] = params.input[0].content.filter((part: any) => /^photo-\d{3}$/.test(part.text)).map((part: any) => part.text);
      return response({ photos: photoIds.map(photoId => ({
        photoId, caption: "View " + photoId, uncertainties: [],
        observations: [photoId + " damaged headlight", ("Éraflures on panel. " + vin + " ").repeat(16)],
        facts: photoId === "photo-500" ? [{ field: "vin", value: vin, evidence: "VIN plate reads " + vin }] : [],
      })), repairSuggestions: photoIds.includes("photo-500") ? [
        { description: "Replace broken right headlight", photoIds: ["photo-500"], needsPart: true, quantity: 1, labourHours: 1, labourTask: "Replace lamp" }
      ] : [] });
    });
    let checkpoint: any, interrupted = false;
    const options = { imageUrls: urls, snapshot: { assessment_inputs: subject }, onCheckpoint: async (saved: any) => {
      checkpoint = saved;
      if (!interrupted && saved.calls.some((call: any) => call.stage === "photos-100" && call.status === "complete")) {
        interrupted = true;
        throw new Error("Simulated worker restart");
      }
    } };
    await expect(runEnterpriseSalvageAssessment(options)).rejects.toThrow("Simulated worker restart");
    const deadline = checkpoint.deadlineAt;
    const result: any = await runEnterpriseSalvageAssessment({ ...options, checkpoint });
    expect(checkpoint.deadlineAt).toBe(deadline);
    expect(inspected).toBe(5);
    expect(checkpoint.photoBatchSize).toBe(100);
    expect(mocks.prepare.mock.calls.flatMap(([batch]) => batch)).toEqual(urls);
    const requests = mocks.create.mock.calls.map(([p]) => p);
    expect(requests.every(p => p.model === "gpt-6.1-terra" && p.reasoning.effort === "xhigh")).toBe(true);
    const photos = requests.filter(p => p.text.format.name === "salvage_photo_observations");
    expect(photos.flatMap(p => p.input[0].content.filter((part: any) => part.type === "input_text" && /^photo-/.test(part.text)).map((part: any) => part.text))).toEqual(ids);
    expect(photos.every(p => p.input[0].content.filter((part: any) => part.type === "input_image").length === 100)).toBe(true);
    for (const name of ["salvage_software_estimates", "salvage_quality_review", "salvage_report_drafts"]) {
      const request = requests.find(p => p.text.format.name === name);
      expect(request?.input, name).toContain("photo-500");
      expect(request?.input, name).toContain("photo-001");
      expect(request.input).not.toContain("data:image/");
      expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(180_000);
    }
    for (const p of requests.filter(p => p.tools?.length)) expect(p.input).not.toContain(vin);
    expect(result.imageUrls).toEqual(urls);
    expect(result.assessment.research).toMatchObject({ status: "complete", uploadedPhotos: 500, analyzedPhotos: 500 });
    expect(result.assessment.inputs.vin).toBe(vin);
    expect(result.assessment.references.some((ref: any) => ref.kind === "photo" && ref.photoIds.includes("photo-500"))).toBe(true);
    expect(result.assessment.photoFindings.map((p: any) => p.photoId)).toEqual(ids);
    expect(result.software_drafts.photo_captions[499]).toBe("View photo-500");
    expect(validateSalvageAssessment(result.assessment)).toEqual({ valid: true, errors: [] });
    expect(refreshSalvageAssessment(result.assessment, result.assessment.inputs).photoFindings[499].photoId).toBe("photo-500");
    expect(JSON.stringify(checkpoint)).not.toContain("data:image/");
    expect(result.aiExtractedDetails.photoFindings).toBeUndefined();
    // Measure the BSON shape of each path, including duplicate root/preview
    // data and the completed recovery checkpoint, well below the document cap.
    const { default: mongoose } = await import("mongoose");
    const { normalizeSalvageReportData } = await import("../src/service/salvageReportData.js");
    const { mergeSalvageUnitResearch } = await import("../src/service/salvageUnitResearch.js");
    const snapshot = normalizeSalvageReportData(result);
    const unit = mergeSalvageUnitResearch({ id: "unit-2", research: true, imageUrls: urls }, result);
    const size = mongoose.mongo.BSON.calculateObjectSize;
    const reportBytes = size({ ...snapshot, preview_data: snapshot, research_checkpoint: checkpoint });
    const unitBytes = size({ additional_units: [unit], preview_data: { additional_units: [unit] }, unit_research_checkpoints: { "unit-2": checkpoint } });
    expect(reportBytes).toBeLessThan(8 * 1024 * 1024);
    expect(unitBytes).toBeLessThan(8 * 1024 * 1024);
    expect(await runEnterpriseSalvageAssessment({ ...options, checkpoint })).toEqual(result);
    expect(mocks.create).toHaveBeenCalledTimes(requests.length);
  }, 30_000);
});

it("continues inspecting later batches after an incomplete answer, marking the affected photos for review", async () => {
  mocks.create.mockImplementationOnce(async () => response({}, { status: "incomplete", output_text: "{" }));
  let checkpoint: any;
  const options = { snapshot: { assessment_inputs: subject }, imageUrls: Array.from({ length: 201 }, (_, i) => "fixture-" + i),
    onCheckpoint: async (value: any) => { checkpoint = value; } };
  const result: any = await runEnterpriseSalvageAssessment(options);
  expect(result.assessment.research).toMatchObject({ status: "partial", analyzedPhotos: 101, uploadedPhotos: 201 });
  expect(result.assessment.photoFindings[0].status).toBe("not_analyzed");
  expect(result.assessment.photoFindings[200].status).toBe("analyzed");
  expect(checkpoint.calls.filter((call: any) => call.stage.startsWith("photos-"))).toHaveLength(3);
  const total = mocks.create.mock.calls.length;
  await runEnterpriseSalvageAssessment({ ...options, checkpoint });
  expect(mocks.create).toHaveBeenCalledTimes(total);
});

it("does not give unplanned calls the extra slots reserved for large photo sets", async () => {
  const checkpoint = newSalvageResearchCheckpoint("fixture", 50);
  const plans = new Set(Array.from({ length: 50 }, (_, index) => "photos-" + index * 10));
  const execution = new SalvageResearchExecution(checkpoint, async () => {}, plans);
  for (let i = 0; i < 12; i++) await execution.json("text-" + i, request);
  await expect(execution.json("text-13", request)).rejects.toThrow("call limit");
  expect(mocks.create).toHaveBeenCalledTimes(12);
});

describe("100-input Salvage repair continuity", () => {
  const imageUrls = Array.from({ length: 200 }, (_, i) => "fixture-" + i);
  const options = { imageUrls, snapshot: { assessment_inputs: subject } };
  const ids = imageUrls.map((_, i) => "photo-" + String(i + 1).padStart(3, "0"));
  // Raw terminal events have output[].content[] and no SDK output_text alias.
  function inspection(n: number) {
    const current = ids.slice(n * 100, n * 100 + 100);
    const left = { description: "Replace cracked left headlight", labourTask: "Fit left headlight",
      photoIds: current, priorRepairId: n === 1 ? "repair-001" : null, needsPart: true, quantity: 1, labourHours: 2 };
    const payload = {
      photos: current.map(photoId => ({ photoId, observations: ["Left light cracked"], facts: [], uncertainties: [], caption: "Angle " + photoId })),
      repairSuggestions: n === 0 ? [left] : [
        left,
        { ...left, description: "Replace cracked right headlight", labourTask: "Fit right headlight", priorRepairId: null, photoIds: ["photo-200"] },
        { ...left, description: "Unrelated old repair", priorRepairId: null, photoIds: ["photo-002"] },
      ],
    };
    return (async function* () {
      yield { type: "response.output_text.delta", delta: "ignore intermediate text" };
      yield { type: "response.completed", response: response(null, { output_text: undefined,
        output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(payload) }] }] }) };
    })();
  }
  it("rebuilds the repair index after a restart, keeps evidence on both sides of the boundary and drafts each cost once", async () => {
    mocks.create.mockImplementationOnce(async () => inspection(0)).mockImplementationOnce(async () => inspection(1));
    const progress = vi.fn();
    let first: any;
    await expect(runEnterpriseSalvageAssessment({ ...options, onProgress: progress, onCheckpoint: async saved => {
      if (saved.calls[0]?.status === "complete") { first = saved; throw new Error("restart"); }
    } })).rejects.toThrow("restart");
    const result: any = await runEnterpriseSalvageAssessment({ ...options, onProgress: progress, checkpoint: first, onCheckpoint: async () => {} });
    expect(progress.mock.calls.map(([label]) => label).filter(label => label.startsWith("Inspecting photos"))).toEqual([
      "Inspecting photos 1–100 of 200 · Batch 1 of 2", "Inspecting photos 101–200 of 200 · Batch 2 of 2",
    ]);
    expect(mocks.prepare.mock.calls.flatMap(([batch]) => batch)).toEqual(imageUrls);
    const requests = mocks.create.mock.calls.filter(([r]) => r.text.format.name === "salvage_photo_observations");
    expect(requests).toHaveLength(2);
    const [second, opts] = requests[1];
    expect(second).toMatchObject({ stream: true, store: false, model: "gpt-6.1-terra", reasoning: { effort: "xhigh" } });
    expect(opts).toMatchObject({ maxRetries: 0, timeout: 900_000 });
    expect(second.input[0].content[0].text).toContain('["repair-001","Replace cracked left headlight"');
    const schema = second.text.format.schema.properties;
    expect(schema.photos).toMatchObject({ minItems: 100, maxItems: 100 });
    expect(schema.repairSuggestions.items.properties.photoIds.items.enum).toEqual(ids.slice(100));
    expect(second.input[0].content.filter((part: any) => part.type === "input_image")).toHaveLength(100);
    const { assessment } = result;
    expect(assessment.research.analyzedPhotos).toBe(200);
    expect(assessment.inputs.repairItems.map((i: any) => i.description)).toEqual(["Replace cracked left headlight", "Replace cracked right headlight"]);
    expect(assessment.inputs.repairItems.map((i: any) => i.quantity)).toEqual([1, 1]);
    expect(assessment.inputs.labourItems.map((i: any) => i.hours)).toEqual([2, 2]);
    expect(assessment.references.filter((r: any) => r.kind === "photo").map((r: any) => r.photoIds)).toEqual([ids, ["photo-200"]]);
    expect(validateSalvageAssessment(assessment)).toEqual({ valid: true, errors: [] });
  });
  it("retains completed evidence and earlier repairs if a stream breaks, without retrying an uncertain request", async () => {
    mocks.create.mockImplementationOnce(async () => inspection(0)).mockImplementationOnce(async () =>
      (async function* () { yield { type: "response.output_text.delta", delta: "{}" }; })());
    let saved: any;
    const result: any = await runEnterpriseSalvageAssessment({ ...options, onCheckpoint: async c => { saved = c; } });
    expect(saved.calls.map((call: any) => call.status)).toEqual(["complete", "uncertain"]);
    expect(result.assessment.research).toMatchObject({ status: "partial", analyzedPhotos: 100, uploadedPhotos: 200 });
    expect(result.assessment.inputs.repairItems).toHaveLength(1);
    expect(result.assessment.inputs.labourItems).toHaveLength(1);
    expect(result.assessment.photoFindings[100].status).toBe("not_analyzed");
    expect(result.assessment.references.find((r: any) => r.kind === "photo").photoIds).toEqual(ids.slice(0, 100));
    await runEnterpriseSalvageAssessment({ ...options, checkpoint: saved, onCheckpoint: async () => {} });
    expect(mocks.create).toHaveBeenCalledTimes(2);
  });
  it("rejects 101 inputs in a planned batch and keeps the guard for unplanned calls", async () => {
    const checkpoint = newSalvageResearchCheckpoint("test", 1);
    const execution = new SalvageResearchExecution(checkpoint, vi.fn(), new Set(["photos-0"]));
    for (const args of [{ imageCount: 101 }, { imageCount: 99, closeUpCount: 2 }]) {
      await expect(execution.json("photos-0", request, args)).rejects.toThrow("bounded image count");
    }
    await expect(execution.json("other", request, { imageCount: 100 })).rejects.toThrow("bounded image count");
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
