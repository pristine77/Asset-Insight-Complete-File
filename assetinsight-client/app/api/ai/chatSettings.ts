// Shared by server-side text and image requests. Audio transcribes first.
export const chatSettings = {
  model: "gpt-6.1-terra",
  reasoning_effort: "none",
  response_format: { type: "json_object" },
} as const;
