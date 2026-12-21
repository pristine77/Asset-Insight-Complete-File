import { createHash, randomUUID } from "node:crypto";
import { OPENAI_MODEL } from "../config/openAIModels.js";
import { SALVAGE_AI_BATCH_SIZE } from "../utils/salvagePhotoLimits.js";
import openai from "../utils/openaiClient.js";
import type { Response, ResponseCreateParamsNonStreaming, ResponseStreamEvent } from "openai/resources/responses/responses.js";

export const SALVAGE_DEFAULT_MODEL: "gpt-6.1-terra" = OPENAI_MODEL;
export const SALVAGE_DEADLINE_MS = 15 * 60 * 1000;
const MAX_CALLS = 12;
const STANDARD_PHOTO_BATCHES = 5; // These were already in the 12-call allowance.
const PHOTO_TIMEOUT_MS = 15 * 60 * 1000;
// REST Responses supports max_tool_calls; the installed SDK's non-streaming
// declaration omits it although its WebSocket declaration already includes it.
type SalvageResponseRequest = Omit<ResponseCreateParamsNonStreaming, "model"> & { max_tool_calls?: number };

export interface SalvageProviderCall {
  id: string;
  stage: string;
  status: "reserved" | "complete" | "uncertain" | "rejected";
  searchPerformed?: boolean;
  failure?: string;
  result?: Record<string, unknown>;
  consultedUrls?: string[];
}
export interface SalvageResearchCheckpoint {
  schemaVersion: 1;
  /** Absent in runs started by the original ten-image planner. */
  photoBatchSize?: number;
  runId: string;
  inputHash: string;
  startedAt: string;
  deadlineAt: string;
  calls: SalvageProviderCall[];
  stages: Record<string, unknown>;
  warnings: string[];
  result?: Record<string, unknown>;
}

export class SalvageResearchLimitError extends Error {}
export class SalvageModelAccessError extends Error {
  constructor() { super("Salvage assessment access is unavailable. Please contact support to check the service configuration before retrying."); }
}
const verifiedModelAccess = new Map<string, number>();

export async function ensureSalvageModelAccess(model: string, deadlineAt = Date.now() + 15_000): Promise<void> {
  const keyFingerprint = createHash("sha256").update(String(openai.apiKey || "configured-client")).digest("hex");
  const cacheKey = `${keyFingerprint}:${model}`;
  if ((verifiedModelAccess.get(cacheKey) || 0) > Date.now()) return;
  const timeout = Math.min(15_000, deadlineAt - Date.now());
  if (timeout <= 0) throw new SalvageResearchLimitError("The research deadline was reached before model access could be verified.");
  try {
    const result = await openai.models.retrieve(model, { timeout, maxRetries: 0, signal: AbortSignal.timeout(timeout) });
    const datedSnapshot = result.id.startsWith(model) && /^-\d{4}-\d{2}-\d{2}$/.test(result.id.slice(model.length));
    if (result.id !== model && !(model === SALVAGE_DEFAULT_MODEL && datedSnapshot)) throw new SalvageModelAccessError();
    verifiedModelAccess.set(cacheKey, Date.now() + 15 * 60 * 1000);
  } catch { throw new SalvageModelAccessError(); }
}

/** Test isolation and explicit provider-client reconfiguration; never stores plaintext keys. */
export function clearSalvageModelAccessCache(): void { verifiedModelAccess.clear(); }

export function salvageModel(search = false): string {
  const model = String(process.env[search ? "OPENAI_SALVAGE_SEARCH_MODEL" : "OPENAI_SALVAGE_MODEL"] || SALVAGE_DEFAULT_MODEL).trim();
  if (model !== SALVAGE_DEFAULT_MODEL) throw new SalvageModelAccessError();
  return model;
}

export function newSalvageResearchCheckpoint(inputHash: string, photoBatchCount = 0): SalvageResearchCheckpoint {
  const startedAt = new Date();
  // Size the deadline once from the validated photo plan. A resume always
  // reuses the same deadline and batch boundaries.
  return { schemaVersion: 1, photoBatchSize: SALVAGE_AI_BATCH_SIZE, runId: randomUUID(), inputHash, startedAt: startedAt.toISOString(),
    deadlineAt: new Date(startedAt.getTime() + SALVAGE_DEADLINE_MS + photoBatchCount * PHOTO_TIMEOUT_MS).toISOString(),
    calls: [], stages: {}, warnings: [] };
}

// An interrupted stream must never be accepted as a completed inspection.
async function finalResponse(reply: Response | AsyncIterable<ResponseStreamEvent>): Promise<Response> {
  if (!(Symbol.asyncIterator in reply)) return reply;
  for await (const event of reply) {
    if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") {
      return event.response;
    }
  }
  throw new Error("Salvage inspection ended without a final response.");
}

export class SalvageResearchExecution {
  constructor(public checkpoint: SalvageResearchCheckpoint, private persist: (value: SalvageResearchCheckpoint) => Promise<void>,
    private readonly plannedPhotoStages: ReadonlySet<string> = new Set()) {}

  async save(): Promise<void> { await this.persist(structuredClone(this.checkpoint)); }
  assertRemaining(): void {
    if (Date.now() >= Date.parse(this.checkpoint.deadlineAt)) throw new SalvageResearchLimitError("The research deadline was reached; completed evidence is retained.");
    if (this.checkpoint.calls.some((c) => c.status === "reserved" || c.status === "uncertain")) {
      throw new SalvageResearchLimitError("A previous provider request has an uncertain outcome. Automatic research stopped to avoid duplicate work; completed evidence is retained.");
    }
  }

