import { createHash } from "node:crypto";
import { expect, type Page } from "@playwright/test";

// Synthetic bucket only. Verify the original bytes and signed headers at the
// storage endpoint, and a JSON manifest and receipt at the application API.
export async function mockSalvageUploads(
  page: Page,
  photo: Buffer,
  accept: (names: string[]) => Promise<{ reportId: string; jobId: string }>,
) {
  const sessionId = "b".repeat(64);
  const storage = "https://synthetic.r2.cloudflarestorage.com";
  const digest = createHash("sha256").update(photo).digest();
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
  const uploaded = new Set<string>();
  let files: { fileId: string; name: string; type: string; size: number; sha256: string }[] = [];
  await page.route(`${storage}/**`, async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const id = new URL(request.url()).pathname.slice(1);
    expect(request.method()).toBe("PUT");
    expect(request.headers()["if-none-match"]).toBe("*");
    expect(request.headers()["x-amz-checksum-sha256"]).toBe(digest.toString("base64"));
    expect(request.headers().authorization).toBeUndefined();
    expect(request.postDataBuffer()).toEqual(photo);
    expect(uploaded.has(id)).toBe(false);
    uploaded.add(id);
    await route.fulfill({ status: 200, headers: cors });
  });
  await page.route("**/api/salvage/upload-session**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const path = new URL(request.url()).pathname;
    expect(request.method()).toBe("POST");
    if (path.endsWith("/upload-session")) {
      const payload = request.postDataJSON();
      expect(payload.details.client_submission_id).toBeTruthy();
      files = payload.files;
      expect(files.every((f) => f.sha256 === digest.toString("hex") && f.type === "image/png" && f.size === photo.length)).toBe(true);
      const targets = files.map(({ fileId, type }) => ({
        fileId, uploadUrl: `${storage}/${fileId}`, method: "PUT", contentType: type,
        headers: { "Content-Type": type, "If-None-Match": "*", "x-amz-checksum-sha256": digest.toString("base64") },
      }));
      return route.fulfill({ headers: cors, json: { data: { sessionId, files: targets } } });
    }
    expect(path).toBe(`/api/salvage/upload-session/${sessionId}/complete`);
    expect(request.postDataJSON()).toEqual({});
    expect(uploaded.size).toBe(files.length);
    expect(files.every((file) => uploaded.has(file.fileId))).toBe(true);
    const receipt = await accept(files.map((f) => f.name));
    return route.fulfill({ status: 202, headers: cors, json: { ...receipt, accepted: true, phase: "processing" } });
  });
}
