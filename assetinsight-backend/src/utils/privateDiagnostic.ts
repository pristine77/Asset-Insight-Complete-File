/*
   What stays private when an error's own words are shown (owner 2026-12-17,
   "make real reason show everywhere when there is error"; 2026-12-18, "can
   all error speak clear reason?"): keys and passwords, web and server
   addresses, file paths, HTML pages (a proxy's error page), and the shapes of
   database errors and program crashes. Everything else is the reason, shown
   as it was given.
*/
export const PRIVATE_DIAGNOSTIC = new RegExp([
  String.raw`<[a-z!/?][^>]*>`,
  String.raw`\b(?:https?|wss?|ftp|file|content|mongodb(?:\+srv)?|postgres(?:ql)?|redis):\/\/`,
  String.raw`\bwww\.[a-z0-9-]+\.`,
  String.raw`\blocalhost\b`,
  String.raw`\b\d{1,3}(?:\.\d{1,3}){3}\b`,
  String.raw`\[::1?\]`,
  String.raw`x-api-key\s*[:=]`,
  String.raw`\bbearer\s+\S`,
  String.raw`\bsk-[A-Za-z0-9_-]{8,}`,
  String.raw`\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|token)\s*[:=]`,
  String.raw`\b(?:select|insert|update|delete)\b[^.]{0,80}\b(?:from|into|set|where)\b`,
  String.raw`\b(?:sql|sqlstate|postgres|mongo(?:db|ose)?|drizzle|duplicate key|violates [a-z ]*constraint|relation "[^"]*" does not exist|E11000)\b`,
  String.raw`\b(?:TypeError|ReferenceError|SyntaxError|RangeError|is not a function|Cannot read propert|stack trace|ECONN[A-Z]*|ENOTFOUND|EAI_AGAIN|ENOENT|EACCES)\b`,
  String.raw`\bat (?:\S+ \()?[^\s()]+:\d+:\d+`,
  String.raw`[A-Za-z]:\\|\/(?:home|var|usr|srv|opt|app|tmp|data|root|Users)\/`,
].join("|"), "i");

/**
 * An error's own words, on one line and at most `max` characters, or
 * undefined when there are none or they could carry a secret or internals.
 */
export function readableReason(value: unknown, max = 600): string | undefined {
  if (typeof value !== "string" && !(value instanceof Error)) return undefined;
  const raw = value instanceof Error ? value.message : value;
  const text = raw.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:Error|AppError|ServiceError):\s*/i, "");
  if (!text || raw.length > 8_192 || PRIVATE_DIAGNOSTIC.test(text)) return undefined;
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const sentence = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return sentence > max / 2 ? cut.slice(0, sentence + 1) : `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max / 2)).trimEnd()}…`;
}
