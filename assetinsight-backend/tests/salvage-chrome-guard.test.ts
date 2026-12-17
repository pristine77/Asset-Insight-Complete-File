import sharp from "sharp";
import puppeteer from "puppeteer";
import { afterEach, describe, expect, it, vi } from "vitest";

// A Chrome that never finishes a step unless the test says so. Each page can
// crash ("error") and each browser can disconnect, as the real ones do.
const chrome = vi.hoisted(() => ({ browsers: [] as any[], options: [] as any[], hang: true }));
vi.mock("puppeteer", async () => {
  const { EventEmitter } = await import("node:events");
  return { default: { launch: vi.fn(async (options: unknown) => {
    chrome.options.push(options);
    const page: any = Object.assign(new EventEmitter(), {
      setDefaultTimeout: vi.fn(), setDefaultNavigationTimeout: vi.fn(), setJavaScriptEnabled: vi.fn(async () => undefined),
      setRequestInterception: vi.fn(async () => undefined), emulateMediaType: vi.fn(async () => undefined),
      setContent: vi.fn(() => (chrome.hang ? new Promise(() => undefined) : Promise.resolve())),
    });
    const browser: any = Object.assign(new EventEmitter(), { page, newPage: vi.fn(async () => page) });
    browser.close = vi.fn(async () => { browser.closed = true; browser.emit("disconnected"); });
    chrome.browsers.push(browser);
    return browser;
  }) } };
});
const mocks = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("axios", () => ({ default: { get: mocks.get } }));

import { runSalvageChromeRender, salvageRenderFailureReason } from "../src/utils/salvageChrome.js";
import { generateSalvagePdfFromReport } from "../src/service/salvagePdfService.js";
import { prepareSalvagePhotos, SALVAGE_DOCUMENT_PHOTO_MAX, SALVAGE_PDF_PHOTO_MAX, salvagePdfPhotoBudget } from "../src/service/salvageImagePreparation.js";
import { PDFDocument } from "pdf-lib";
import { randomBytes } from "node:crypto";

afterEach(() => { chrome.browsers.length = 0; chrome.options.length = 0; chrome.hang = true; vi.useRealTimers(); vi.clearAllMocks(); });
const never = () => new Promise<never>(() => undefined);

