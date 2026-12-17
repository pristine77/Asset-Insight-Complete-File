import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzePerPhoto } from "../src/service/assetOpenAIService/perPhoto.js";
import { generateValuationMethodAnalysis } from "../src/service/assetValuationService.js";
import { extractSpecSheetFieldsFromFile } from "../src/service/specSheetService.js";
import { findFarmlandComparables } from "../src/service/webSearchService.js";

const provider = vi.hoisted(() => ({ chat: vi.fn(), responses: vi.fn() }));
vi.mock("../src/utils/openaiClient.js", () => ({
  default: { chat: { completions: { create: provider.chat } }, responses: { create: provider.responses } },
}));
vi.mock("../src/service/assetOpenAIService/imageUtils.js", () => ({
  imageUrlToBase64WithMime: async () => ({ base64: "YWJj", mime: "image/jpeg" }),
}));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("GPT-6.1 Terra request routing", () => {
  it("keeps asset photos and their structured output on the same model", async () => {
    vi.stubEnv("OPENAI_PRIMARY_MODEL", "stale-model");
    provider.responses.mockResolvedValue({ output_text: '{"lots":[{"title":"Truck"}]}' });
    const result = await analyzePerPhoto(["https://example.test/photo"], "en", "CAD");
    expect(result.lots[0].title).toBe("Truck");
    const request = provider.responses.mock.calls[0][0];
    expect(request.model).toBe("gpt-6.1-terra");
    expect(request.input[0].content[1]).toMatchObject({ type: "input_image", detail: "high" });
    expect(request.text.format).toMatchObject({ type: "json_schema", strict: true });
  });

  it("uses Terra for a PDF specification sheet", async () => {
    vi.stubEnv("SPEC_SHEET_EXTRACTION_MODEL", "stale-model");
    provider.responses.mockResolvedValue({ output_text: '{"fields":[{"name":"Year","order":1}],"notes":""}' });
    const result = await extractSpecSheetFieldsFromFile({ buffer: Buffer.from("fixture"), mimetype: "application/pdf" });
    expect(result.fields[0].name).toBe("Year");
    const request = provider.responses.mock.calls[0][0];
    expect(request.model).toBe("gpt-6.1-terra");
    expect(request.input[0].content[1].type).toBe("input_file");
  });

  it("keeps the valuation amount and a bounded chat response", async () => {
    vi.stubEnv("OPENAI_MODEL_TEXT", "stale-model");
    provider.chat.mockResolvedValue({ choices: [{ message: { content: '{"aiExplanation":"Reviewed."}' } }] });
    const result = await generateValuationMethodAnalysis("FLV", "Truck", "", "Used", "Transport", 1000, 520);
    expect(result).toMatchObject({ value: 520, aiExplanation: "Reviewed." });
    const request = provider.chat.mock.calls[0][0];
    expect(request).toMatchObject({ model: "gpt-6.1-terra", reasoning_effort: "none", max_completion_tokens: 1000 });
    expect(request).not.toHaveProperty("temperature");
    expect(request).not.toHaveProperty("max_tokens");
  });

  it("keeps web search available for comparable sales", async () => {
    provider.responses.mockResolvedValue({ output_text: "[]" });
    await findFarmlandComparables({ address: "Test", municipality: "Example", rm_area: "SK", total_acres: 40, cultivated_acres: 30 });
    expect(provider.responses.mock.calls[0][0]).toMatchObject({
      model: "gpt-6.1-terra", tools: [{ type: "web_search", search_context_size: "high" }],
    });
  });
});