  async json(stage: string, request: SalvageResponseRequest, options: { search?: boolean; imageCount?: number; closeUpCount?: number } = {}): Promise<{ data: Record<string, unknown>; consultedUrls: string[]; searchPerformed: boolean }> {
    const completed = this.checkpoint.calls.find((c) => c.stage === stage && c.status === "complete");
    if (completed?.result) return { data: completed.result, consultedUrls: completed.consultedUrls || [], searchPerformed: completed.searchPerformed === true };
    if (completed) throw new SalvageResearchLimitError(`The saved ${stage} response could not be validated; it will not be requested again automatically.`);
    this.assertRemaining();
    // Each additional planned photo batch gets one dedicated slot.
    // Optional steps have their own slot each, outside the main call budget.
    const optionalStages = ["software-estimates", "report-drafts", "difference-prices"];
    const calls = this.checkpoint.calls;
    const usedStages = new Set(calls.map(call => call.stage));
    const includedPhotos = [...usedStages].filter(key => this.plannedPhotoStages.has(key)).length;
    const newPhoto = this.plannedPhotoStages.has(stage) && !usedStages.has(stage) && !!options.imageCount;
    const allowed = MAX_CALLS + Math.max(0, includedPhotos + Number(newPhoto) - STANDARD_PHOTO_BATCHES);
    const exhausted = optionalStages.includes(stage)
      ? calls.some((call) => call.stage === stage)
      : calls.filter((call) => !optionalStages.includes(call.stage)).length >= allowed;
    if (exhausted || calls.length >= allowed + optionalStages.length) throw new SalvageResearchLimitError("The research call limit was reached.");
    const model = salvageModel(options.search);
    await ensureSalvageModelAccess(model, Date.parse(this.checkpoint.deadlineAt));
    const mainImageCount = options.imageCount ?? 0;
    const closeUpCount = options.closeUpCount ?? 0;
    const limit = this.plannedPhotoStages.has(stage) ? Math.min(this.checkpoint.photoBatchSize ?? 10, SALVAGE_AI_BATCH_SIZE) : 10;
    if (!Number.isInteger(mainImageCount) || mainImageCount < 0
      || !Number.isInteger(closeUpCount) || closeUpCount < 0
      || mainImageCount + closeUpCount > limit) {
      throw new SalvageResearchLimitError("The photo request exceeded the bounded image count.");
    }
    const imageCount = mainImageCount + closeUpCount;
    const textBytes = Buffer.byteLength(JSON.stringify(request, (key, value) =>
      key === "image_url" && typeof value === "string" && value.startsWith("data:image/") ? "[image]" : value));
    if (textBytes > 180_000) throw new SalvageResearchLimitError("Research context exceeded the bounded request size.");
    const call: SalvageProviderCall = { id: randomUUID(), stage, status: "reserved" };
    this.checkpoint.calls.push(call);
    // Persist BEFORE dispatch. If this throws, no provider request is made.
    await this.save();
    let response: Response;
    try {
      const timeout = Math.min(imageCount ? PHOTO_TIMEOUT_MS : 5 * 60_000, Date.parse(this.checkpoint.deadlineAt) - Date.now());
      response = await finalResponse(await openai.responses.create({
        ...request, model, store: false, service_tier: "default", stream: imageCount > 10,
      }, { maxRetries: 0, timeout, signal: AbortSignal.timeout(Math.max(1, timeout)) }));
    } catch (error) {
      const status = Number((error as { status?: number })?.status);
      // Authentication, admission and quota rejections do not authorize a different model.
      call.status = [400, 401, 403, 404, 422, 429].includes(status) ? "rejected" : "uncertain";
      call.failure = [401, 403, 404].includes(status) ? "model_access" : call.status === "uncertain" ? "response_unknown" : "provider_rejected";
      await this.save();
      if ([401, 403, 404].includes(status)) throw new SalvageModelAccessError();
      throw new SalvageResearchLimitError(call.status === "uncertain" ? "Provider response was not received; automatic retries stopped because the outcome is uncertain." : "The provider rejected this research request; no fallback model was used.");
    }
    // Keep provider-specific types at this boundary.
    const result = response as unknown as Record<string, any>;
    const output: Record<string, any>[] = Array.isArray(result.output) ? result.output : [];
    call.searchPerformed = output.some(item => item.type === "web_search_call" && item.action?.type === "search");
    call.status = "complete";
    const consulted = new Set<string>();
    for (const item of output) {
      if (item.type === "web_search_call") for (const source of item.action?.sources || []) if (typeof source.url === "string") consulted.add(source.url);
      if (item.type === "message") for (const part of item.content || []) for (const annotation of part.annotations || []) {
        if (annotation.type === "url_citation" && typeof annotation.url === "string") consulted.add(annotation.url);
      }
    }
    call.consultedUrls = [...consulted];
    try {
      if (result.status !== "completed") throw new Error("Incomplete provider response.");
      // output_text is an SDK convenience field, absent on raw SSE events.
      const json = result.output_text || output.filter(item => item.type === "message")
        .flatMap(item => item.content ?? []).filter(part => part.type === "output_text").map(part => part.text).join("");
      const parsed = JSON.parse(json);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid object.");
      call.result = parsed;
    } catch { call.failure = "invalid_structured_response"; }
    await this.save();
    if (!call.result) throw new SalvageResearchLimitError(`The ${stage} response was incomplete or invalid; no replacement facts were invented.`);
    return { data: call.result, consultedUrls: call.consultedUrls, searchPerformed: call.searchPerformed };
  }
}
