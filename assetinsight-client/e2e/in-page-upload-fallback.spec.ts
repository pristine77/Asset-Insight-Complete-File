import { randomBytes } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

/*
  Owner, 2026-12-07 (Colin, contract 94726: 44 lots, 289 photos). Chrome is
  given a real storage limit, as a full disk does: room for the form's own data
  but not the copy of every original a background upload needs. The report
  must still upload, from the page, and arrive whole.
*/
const port = process.env.PLAYWRIGHT_PORT || "3010";
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${port}`;
const PHOTOS = 12;
const PHOTO_BYTES = 512 * 1024;
const QUOTA = 2 * 1024 * 1024;
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfU0AAAAASUVORK5CYII=", "base64");
const photos = () => Array.from({ length: PHOTOS }, (_, index) => ({
  name: `photo-${String(index + 1).padStart(2, "0")}.png`,
  mimeType: "image/png",
  buffer: Buffer.concat([pixel, randomBytes(PHOTO_BYTES)]),
}));
const IN_PAGE = "so the report is uploading from this page";

async function mockBackend(page: Page) {
  const seen = { puts: 0, putBytes: 0, completes: 0, sessionFiles: 0 };
  await page.context().addCookies([
    { name: "cv_access_token", value: "e2e-access-token", url: baseURL },
    { name: "cv_refresh_token", value: "e2e-refresh-token", url: baseURL },
  ]);
  await page.addInitScript(() => {
    window.localStorage.setItem("cv_access_token", "e2e-access-token");
    window.localStorage.setItem("cv_refresh_token", "e2e-refresh-token");
  });
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = path.endsWith("/api/user/me")
      ? { _id: "e2e-user", email: "qa@example.com", username: "QA Tester" }
      : { data: [] };
    await route.fulfill({ json: body, headers: { "access-control-allow-origin": "*" } });
  });
  await page.route("**/api/**/upload-session**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path.endsWith("/upload-session")) {
      const files = route.request().postDataJSON().files as Array<{ fileId: string; type: string }>;
      seen.sessionFiles = files.length;
      data = { data: { sessionId: "fallback-session", jobId: "fallback-job", files: files.map((file) => ({ fileId: file.fileId, uploadUrl: `https://r2.e2e.test/${file.fileId}`, method: "PUT", contentType: file.type })), nextCursor: null } };
    } else if (path.endsWith("/complete")) {
      seen.completes += 1;
      data = { reportId: "fallback-report", jobId: "fallback-job", status: "processing" };
    } else data = { data: { confirmed: true } };
    await route.fulfill({ json: data });
  });
  await page.route("https://r2.e2e.test/**", async (route) => {
    if (route.request().method() === "PUT") {
      seen.puts += 1;
      seen.putBytes += route.request().postDataBuffer()?.length ?? 0;
    }
    await route.fulfill({ status: 200, headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "PUT, OPTIONS" }, body: "" });
  });
  return seen;
}

async function openForm(page: Page, kind: "asset" | "lot-listing") {
  const setup = {
    workItemId: `fallback-${kind}`, cycleKey: `fallback-${kind}-cycle`, clientSubmissionId: `fallback-${kind}-submission`,
    status: "claimed", reportType: kind === "asset" ? "asset" : "lotListing", kind: "unknown",
    contract: { id: "fallback-contract", contractNo: "FALLBACK-94726", customerName: "Storage QA", eventDate: "2026-12-07", location: "QA yard" },
    lots: [],
  };
  await page.addInitScript(({ kind, setup }) => {
    sessionStorage.setItem("cv:report-form-handoff:v1", JSON.stringify({ version: 1, kind, auctioneer: setup }));
  }, { kind, setup });
  await page.goto(`/create/${kind}`);
  await page.getByLabel(/inspection location/i).fill("QA yard, Regina");
  for (const [label, value] of [[/^Client name/, "Storage QA"], [/^Appraisal purpose/, "Auction"], [/^Contract Number/, "FALLBACK-94726"]] as const) {
    const field = page.getByLabel(label);
    if (await field.count() && !(await field.first().inputValue())) await field.first().fill(value);
  }
  const currency = page.getByLabel(/^Currency/);
  if (await currency.count()) await currency.first().selectOption("CAD");
  await page.getByRole("radiogroup").getByText("Bundle", { exact: true }).click();
  await page.getByLabel("Add main photos", { exact: true }).setInputFiles(photos());
}

const usage = (page: Page) => page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
// "Create Lot & Close" hands the upload to the background; "& Continue" never does.
async function createLotAndClose(page: Page) {
  await page.getByRole("button", { name: "Create Lot & Close", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Finished lotting this contract?" }).getByRole("button", { name: "Yes, Create Lot & Close" }).click();
}

for (const kind of ["asset", "lot-listing"] as const) {
  test(`${kind}: a full browser store uploads from the page and the report arrives whole`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    test.setTimeout(90_000);
    const seen = await mockBackend(page);
    const total = PHOTOS * (PHOTO_BYTES + pixel.length);
    // Chrome applies the limit only if it is set before the site stores
    // anything: 2 MB holds the form's own data, not a 6 MB copy of the photos.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Storage.overrideQuotaForOrigin", { origin: baseURL, quotaSize: QUOTA });
    await openForm(page, kind);
    console.log(`[${kind}] browser storage used ${await usage(page)} of ${QUOTA} bytes before submit; photos ${total} bytes`);

    await createLotAndClose(page);
    await expect(page.getByText(IN_PAGE).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText("Submission accepted", { exact: false }).first()).toBeVisible({ timeout: 45_000 });
    await expect(page.getByText("Report needs attention")).toHaveCount(0);
    expect(seen.sessionFiles).toBe(PHOTOS);
    expect(seen.puts).toBe(PHOTOS);
    expect(seen.putBytes).toBe(total);
    expect(seen.completes).toBe(1);
    await page.screenshot({ path: testInfo.outputPath(`${kind}-in-page.png`), fullPage: false });
  });

  test(`${kind}: with room in the browser the upload still hands off to the background`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== "desktop");
    test.setTimeout(90_000);
    const seen = await mockBackend(page);
    await openForm(page, kind);
    await createLotAndClose(page);
    await expect(page.getByText("Report saved on this browser", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(IN_PAGE)).toHaveCount(0);
    await expect.poll(() => seen.completes, { timeout: 45_000 }).toBe(1);
    expect(seen.puts).toBe(PHOTOS);
  });
}
