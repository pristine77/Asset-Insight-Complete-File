import sharp from "sharp";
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
import { prepareSalvagePhotos, SALVAGE_DOCUMENT_PHOTO_MAX, SALVAGE_PDF_PHOTO_MAX } from "../src/service/salvageImagePreparation.js";

afterEach(() => { chrome.browsers.length = 0; chrome.options.length = 0; chrome.hang = true; vi.clearAllMocks(); });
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
    await expect(run).rejects.toThrow("Building the PDF report took longer than 1 minute and was stopped.");
    expect(chrome.browsers[0].closed).toBe(true);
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

describe("Salvage PDF with many photos (owner, 2026-12-16: up to 200)", () => {
  const photoWidths = async (html: string) => Promise.all([...html.matchAll(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/g)]
    .map(async ([, data]) => (await sharp(Buffer.from(data!, "base64")).metadata()).width));
  const pageWidths = async (count: number) => {
    chrome.hang = true;
    const original = await sharp({ create: { width: 2400, height: 1800, channels: 3, background: "#7a7a7a" } }).jpeg().toBuffer();
    mocks.get.mockResolvedValue({ data: original });
    const imageUrls = Array.from({ length: count }, (_, index) => `https://fixture.test/${index + 1}.jpg`);
    const report = generateSalvagePdfFromReport({ language: "en", currency: "CAD", imageUrls });
    await vi.waitFor(() => expect(chrome.browsers[0]?.page.setContent).toHaveBeenCalled(), { timeout: 20_000 });
    const widths = await photoWidths(String(chrome.browsers[0].page.setContent.mock.calls[0][0]));
    chrome.browsers[0].page.emit("error", new Error("Page crashed!"));
    await expect(report).rejects.toThrow("Chrome crashed");
    return widths;
  };

  it("keeps 1200 px photo pages up to 50 photos and uses 900 px copies past that, to stay under 25 MB", async () => {
    const fifty = await pageWidths(50);
    expect(fifty.filter((width) => width === 1200)).toHaveLength(50);
    expect(fifty).not.toContain(900);
    chrome.browsers.length = 0;
    const many = await pageWidths(51);
    expect(many.filter((width) => width === 900)).toHaveLength(51);
    expect(many).not.toContain(1200);
  }, 60_000);
});
