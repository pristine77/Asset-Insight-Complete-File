import { describe, expect, it } from "vitest";
import { readableReason } from "../src/utils/privateDiagnostic.js";
import { safeActivityIssue } from "../src/utils/reportActivitySnapshot.js";

const FALLBACK = "The operation did not complete. Open the related preview to review the current issue, or contact Operations with the report number.";

// Owner 2026-12-18, "can all error speak clear reason?"
describe("an error's own words", () => {
  it.each([
    "Auctioneer 2.0 rejected the request with status 409: Contract 826188 has been marked completed and cannot accept new lots.",
    "LOT_NUMBER_CONFLICT: Lot number 40 is already assigned within this event. Change this lot's number in the report (or the other lot's number in Auctioneer), then retry sending.",
    "Please enter FMV for Lot 3",
    "\"IMG_2041.HEIC\" (48 MB) is too big to send. Tap Resume to try again.",
  ])("are shown in the activity log: %s", (text) => {
    expect(safeActivityIssue(text)).toBe(text);
  });

  it.each([
    "TypeError: Cannot read properties of undefined (reading 'lots')",
    "Error at handler (/app/dist/service/report.js:120:15)",
    "E11000 duplicate key error collection: test.reports",
    "connect ECONNREFUSED 10.0.0.12:27017",
    "Request to https://api.openai.com/v1/chat failed",
    "Upload failed for file:///data/user/0/com.app/cache/a.jpg",
    "invalid api_key=sk-abcdefghijklmnop",
    "<html><body>502 Bad Gateway</body></html>",
    "Could not open C:\\Users\\someone\\report.pdf",
  ])("fall back to the fixed sentence when they could carry internals: %s", (text) => {
    expect(safeActivityIssue(text)).toBe(FALLBACK);
  });

  it("keeps nothing for no error", () => {
    expect(safeActivityIssue(undefined)).toBeNull();
    expect(safeActivityIssue("")).toBeNull();
  });

  it("puts a reason on one line, drops an Error: prefix and keeps it short", () => {
    expect(readableReason("Error: The photo\n is  missing.")).toBe("The photo is missing.");
    const long = `${"The lot was refused. ".repeat(60)}`;
    const shown = readableReason(long, 200)!;
    expect(shown.length).toBeLessThanOrEqual(200);
    expect(shown.endsWith(".")).toBe(true);
    expect(readableReason(new Error("Lot 4 has no photos."))).toBe("Lot 4 has no photos.");
    expect(readableReason(42)).toBeUndefined();
  });
});
