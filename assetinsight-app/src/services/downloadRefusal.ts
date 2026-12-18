import * as FileSystem from 'expo-file-system/legacy';
import { serverReason } from './serverReason';

/*
   WHY A DOWNLOAD WAS REFUSED (owner 2026-12-18, "can all error speak clear
   reason?"). A file download writes the server's reply to disk whatever its
   status, so a refusal's JSON ("This report's files are not ready yet.")
   sat in a file nobody read while the screen said only "Server returned
   status 409". This reads that reply, removes the file, and returns an error
   that says why, or the status when the server gave no readable reason.
*/
export async function downloadRefusal(result: { status: number; uri?: string | null }): Promise<Error> {
  let reason: string | undefined;
  if (result.uri) {
    try {
      const info: any = await FileSystem.getInfoAsync(result.uri);
      if (info?.exists && typeof info.size === 'number' && info.size <= 64_000) {
        const text = await FileSystem.readAsStringAsync(result.uri);
        reason = serverReason({ response: { data: JSON.parse(text) } });
      }
    } catch {
      // Not a JSON reply: the status is all there is.
    }
    await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => undefined);
  }
  return new Error(reason || `The file could not be downloaded (server status ${result.status}). Try again in a moment.`);
}
