// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const send = vi.fn<typeof fetch>();
const details = { house_details: { year_built: "1999" } };
const chatReply = (value: unknown) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const post = (body: BodyInit) => new Request("https://example.test/", { method: "POST", body });

function checkChat(index = 0) {
  const [url, init] = send.mock.calls[index];
  expect(url).toBe("https://api.openai.com/v1/chat/completions");
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({
    model: "gpt-6.1-terra",
    reasoning_effort: "none",
    response_format: { type: "json_object" },
  });
  expect(body).not.toHaveProperty("temperature");
  return body.messages[1].content;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("OPENAI_API_KEY", "fixture");
  vi.stubEnv("OPENAI_MODEL_TEXT", "stale-model");
  vi.stubEnv("OPENAI_TRANSCRIBE_MODEL", "fixture-transcriber");
  vi.stubGlobal("fetch", send.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Server AI routes", () => {
  it("returns the currency from a free-form location", async () => {
    const { POST } = await import("./currency/route");
    send.mockResolvedValueOnce(chatReply({ currency: "USD" }));
    const result = await POST(post(JSON.stringify({ location: "Miami" })));
    expect(await result.json()).toEqual({ currency: "USD" });
    expect(checkChat()).toContain("Miami");
  });

  it("extracts inspection details from text", async () => {
    const { POST } = await import("./real-estate/from-text/route");
    send.mockResolvedValueOnce(chatReply(details));
    const result = await POST(post(JSON.stringify({ text: "Built in 1999" })));
    expect(await result.json()).toEqual({ details });
    expect(checkChat()).toContain("Built in 1999");
  });

  it("passes the spec sheet image to the vision-capable chat model", async () => {
    const { POST } = await import("./real-estate/from-spec/route");
    const form = new FormData();
    form.set("file0", new Blob(["image"], { type: "image/png" }), "spec.png");
    send.mockResolvedValueOnce(chatReply(details));
    expect(await (await POST(post(form))).json()).toEqual({ details });
    expect(checkChat()[1]).toEqual({ type: "image_url", image_url: { url: "data:image/png;base64,aW1hZ2U=" } });
  });

  it("sends the recording only to the transcription model and extracts fields from its transcript", async () => {
    const { POST } = await import("./real-estate/from-audio/route");
    const form = new FormData();
    form.set("file", new Blob(["audio"], { type: "audio/webm" }), "note.webm");
    const transcript = "Built in 1999";
    send.mockResolvedValueOnce(Response.json({ text: transcript })).mockResolvedValueOnce(chatReply(details));
    expect(await (await POST(post(form))).json()).toEqual({ transcript, details });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toBe("https://api.openai.com/v1/audio/transcriptions");
    expect((send.mock.calls[0][1]?.body as FormData).get("model")).toBe("fixture-transcriber");
    expect(checkChat(1)).toContain(transcript);
  });
});
