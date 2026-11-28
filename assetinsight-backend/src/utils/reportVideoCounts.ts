/** Count saved clip references without returning media URLs or reading any files. */
export function countDistinctVideoUrls(groups: readonly unknown[]): number {
  const clips = new Set<string>();
  for (const urls of groups) {
    if (!Array.isArray(urls)) continue;
    for (const value of urls) {
      const url = typeof value === "string" ? value.trim() : "";
      if (url) clips.add(url);
    }
  }
  return clips.size;
}
