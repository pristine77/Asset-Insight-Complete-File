import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shrinkSalvagePhoto, shrinkSalvagePhotos } from "./salvagePhotoShrink";

/*
  Owner, 2026-12-16: Salvage takes 200 photos, each sent at about the camera's
  200 KB. jsdom cannot decode or draw images, so the browser's bitmap and canvas
  are stood in for: a drawn copy's size follows its pixel count and quality.
*/
type Drawn = { width: number; height: number; quality: number };
const drawn: Drawn[] = [];
let bytesPerPixel = 0.05;
const realCreateElement = document.createElement.bind(document);

beforeEach(() => {
  drawn.length = 0;
  bytesPerPixel = 0.05;
  vi.stubGlobal("createImageBitmap", vi.fn(async (file: File) => {
    if (file.name.startsWith("broken")) throw new Error("The source image could not be decoded.");
    const [width, height] = file.name.startsWith("portrait") ? [3000, 4000] : file.name.startsWith("small") ? [1000, 750] : [4000, 3000];
    return { width, height, close: vi.fn() };
  }));
  vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    if (tag !== "canvas") return realCreateElement(tag);
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ fillStyle: "", fillRect: vi.fn(), drawImage: vi.fn() }),
      toBlob: (done: (blob: Blob | null) => void, _type: string, quality: number) => {
        drawn.push({ width: canvas.width, height: canvas.height, quality });
        done(new Blob([new Uint8Array(Math.round(canvas.width * canvas.height * bytesPerPixel * quality))], { type: "image/jpeg" }));
      },
    };
    return canvas as unknown as HTMLCanvasElement;
  }) as typeof document.createElement);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const photo = (name: string, bytes = 3_000_000, type = "image/jpeg") => new File([new Uint8Array(bytes)], name, { type });

describe("Salvage photos sent at about 200 KB", () => {
  it("redraws a full-size photo upright at 2400 px on its longest side as a JPEG", async () => {
    const result = await shrinkSalvagePhoto(photo("IMG_2001.HEIC", 3_000_000, "image/heic"));
    expect(drawn).toEqual([{ width: 2400, height: 1800, quality: 0.7 }]);
    expect(createImageBitmap).toHaveBeenCalledWith(expect.any(File), { imageOrientation: "from-image" });
    expect(result).toMatchObject({ name: "IMG_2001.jpg", type: "image/jpeg" });
    expect(result.size).toBeLessThanOrEqual(300 * 1024);
    await shrinkSalvagePhoto(photo("portrait.jpg"));
    expect(drawn.at(-1)).toEqual({ width: 1800, height: 2400, quality: 0.7 });
  });

  it("draws it again smaller when the first copy is still over 300 KB", async () => {
    bytesPerPixel = 0.2;
    const result = await shrinkSalvagePhoto(photo("busy.jpg"));
    expect(drawn).toEqual([{ width: 2400, height: 1800, quality: 0.7 }, { width: 1800, height: 1350, quality: 0.6 }]);
    expect(result.size).toBe(Math.round(1800 * 1350 * 0.2 * 0.6));
  });

  it("keeps small JPEGs, unreadable files and anything a copy would only make bigger", async () => {
    const small = photo("tiny.jpg", 120_000);
    expect(await shrinkSalvagePhoto(small)).toBe(small);
    const broken = photo("broken.jpg");
    expect(await shrinkSalvagePhoto(broken)).toBe(broken);
    const png = photo("small-chart.png", 20_000, "image/png");
    expect(await shrinkSalvagePhoto(png)).toBe(png);
    expect(drawn).toEqual([{ width: 1000, height: 750, quality: 0.7 }]);
  });

  it("keeps the photos in their order and counts each one done", async () => {
    const progress: number[] = [];
    const files = Array.from({ length: 5 }, (_, index) => photo(`p${index}.jpg`));
    const result = await shrinkSalvagePhotos(files, (done, total) => progress.push(done * 10 + total));
    expect(result.map((file) => file.name)).toEqual(["p0.jpg", "p1.jpg", "p2.jpg", "p3.jpg", "p4.jpg"]);
    expect(progress).toEqual([15, 25, 35, 45, 55]);
  });
});
