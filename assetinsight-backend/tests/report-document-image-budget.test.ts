import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { expect, it } from "vitest";
import { prepareBoundedReportJpeg, reportDocumentImageBudget } from "../src/utils/reportDocumentImageBudget.js";

it("fits even a noisy source to the embedded-image budget for 50,000 photos and 25,000 summary placements", async () => {
  const raw = { width: 800, height: 500, channels: 3 as const };
  const original = await sharp(randomBytes(raw.width * raw.height * raw.channels), { raw }).jpeg().toBuffer();
  const occurrences = 75_000;
  const budget = reportDocumentImageBudget(occurrences);
  const encoded = await prepareBoundedReportJpeg(original, budget);
  const { width, height, format } = await sharp(encoded).metadata();
  expect(format).toBe("jpeg");
  expect(width! / height!).toBeCloseTo(raw.width / raw.height, 1);
  expect(encoded.length).toBeLessThanOrEqual(budget.maxImageBytes);
  expect(encoded.length * occurrences).toBeLessThanOrEqual(256 * 1024 * 1024);
  expect(original.length).toBeGreaterThan(encoded.length);
});
