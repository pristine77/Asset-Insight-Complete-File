import puppeteer, { type Browser, type Page } from "puppeteer";
import { configurePuppeteerPageTimeouts } from "./puppeteerTimeout.js";

/**
 * Chrome for Salvage documents (94687, 2026-12-11: the PDF sat at "Creating PDF
 * report" for hours on the server and failed with only "Failed to generate PDF
 * report.", while the same report built locally in 8 seconds). A render now
 * stops as soon as its Chrome crashes or closes, and at a deadline, instead of
 * waiting out Puppeteer's one-hour step limit on every try, and the reason
 * reaches the report's error. Chrome keeps its shared memory in /tmp rather
 * than the server's small /dev/shm.
 */
export const SALVAGE_CHROME_ARGS = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"];

function positiveMs(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** The longest one Salvage document render may take, photo preparation included. */
export const SALVAGE_RENDER_DEADLINE_MS = positiveMs(process.env.SALVAGE_RENDER_DEADLINE_MS, 15 * 60 * 1000);

/** A render stopped for a reason the appraiser can read. */
export class SalvageRenderError extends Error {}

export type SalvageChromeSession = { openPage(): Promise<Page> };

/**
 * Run one Salvage render. `render` opens its Chrome page through the session;
 * the run fails at once if that Chrome crashes or disconnects, or when the
 * deadline passes, and every Chrome it opened is closed either way.
 */
export async function runSalvageChromeRender<T>(
  what: string,
  render: (chrome: SalvageChromeSession) => Promise<T>,
  deadlineMs = SALVAGE_RENDER_DEADLINE_MS,
): Promise<T> {
  let finished = false;
  let fail: (error: Error) => void = () => undefined;
  const failed = new Promise<never>((_resolve, reject) => {
    fail = (error) => { if (!finished) reject(error); };
  });
  failed.catch(() => undefined);
  const browsers: Browser[] = [];
  const minutes = Math.max(1, Math.round(deadlineMs / 60000));
  const timer = setTimeout(() => fail(new SalvageRenderError(
    `${what.charAt(0).toUpperCase()}${what.slice(1)} took longer than ${minutes === 1 ? "1 minute" : `${minutes} minutes`} and was stopped.`)), deadlineMs);
  const lost = (event: string) => new SalvageRenderError(`Chrome ${event} while ${what}; the server may be short of memory.`);
  const stopped = () => new SalvageRenderError(`Stopped ${what}.`);
  const chrome: SalvageChromeSession = {
    async openPage() {
      if (finished) throw stopped();
      const browser = await puppeteer.launch({ args: SALVAGE_CHROME_ARGS, timeout: 120000 });
      if (finished) {
        await browser.close().catch(() => undefined);
        throw stopped();
      }
      browsers.push(browser);
      browser.on("disconnected", () => fail(lost("closed unexpectedly")));
      const page = await browser.newPage();
      page.on("error", () => fail(lost("crashed")));
      configurePuppeteerPageTimeouts(page);
      return page;
    },
  };
  const running = render(chrome);
  // Once the run has failed, the abandoned render's own rejection is expected.
  running.catch(() => undefined);
  try {
    return await Promise.race([running, failed]);
  } finally {
    finished = true;
    clearTimeout(timer);
    await Promise.all(browsers.map((browser) => browser.close().catch(() => undefined)));
  }
}

/** Why a render failed, for the report's error: its first line, without links, at most 200 characters. */
export function salvageRenderFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const line = message.split("\n")[0]!.replace(/\b(?:https?|data):\S+/gi, "[link]").replace(/\s+/g, " ").trim();
  return (line.length > 200 ? `${line.slice(0, 197)}...` : line) || "unknown error";
}
