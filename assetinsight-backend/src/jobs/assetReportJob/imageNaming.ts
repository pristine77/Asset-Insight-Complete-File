import { createLotPhotoResolver, deletedLotPhotoUrls } from "../../utils/lotPhotoOrder.js";

function sanitizeTitleForFilename(value: unknown): string {
  const text = String(value || "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");

  if (!text) {
    return "";
  }

  return text.slice(0, 120).trim();
}

function getLotTitleBase(lot: any, lotIndex: number): string {
  const candidates = [
    lot?.title,
    lot?.asset_title,
    lot?.lot_title,
    lot?.name,
  ];

  for (const candidate of candidates) {
    const sanitized = sanitizeTitleForFilename(candidate);
    if (sanitized) {
      return sanitized;
    }
  }

  const fallbackLotNumber =
    lot?.lot_number != null && String(lot.lot_number).trim() !== ""
      ? String(lot.lot_number).trim()
      : String(lotIndex + 1);

  return `Lot ${fallbackLotNumber}`;
}

function getLotNumberSuffix(lot: any, lotIndex: number): string {
  const rawLotNumber =
    lot?.lot_number != null && String(lot.lot_number).trim() !== ""
      ? String(lot.lot_number).trim()
      : String(lotIndex + 1);
  const sanitizedLotNumber = sanitizeTitleForFilename(rawLotNumber);
  return sanitizedLotNumber ? `Lot #${sanitizedLotNumber}` : "";
}

function appendLotNumberToTitle(baseTitle: string, lot: any, lotIndex: number): string {
  const lotSuffix = getLotNumberSuffix(lot, lotIndex);
  if (!lotSuffix) return baseTitle;

  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const normalizedTitle = normalize(baseTitle);
  const normalizedSuffix = normalize(lotSuffix);
  if (normalizedTitle.includes(normalizedSuffix)) {
    return baseTitle;
  }

  return `${baseTitle} - ${lotSuffix}`;
}

function getUniqueLotTitleBase(
  lot: any,
  lotIndex: number,
  titleUsage: Map<string, number>
): string {
  const baseTitle = appendLotNumberToTitle(getLotTitleBase(lot, lotIndex), lot, lotIndex);
  const currentCount = titleUsage.get(baseTitle) || 0;
  titleUsage.set(baseTitle, currentCount + 1);
  return currentCount === 0 ? baseTitle : `${baseTitle} - ${currentCount + 1}`;
}

const orderWidth = (lastPosition: number) => Math.max(3, String(lastPosition).length);
const padOrder = (value: number, width: number) => String(value).padStart(width, "0");

const toImageIndexArray = (value: unknown): number[] =>
  Array.isArray(value)
    ? value
        .filter((entry) => typeof entry === "number" || (typeof entry === "string" && entry.trim() !== ""))
        .map((entry) => Number(entry))
        .filter((entry) => Number.isInteger(entry) && entry >= 0)
    : [];

const toDeletedIndexSet = (value: unknown): Set<number> =>
  new Set(toImageIndexArray(value));

function buildSortSafeImageName(
  lotTitleBase: string,
  lotIndex: number,
  photoIndex: number,
  lotWidth: number,
  photoWidth: number,
): string {
  return `Lot-${padOrder(lotIndex + 1, lotWidth)}_Photo-${padOrder(photoIndex, photoWidth)}_${lotTitleBase}.jpg`;
}

function inferVideoExtension(url: string): string {
  try {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\.([a-z0-9]{2,5})$/i);
    const extension = match?.[1]?.toLowerCase();
    if (extension && ["mp4", "mov", "m4v", "webm", "avi", "mkv"].includes(extension)) {
      return extension;
    }
  } catch {
    // Legacy records may contain non-URL paths. Fall through to a safe default.
  }
  return "mp4";
}

function buildSortSafeVideoName(
  lotTitleBase: string,
  lotIndex: number,
  videoIndex: number,
  url: string,
  lotWidth: number,
  videoWidth: number,
): string {
  return `Lot-${padOrder(lotIndex + 1, lotWidth)}_Video-${padOrder(videoIndex, videoWidth)}_${lotTitleBase}.${inferVideoExtension(url)}`;
}

export type OrderedLotImageZipEntry = {
  url: string;
  filename: string;
  lotIndex: number;
  photoIndex: number;
  globalIndex?: number;
};

export type OrderedLotVideoZipEntry = {
  url: string;
  filename: string;
  lotIndex: number;
  videoIndex: number;
};

function collectUniqueVideoUrls(values: unknown, seen: Set<string>): string[] {
  const urls: string[] = [];
  for (const value of Array.isArray(values) ? values : []) {
    const url = typeof value === "string" ? value.trim() : "";
    if (!url || seen.has(url)) continue;
    seen.add(url);
    urls.push(url);
  }
  return urls;
}

/**
 * Videos stay outside image indexes because they are never analyzed or
 * watermarked. Their saved per-lot arrays are authoritative, with the report
 * manifest used only as a legacy/unassigned fallback.
 */