describe("Salvage Chrome renders stop when Chrome dies or runs long (94687, 2026-12-11)", () => {
  it("returns the render's result, keeps Chrome's shared memory off /dev/shm and closes Chrome", async () => {
    await expect(runSalvageChromeRender("building the PDF report", async (session) => { await session.openPage(); return "pdf"; })).resolves.toBe("pdf");
    expect(chrome.options[0].args).toEqual(expect.arrayContaining(["--no-sandbox", "--disable-dev-shm-usage"]));
    expect(chrome.browsers[0].closed).toBe(true);
  });

  it("fails at once when the page crashes, instead of waiting out the step's hour", async () => {
    const run = runSalvageChromeRender("building the PDF report", async (session) => {
      const page = await session.openPage();
      setTimeout(() => page.emit("error", new Error("Page crashed!")), 5);
      return never();
    }, 60 * 60 * 1000);
    await expect(run).rejects.toThrow("Chrome crashed while building the PDF report; the server may be short of memory.");
    expect(chrome.browsers[0].closed).toBe(true);
  });

  it("fails at once when Chrome closes unexpectedly", async () => {
    const run = runSalvageChromeRender("drawing the Word report cover", async (session) => {
      await session.openPage();
      setTimeout(() => chrome.browsers[0].emit("disconnected"), 5);
      return never();
    }, 60 * 60 * 1000);
    await expect(run).rejects.toThrow("Chrome closed unexpectedly while drawing the Word report cover");
  });

  it("stops at the deadline and closes Chrome", async () => {
    const run = runSalvageChromeRender("building the PDF report", async (session) => { await session.openPage(); return never(); }, 30);
    await expect(run).rejects.toThrow("Building the PDF report took longer than 1 second and was stopped.");
    expect(chrome.browsers[0].closed).toBe(true);
    expect(chrome.options[0].signal.aborted).toBe(true);
  });

  it("forces a stalled close without holding up a completed report", async () => {
    vi.useFakeTimers();
    const run = runSalvageChromeRender("building the PDF report", async (session) => {
      await session.openPage();
      chrome.browsers[0].close.mockImplementation(never);
      return "pdf";
    });
    const outcome = expect(run).resolves.toBe("pdf");
    await vi.advanceTimersByTimeAsync(2_100);
    await outcome;
    expect(chrome.options[0].signal.aborted).toBe(true);
  });

  it("aborts Chrome even if launch has not returned a browser", async () => {
    vi.useFakeTimers();
    const started = vi.fn();
    const aborted = vi.fn();
    vi.mocked(puppeteer.launch).mockImplementationOnce((options) => new Promise((_resolve, reject) => {
      started();
      options?.signal?.addEventListener("abort", () => {
        aborted();
        reject(options.signal!.reason);
      }, { once: true });
    }));
    const outcome = expect(runSalvageChromeRender("building the PDF report", (session) => session.openPage(), 30))
      .rejects.toThrow("took longer than");
    await vi.advanceTimersByTimeAsync(35);
    await outcome;
    expect(started).toHaveBeenCalledOnce();
    expect(aborted).toHaveBeenCalledOnce();
  });

  it("a render still preparing photos at the deadline never opens Chrome afterwards", async () => {
    let photosReady!: () => void;
    const photos = new Promise<void>((resolve) => { photosReady = resolve; });
    let late: Promise<unknown> | undefined;
    const run = runSalvageChromeRender("building the PDF report", async (session) => {
      await photos;
      late = session.openPage();
      return late;
    }, 20);
    await expect(run).rejects.toThrow("took longer than");
    photosReady();
    await vi.waitFor(() => expect(late).toBeDefined());
    await expect(late).rejects.toThrow("Stopped building the PDF report.");
    expect(chrome.browsers).toHaveLength(0);
  });

  it("names the reason in the report's error: first line only, no links, at most 200 characters", () => {
    expect(salvageRenderFailureReason(new Error("Navigation timeout of 3600000 ms exceeded\n    at LifecycleWatcher"))).toBe("Navigation timeout of 3600000 ms exceeded");
    expect(salvageRenderFailureReason(new Error("Could not load https://bucket.test/photo.jpg?X-Amz-Signature=abc now"))).toBe("Could not load [link] now");
    expect(salvageRenderFailureReason(new Error("x".repeat(500)))).toHaveLength(200);
    expect(salvageRenderFailureReason(undefined)).toBe("unknown error");
  });

  it("a crash while building the Salvage PDF fails the report with that reason", async () => {
    chrome.hang = true;
    const report = generateSalvagePdfFromReport({ language: "en", currency: "CAD", imageUrls: [] });
    await vi.waitFor(() => expect(chrome.browsers[0]?.page.setContent).toHaveBeenCalled());
    chrome.browsers[0].page.emit("error", new Error("Page crashed!"));
    await expect(report).rejects.toThrow("Failed to generate PDF report: Chrome crashed while building the PDF report; the server may be short of memory.");
  });
});

describe("Salvage PDF photo copies", () => {
  it("cancels downloads and stops queuing photos once the render deadline is reached", async () => {
    vi.useFakeTimers();
    const aborted = vi.fn();
    mocks.get.mockImplementation((_url, options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        aborted();
        reject(options.signal.reason);
      }, { once: true });
    }));
    const urls = Array.from({ length: 8 }, (_, index) => `https://fixture.test/${index}.jpg`);
    const outcome = expect(runSalvageChromeRender("building the PDF report", (session) => prepareSalvagePhotos(urls, { signal: session.signal }), 30))
      .rejects.toThrow("took longer than");
    await vi.advanceTimersByTimeAsync(35);
    await outcome;
    expect(mocks.get).toHaveBeenCalledTimes(4);
    expect(aborted).toHaveBeenCalledTimes(4);
    expect(chrome.browsers).toHaveLength(0);
  });

  it("prints photo pages from smaller copies while the cover keeps a full-size clean copy", async () => {
    const original = await sharp({ create: { width: 4032, height: 3024, channels: 3, background: "#8a8a8a" } }).jpeg().toBuffer();
    mocks.get.mockResolvedValue({ data: original });
    const [cover, page] = await prepareSalvagePhotos(["https://fixture.test/1.jpg", "https://fixture.test/2.jpg"], {
      maxDimension: SALVAGE_PDF_PHOTO_MAX, cleanCopyIndexes: [0], cleanCopyMaxDimension: SALVAGE_DOCUMENT_PHOTO_MAX,
    });
    expect([cover!.width, cover!.height]).toEqual([1200, 900]);
    expect((await sharp(cover!.cleanBuffer!).metadata()).width).toBe(1600);
    expect(page!.cleanBuffer).toBeUndefined();
    const [plain] = await prepareSalvagePhotos(["https://fixture.test/3.jpg"]);
    expect([plain!.width, plain!.height]).toEqual([1600, 1200]);
  });
});

