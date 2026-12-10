import * as FileSystem from 'expo-file-system/legacy';

/** Total size of local files in bytes, or undefined when any size cannot be read. */
export async function totalFileBytes(uris: string[]): Promise<number | undefined> {
  try {
    const infos = await Promise.all(uris.map((uri) => FileSystem.getInfoAsync(uri)));
    let total = 0;
    for (const info of infos) {
      const size = info.exists ? (info as { size?: unknown }).size : undefined;
      if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return undefined;
      total += size;
    }
    return total;
  } catch {
    return undefined;
  }
}
