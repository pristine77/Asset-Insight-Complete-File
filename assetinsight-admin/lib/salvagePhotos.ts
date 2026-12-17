/** Display-only projection. Preserve repeated URLs and missing slots so evidence numbers stay stable. */
export type SalvagePhoto = { number: number; unit: number; url: string | null };

function originalUrl(entry: unknown): string | null {
  const value = entry && typeof entry === "object" && "url" in entry ? entry.url : entry;
  if (typeof value !== "string") return null;
  const url = value.trim();
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const { username, password } = new URL(url);
    return username || password ? null : url;
  } catch {
    return null;
  }
}

export function salvagePhotos(
  data: Record<string, unknown>,
  meta: { label: string; value: string }[],
  hasEnrichment: boolean,
): SalvagePhoto[] {
  if (!hasEnrichment && !meta.some(field => field.label === "Report Type" && field.value === "Salvage")) return [];
  const photos: SalvagePhoto[] = [];
  const add = (unit: number, images: unknown) => {
    if (!Array.isArray(images)) return;
    for (const image of images) photos.push({ unit, number: photos.length + 1, url: originalUrl(image) });
  };
  add(1, data.image_urls);
  if (Array.isArray(data.additional_unit_photos)) {
    data.additional_unit_photos.forEach((group, index) => {
      if (!group || typeof group !== "object") return;
      const unit = Number(group.unit);
      add(Number.isSafeInteger(unit) && unit > 1 ? unit : index + 2, group.image_urls);
    });
  }
  return photos;
}

export function salvagePhotoPage(photos: SalvagePhoto[], page: number) {
  const pageSize = 12;
  const pages = Math.max(1, Math.ceil(photos.length / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const offset = (current - 1) * pageSize;
  return { current, pages, items: photos.slice(offset, offset + pageSize) };
}