/*
  Auctioneer 2.0 takes a returned Salvage Appraisal PDF of at most 25 MB, and a
  report can hold 500 photos (owner, 2026-12-17). Past 50 photos the photo pages
  share what is left of about 22 MB after the cover, CV and appendices.
*/
describe("Salvage PDFs with hundreds of photos stay under Auctioneer's 25 MB", () => {
  const MB = 1024 * 1024;
  const noisy = () => sharp({ create: { width: 1600, height: 1200, channels: 3, noise: { type: "gaussian", mean: 128, sigma: 70 } } }).jpeg({ quality: 92 }).toBuffer();
  const pdfOptions = { maxDimension: SALVAGE_PDF_PHOTO_MAX, cleanCopyMaxDimension: SALVAGE_DOCUMENT_PHOTO_MAX };

  it("gives the photo pages what is left of 22 MB, and never less than 8 MB", () => {
    expect(salvagePdfPhotoBudget()).toBe(19 * MB);
    expect(salvagePdfPhotoBudget(5 * MB)).toBe(14 * MB);
    expect(salvagePdfPhotoBudget(40 * MB)).toBe(8 * MB);
  });

  it("shares the budget across 200 and 500 photos and leaves a 50-photo report as it was", async () => {
    mocks.get.mockResolvedValue({ data: await noisy() });
    const urls = ["https://fixture.test/1.jpg", "https://fixture.test/2.jpg"];
    for (const count of [200, 500]) {
      const prepared = await prepareSalvagePhotos(urls, { ...pdfOptions, reportPhotoCount: count, pagePhotoBudgetBytes: salvagePdfPhotoBudget() });
      for (const photo of prepared) expect(photo.buffer.length * count).toBeLessThanOrEqual(19 * MB);
    }
    const [atFifty] = await prepareSalvagePhotos(urls.slice(0, 1), { ...pdfOptions, reportPhotoCount: 50, pagePhotoBudgetBytes: salvagePdfPhotoBudget() });
    const [unbudgeted] = await prepareSalvagePhotos(urls.slice(0, 1), { ...pdfOptions, reportPhotoCount: 50 });
    expect(atFifty!.buffer.equals(unbudgeted!.buffer)).toBe(true);
    expect(atFifty!.width).toBe(1200);
  }, 60_000);

  it("takes the CV's bytes out of the photo pages' share in the rendered PDF", async () => {
    chrome.hang = true;
    const photo = await noisy();
    const cv = await PDFDocument.create();
    cv.addPage();
    await cv.attach(new Uint8Array(randomBytes(5 * MB)), "padding.bin");
    const cvBytes = Buffer.from(await cv.save({ useObjectStreams: false }));
    expect(cvBytes.length).toBeGreaterThan(5 * MB);
    mocks.get.mockImplementation(async (url: string) => ({ data: url.includes("/cv.pdf") ? cvBytes : photo }));
    const count = 60;
    const report = generateSalvagePdfFromReport({
      language: "en", currency: "CAD", appraiser_profile: { cvUrl: "https://fixture.test/cv.pdf" },
      imageUrls: Array.from({ length: count }, (_, index) => `https://fixture.test/${index + 1}.jpg`),
    });
    await vi.waitFor(() => expect(chrome.browsers[0]?.page.setContent).toHaveBeenCalled(), { timeout: 60_000 });
    const page = chrome.browsers[0].page;
    const html = String(page.setContent.mock.calls[0][0]);
    const keys = [...new Set(html.match(/https:\/\/salvage-photos\.invalid\/\d+\.jpg/g))];
    const sizes = await Promise.all(keys.map((key) => new Promise<number>((resolve) => {
      page.emit("request", { url: () => key, respond: async ({ body }: { body: Buffer }) => resolve(body.length), abort: async () => undefined, continue: async () => undefined });
    })));
    // 60 photo pages plus the cover's clean copies.
    expect(sizes.length).toBeGreaterThanOrEqual(count);
    const pages = [...sizes].sort((a, b) => a - b).slice(0, count);
    for (const size of pages) expect(size * count).toBeLessThanOrEqual(salvagePdfPhotoBudget(cvBytes.length));
    page.emit("error", new Error("Page crashed!"));
    await expect(report).rejects.toThrow("Chrome crashed");
  }, 120_000);
});
