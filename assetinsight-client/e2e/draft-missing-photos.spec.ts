import { expect, test, type Page } from "@playwright/test";

/*
  Owner, 2026-12-08 (Colin, contract 94726: 44 lots, 289 photos). His Asset
  draft listed every photo, but only the first 20 had reached storage, and
  every open stopped at "Lot 2, photo 10 … missing from storage". In real
  Chromium: the draft opens to a list of the missing photos, the ones chosen
  again go back in their lots, and it opens without the one still missing.
*/
const port = process.env.PLAYWRIGHT_PORT || "3010";
const baseURL = process.env.PLAYWRIGHT_BASE_URL || `http://127.0.0.1:${port}`;
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfU0AAAAASUVORK5CYII=", "base64");
const photoBytes = (index: number) => Buffer.concat([pixel, Buffer.alloc(64 + index, index)]);

// Lot 1: two photos in storage. Lot 2: one in storage, two never uploaded.
// Lot 3: one never uploaded.
const PHOTOS = [
  { id: "p1", lot: "lot-1", index: 0, name: "20261117_100401.jpg", stored: true },
  { id: "p2", lot: "lot-1", index: 1, name: "20261117_100405.jpg", stored: true },
  { id: "p3", lot: "lot-2", index: 0, name: "20261117_100459.jpg", stored: true },
  { id: "p4", lot: "lot-2", index: 1, name: "20261117_100502.jpg", stored: false },
  { id: "p5", lot: "lot-2", index: 2, name: "20261117_100511.jpg", stored: false },
  { id: "p6", lot: "lot-3", index: 0, name: "20261117_101233.jpg", stored: false },
].map((photo, order) => ({ ...photo, bytes: photoBytes(order) }));

const draft = {
  _id: "draft-94726",
  user: "e2e-user",
  clientDraftId: "draft-94726-client",
  type: "asset",
  storageMode: "r2_media",
  revision: 3,
  contractNo: "94726",
  formData: { clientName: "Laurel St Onge", contractNo: "94726", location: "QA yard, Regina", currency: "CAD", appraisalPurpose: "Auction" },
  lots: ["1", "2", "3"].map((lotNumber) => ({ id: `lot-${lotNumber}`, lotNumber, mode: "bundle", coverIndex: 0, description: `Lot ${lotNumber}` })),
  media: PHOTOS.map((photo, order) => ({
    clientFileId: photo.id, localKey: photo.id, mediaId: photo.id, lotId: photo.lot, slot: "main", index: photo.index,
    originalOrder: order, captureOrder: photo.index, name: photo.name, mimeType: "image/jpeg", size: photo.bytes.length,
    lastModified: 1763380000000 + order, ...(photo.stored ? { uploadedAt: "2026-12-07T21:19:00.000Z", url: `https://r2.e2e.test/${photo.id}` } : {}),
  })),
  createdAt: "2026-12-07T21:19:00.000Z",
  updatedAt: "2026-12-07T21:19:00.000Z",
};

async function mockBackend(page: Page) {
  const seen = { contentReads: [] as string[], draftSaves: 0 };
  await page.context().addCookies([
    { name: "cv_access_token", value: "e2e-access-token", url: baseURL },
    { name: "cv_refresh_token", value: "e2e-refresh-token", url: baseURL },
  ]);
  await page.addInitScript((resumeDraft) => {
    window.localStorage.setItem("cv_access_token", "e2e-access-token");
    window.localStorage.setItem("cv_refresh_token", "e2e-refresh-token");
    window.sessionStorage.setItem("cv:report-form-handoff:v1", JSON.stringify({ version: 1, kind: "asset", resumeDraft }));
  }, draft);
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const body = path.endsWith("/api/user/me")
      ? { _id: "e2e-user", email: "qa@example.com", username: "QA Tester" }
      : { data: [] };
    await route.fulfill({ json: body, headers: { "access-control-allow-origin": "*" } });
  });
  await page.route("**/api/report-drafts**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== "GET") {
      seen.draftSaves += 1;
      await route.fulfill({ status: 503, json: { message: "Not in this test" } });
      return;
    }
    const content = path.match(/\/media\/([^/]+)\/content$/);
    if (content) {
      const photo = PHOTOS.find((item) => item.id === decodeURIComponent(content[1]));
      seen.contentReads.push(photo?.id || "?");
      if (!photo?.stored) {
        await route.fulfill({ status: 409, json: { code: "DRAFT_MEDIA_MISSING", message: "This original is missing from storage." } });
        return;
      }
      await route.fulfill({ status: 200, body: photo.bytes, headers: { "content-type": "image/jpeg" } });
      return;
    }
    await route.fulfill({ json: { data: path.endsWith(`/report-drafts/${draft._id}`) ? draft : [] } });
  });
  return seen;
}

test("a draft with photos that never finished uploading opens with the ones chosen again", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop");
  test.setTimeout(90_000);
  const seen = await mockBackend(page);
  await page.goto("/create/asset");

  const panel = page.getByRole("status").filter({ hasText: "never finished uploading" });
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText("3 of 6 photos were never uploaded");
  await expect(panel).toContainText("0 of 3 found");
  await expect(page.getByText("Draft needs attention")).toHaveCount(0);
  await page.getByText("Still missing (3)").click();
  await expect(panel).toContainText("Lot 2: photo 2 (20261117_100502.jpg), photo 3 (20261117_100511.jpg)");
  await expect(panel).toContainText("Lot 3: photo 1 (20261117_101233.jpg)");
  await expect(page.getByRole("button", { name: "Create report" })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("missing-photos-panel.png") });

  // Colin chooses a folder's photos again: two of the missing and one other.
  await page.getByLabel("Choose the missing photos").setInputFiles([
    { name: "20261117_100502.jpg", mimeType: "image/jpeg", buffer: PHOTOS[3].bytes },
    { name: "20261117_100511.jpg", mimeType: "image/jpeg", buffer: PHOTOS[4].bytes },
    { name: "20261117_090000.jpg", mimeType: "image/jpeg", buffer: photoBytes(40) },
  ]);
  await expect(panel).toContainText("2 of 3 found");
  await expect(panel).toContainText("Still missing (1)");
  await page.screenshot({ path: testInfo.outputPath("missing-photos-found.png") });

  const readsBeforeOpen = seen.contentReads.length;
  await page.getByRole("button", { name: "Open draft without 1 photo" }).click();
  const leftOut = page.getByText(/Opened without 1 photo that never finished uploading: Lot 3 photo 1 \(20261117_101233\.jpg\)/);
  await expect(leftOut).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Create report" })).toBeEnabled();
  // The three already loaded are not downloaded again; the three missing are asked once more.
  expect(seen.contentReads.slice(readsBeforeOpen).sort()).toEqual(["p4", "p5", "p6"]);
  expect(seen.draftSaves).toBe(0);
  await leftOut.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("missing-photos-opened.png") });
});
