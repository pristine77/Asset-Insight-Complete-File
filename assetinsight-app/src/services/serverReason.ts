/*
   THE SERVER'S OWN REASON (owner 2026-12-18, "can all error speak clear
   reason?"). Axios names a refused request only by its status ("Request
   failed with status code 409"), so every screen that showed error.message
   hid what the server had said. The API client (services/api.ts) now puts the
   server's sentence in error.message when it gave a readable one. Words that
   could carry internals (addresses, keys, database errors, crash traces) and
   bare codes ("not_found") keep axios's text, and each screen keeps its own
   fallback sentence for those.
*/
const PRIVATE = new RegExp([
  String.raw`<[a-z!/?][^>]*>`,
  String.raw`\b(?:https?|wss?|ftp|file|content|blob|mongodb(?:\+srv)?|postgres(?:ql)?|redis):\/\/`,
  String.raw`\bwww\.[a-z0-9-]+\.`,
  String.raw`\blocalhost\b`,
  String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`,
  String.raw`\bbearer\s+\S`,
  String.raw`\bsk-[A-Za-z0-9_-]{8,}`,
  String.raw`\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)\s*[:=]`,
  String.raw`\b(?:sql|sqlstate|mongo(?:db|ose)?|E11000|duplicate key|Cast to \w+ failed|validation failed:|BSON)\b`,
  String.raw`\b(?:TypeError|ReferenceError|SyntaxError|RangeError|is not a function|Cannot read propert|stack trace|ECONN[A-Z]*|ENOTFOUND|EAI_AGAIN|ENOENT|EACCES)\b`,
  String.raw`\bat (?:\S+ \()?[^\s()]+:\d+:\d+`,
  String.raw`[A-Za-z]:\\|\/(?:home|var|usr|srv|opt|app|tmp|data|root|Users)\/`,
].join("|"), "i");

function readable(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  // A bare code is not a reason a person can act on.
  if (!text || text.length > 500 || /^[\w.:-]+$/.test(text) || PRIVATE.test(text)) return undefined;
  return text;
}

/** What the server said about a refused request, when it said something readable. */
export function serverReason(error: unknown): string | undefined {
  const body = (error as { response?: { data?: unknown } } | null)?.response?.data;
  if (!body || typeof body !== "object") return undefined;
  const record = body as { message?: unknown; error?: unknown };
  const nested = record.error && typeof record.error === "object" ? (record.error as { message?: unknown }).message : undefined;
  return readable(record.message) ?? readable(record.error) ?? readable(nested);
}

function setReason(target: { message?: unknown; transportMessage?: unknown }, reason: string | undefined) {
  if (!reason || reason === target.message) return;
  if (target.transportMessage === undefined) target.transportMessage = target.message;
  target.message = reason;
}

/**
 * Puts the server's reason in the error's message (axios's own text stays in
 * transportMessage). Synchronous, so the API client's timing is unchanged,
 * except for a file download's refusal, which arrives as a JSON Blob: then it
 * returns a promise that reads it first. Never throws or rejects.
 */
export function withServerReason<T>(error: T): T | Promise<T> {
  const target = error as { response?: { data?: unknown }; message?: unknown; transportMessage?: unknown } | null;
  if (!target || typeof target !== "object" || !target.response || typeof target.message !== "string") return error;
  const reason = serverReason(target);
  if (reason) {
    setReason(target, reason);
    return error;
  }
  const data = target.response.data;
  if (typeof Blob !== "undefined" && data instanceof Blob && typeof data.text === "function" &&
      /json/i.test(data.type || "") && data.size <= 64_000) {
    return data.text().then((text) => {
      try {
        setReason(target, serverReason({ response: { data: JSON.parse(text) } }));
      } catch {
        // Not JSON after all: keep axios's text.
      }
      return error;
    }, () => error);
  }
  return error;
}
