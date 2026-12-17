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
const CHROME_CLOSE_TIMEOUT_MS = 2_000;

function positiveMs(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** The longest one Salvage document render may take, photo preparation included. */
export const SALVAGE_RENDER_DEADLINE_MS = positiveMs(process.env.SALVAGE_RENDER_DEADLINE_MS, 15 * 60 * 1000);

/** A render stopped for a reason the appraiser can read. */
export class SalvageRenderError extends Error {}

export type SalvageChromeSession = { signal: AbortSignal; openPage(): Promise<Page> };

async function closeSalvageBrowser(browser: Browser, controller: AbortController): Promise<void> {
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      browser.close(),
      new Promise<void>((resolve) => {
        closeTimer = setTimeout(() => {
          // The launch signal lets Puppeteer kill its own Chrome process tree.
          controller.abort();
          resolve();
        }, CHROME_CLOSE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    controller.abort();
  } finally {
    clearTimeout(closeTimer);
  }
}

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
  const controller = new AbortController();
  let finished = false;
  let fail: (error: Error) => void = () => undefined;
  const failed = new Promise<never>((_resolve, reject) => {
    fail = (error) => {
      if (finished || controller.signal.aborted) return;
      reject(error);
      controller.abort(error);
    };
  });
  const browsers: Browser[] = [];
  const [amount, unit] = deadlineMs >= 60_000 && deadlineMs % 60_000 === 0
    ? [deadlineMs / 60_000, "minute"] : [Math.max(1, Math.ceil(deadlineMs / 1_000)), "second"];
  const timer = setTimeout(() => fail(new SalvageRenderError(
    `${what.charAt(0).toUpperCase()}${what.slice(1)} took longer than ${amount} ${unit}${amount === 1 ? "" : "s"} and was stopped.`)), deadlineMs);
  const lost = (event: string) => new SalvageRenderError(`Chrome ${event} while ${what}; the server may be short of memory.`);
  const stopped = () => new SalvageRenderError(`Stopped ${what}.`);
  const chrome: SalvageChromeSession = {
    signal: controller.signal,
    async openPage() {
      if (finished) throw stopped();
      controller.signal.throwIfAborted();
      const browser = await puppeteer.launch({ args: SALVAGE_CHROME_ARGS, timeout: 120_000, signal: controller.signal });
      if (finished || controller.signal.aborted) {
        await closeSalvageBrowser(browser, controller);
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
  // The race observes any late rejection, including a synchronous render failure.
  const running = Promise.resolve().then(() => render(chrome));
  try {
    return await Promise.race([running, failed]);
  } catch (error) {
    finished = true;
    controller.abort(error);
    throw error;
  } finally {
    finished = true;
    clearTimeout(timer);
    await Promise.all(browsers.map((browser) => closeSalvageBrowser(browser, controller)));
  }
}

/** Why a render failed, for the report's error: its first line, without links, at most 200 characters. */
export function salvageRenderFailureReason(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const line = message.split("\n")[0]!.replace(/\b(?:https?|data):\S+/gi, "[link]").replace(/\s+/g, " ").trim();
  return (line.length > 200 ? `${line.slice(0, 197)}...` : line) || "unknown error";
}
