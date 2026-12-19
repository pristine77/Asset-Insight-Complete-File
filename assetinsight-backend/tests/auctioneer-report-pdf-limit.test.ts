/**
 * Owner 2026-12-19: "raise it to 50mb". Auctioneer 2.0 refuses a returned
 * report PDF over its own 25 MB limit, so the limit follows a setting:
 * 25 MB unless AUCTIONEER_REPORT_PDF_MAX_MB says otherwise, at most 50 MB.
 * The Salvage PDF's photo budget follows it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { auctioneerReportPdfMaxBytes, auctioneerReportPdfMaxMb } from "../src/utils/auctioneerReportPdfLimit.js";
import { salvagePdfPhotoBudget, salvagePdfTargetBytes } from "../src/service/salvageImagePreparation.js";

const MB = 1024 * 1024;
const saved = process.env.AUCTIONEER_REPORT_PDF_MAX_MB;
afterEach(() => {
  if (saved === undefined) delete process.env.AUCTIONEER_REPORT_PDF_MAX_MB;
  else process.env.AUCTIONEER_REPORT_PDF_MAX_MB = saved;
});

describe("Auctioneer report PDF limit", () => {
  it("stays at 25 MB until it is set, and never goes past 50 MB", () => {
    expect(auctioneerReportPdfMaxMb(undefined)).toBe(25);
    expect(auctioneerReportPdfMaxMb("")).toBe(25);
    expect(auctioneerReportPdfMaxMb("fifty")).toBe(25);
    expect(auctioneerReportPdfMaxMb("50")).toBe(50);
    expect(auctioneerReportPdfMaxMb(" 40 ")).toBe(40);
    expect(auctioneerReportPdfMaxMb("80")).toBe(25);
    expect(auctioneerReportPdfMaxMb("5")).toBe(25);
  });

  it("moves the Send limit and the Salvage PDF's photo budget together", () => {
    delete process.env.AUCTIONEER_REPORT_PDF_MAX_MB;
    expect(auctioneerReportPdfMaxBytes()).toBe(25 * MB);
    expect(salvagePdfTargetBytes()).toBe(22 * MB);
    expect(salvagePdfPhotoBudget()).toBe(19 * MB);

    process.env.AUCTIONEER_REPORT_PDF_MAX_MB = "50";
    expect(auctioneerReportPdfMaxBytes()).toBe(50 * MB);
    expect(salvagePdfTargetBytes()).toBe(47 * MB);
    expect(salvagePdfPhotoBudget()).toBe(44 * MB);
    expect(salvagePdfPhotoBudget(40 * MB)).toBe(8 * MB);
  });
});