export function buildOrderedLotVideoZipEntries(
  lots: any[],
  allVideoUrls: string[]
): OrderedLotVideoZipEntry[] {
  const titleUsage = new Map<string, number>();
  const seenUrls = new Set<string>();
  const safeLots = Array.isArray(lots) ? lots : [];
  const groups = safeLots.map((lot) => collectUniqueVideoUrls(lot?.video_urls, seenUrls));
  const unassigned = collectUniqueVideoUrls(allVideoUrls, seenUrls);
  const lotWidth = orderWidth(safeLots.length + Number(unassigned.length > 0));
  const entries = groups.flatMap((urls, lotIndex): OrderedLotVideoZipEntry[] => {
    const lot = safeLots[lotIndex];
    const lotTitleBase = getUniqueLotTitleBase(lot, lotIndex, titleUsage);
    const videoWidth = orderWidth(urls.length);
    return urls.map((url, index) => ({
      url,
      filename: buildSortSafeVideoName(lotTitleBase, lotIndex, index + 1, url, lotWidth, videoWidth),
      lotIndex,
      videoIndex: index + 1,
    }));
  });
  const unassignedWidth = orderWidth(unassigned.length);
  unassigned.forEach((url, index) => {
    entries.push({
      url,
      filename: buildSortSafeVideoName("Unassigned-Video", safeLots.length, index + 1, url, lotWidth, unassignedWidth),
      lotIndex: safeLots.length,
      videoIndex: index + 1,
    });
  });

  return entries;
}

export function buildOrderedLotImageZipEntries(
  lots: any[],
  allImageUrls: string[],
  deletedImageIndexes?: unknown,
  deletedImageUrls?: unknown
): OrderedLotImageZipEntry[] {
  const titleUsage = new Map<string, number>();
  const deletedIndexes = toDeletedIndexSet(deletedImageIndexes);
  const seen = new Set<string>();
  const safeLots = Array.isArray(lots) ? lots : [];
  const safeImageUrls = Array.isArray(allImageUrls) ? allImageUrls : [];

  const deletedUrls = new Set<string>(Array.isArray(deletedImageUrls)
    ? deletedImageUrls.filter((url): url is string => typeof url === "string").map((url) => url.trim()) : []);
  const resolvePhotos = createLotPhotoResolver(safeImageUrls, deletedImageIndexes, deletedImageUrls);
  // A locally deleted photo must not reappear as an unassigned ZIP entry.
  // Explicit references from another lot remain valid and resolve independently.
  safeLots.forEach((lot) => deletedLotPhotoUrls(lot, safeImageUrls).forEach((url) => deletedUrls.add(url)));

  const groups = safeLots.map((lot) => {
    const photos = resolvePhotos(lot);
    for (const photo of photos) seen.add(photo.url);
    return photos;
  });

  if (seen.size > 0) {
    const unassigned: Array<{ url: string; globalIndex: number }> = [];
    for (let globalIndex = 0; globalIndex < safeImageUrls.length; globalIndex++) {
      const url = safeImageUrls[globalIndex];
      if (typeof url !== "string" || !url.trim() || deletedIndexes.has(globalIndex)) {
        continue;
      }
      const normalizedUrl = url.trim();
      if (seen.has(normalizedUrl) || deletedUrls.has(normalizedUrl)) {
        continue;
      }
      seen.add(normalizedUrl);
      unassigned.push({ url: normalizedUrl, globalIndex });
    }
    const lotWidth = orderWidth(safeLots.length + Number(unassigned.length > 0));
    const entries = groups.flatMap((photos, lotIndex): OrderedLotImageZipEntry[] => {
      const lotTitleBase = getUniqueLotTitleBase(safeLots[lotIndex], lotIndex, titleUsage);
      const photoWidth = orderWidth(photos.length);
      return photos.map((photo, index) => ({
        ...photo,
        filename: buildSortSafeImageName(lotTitleBase, lotIndex, index + 1, lotWidth, photoWidth),
        lotIndex,
        photoIndex: index + 1,
      }));
    });
    const unassignedWidth = orderWidth(unassigned.length);
    unassigned.forEach((photo, index) => {
      entries.push({
        ...photo,
        filename: buildSortSafeImageName("Unassigned-Image", safeLots.length, index + 1, lotWidth, unassignedWidth),
        lotIndex: safeLots.length,
        photoIndex: index + 1,
      });
    });
    return entries;
  }

  const photoWidth = orderWidth(safeImageUrls.length);
  return safeImageUrls
    .map((url, index) => ({ url, index }))
    .filter(({ url, index }) => typeof url === "string" && url.trim() && !deletedIndexes.has(index) && !deletedUrls.has(url.trim()))
    .map(({ url, index }) => ({
      url: url.trim(),
      filename: buildSortSafeImageName("Image", 0, index + 1, 3, photoWidth),
      lotIndex: 0,
      photoIndex: index + 1,
      globalIndex: index,
    }));
}

export function buildLotImageNameMaps(
  lots: any[],
  allImageUrls: string[]
): {
  urlRenameMap: Record<string, string>;
  imageIndexNames: Map<number, string>;
} {
  const urlRenameMap: Record<string, string> = {};
  const imageIndexNames = new Map<number, string>();

  for (const entry of buildOrderedLotImageZipEntries(lots, allImageUrls)) {
    urlRenameMap[entry.url] = entry.filename;
    if (typeof entry.globalIndex === "number" && !imageIndexNames.has(entry.globalIndex)) {
      imageIndexNames.set(entry.globalIndex, entry.filename);
    }
  }

  return { urlRenameMap, imageIndexNames };
}
