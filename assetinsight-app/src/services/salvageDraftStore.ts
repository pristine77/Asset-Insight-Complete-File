/*
  UNFINISHED SALVAGE FORMS (owner 2026-12-23)

  "It won't let us save the info without pictures." The Salvage form used to
  live only on screen: closing it lost the claim details, and it could only be
  uploaded with photos. It is now kept on this phone while it is filled in, and
  opens again from Drafts, or from the same Appraisal in Incoming.

  Each form has its own folder, one per signed-in account:

    salvage_drafts/<account>/<draft>/draft.json   what was typed, and the photo list
    salvage_drafts/<account>/<draft>/photos/      photos chosen from the gallery picker

  The picker hands over copies in the app's cache, which Android may clear, so
  they are moved into the folder. Camera photos already have a permanent home
  and are only listed. Nothing here is uploaded.
*/
import * as FileSystem from 'expo-file-system/legacy';
import { loadNativeAuctionCamera } from '../components/camera/nativeAuctionCameraModule';
import type { SalvageAssessmentInputs } from '../types/salvageAssessment';
import type { AuctioneerSalvageSetup } from './auctioneerService';
import { durableMediaOwnership } from './localMediaStore';
import OfflineCaptureStore from './offlineCaptureStore';
import type { SalvagePhoto } from './salvageService';

export interface SalvageDraftForm {
  reportDate: string;
  fileNumber: string;
  dateReceived: string;
  claimNumber: string;
  policyNumber: string;
  appraiserName: string;
  appraiserPhone: string;
  appraiserEmail: string;
  adjusterName: string;
  insuredName: string;
  companyName: string;
  companyAddress: string;
  appraiserComments: string;
  nextReportDue: string;
  language: 'en' | 'fr' | 'es';
  assessmentInputs: Partial<SalvageAssessmentInputs>;
}

export interface SalvageDraft {
  id: string;
  savedAt: string;
  form: SalvageDraftForm;
  /** One list per unit, unit 1 first. */
  photos: SalvagePhoto[][];
  stolen: boolean[];
  /** The id of an upload the server never confirmed, so trying again makes no second report. */
  submissionId: string | null;
  /** The Incoming Appraisal this form is for, so it also opens from Drafts without a connection. */
  auctioneer?: AuctioneerSalvageSetup;
}

/** A saved form as it opens: photos no longer on this phone are left out and counted. */
export type OpenedSalvageDraft = SalvageDraft & { missingPhotos: number };

const FOLDER = 'salvage_drafts/';
const CHECKED_AT_ONCE = 10;
const safeName = (value: string) => value.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 80);

function accountFolder(owner = OfflineCaptureStore.getOwnerId()): string {
  if (!owner) throw new Error('Sign in again, then save this form.');
  if (!FileSystem.documentDirectory) throw new Error('This phone has no storage for saved forms.');
  return `${FileSystem.documentDirectory}${FOLDER}${safeName(owner)}/`;
}
const draftFolder = (id: string, owner?: string) => `${accountFolder(owner)}${safeName(id)}/`;

/** Saving and deleting one form never overlap, so a late save cannot bring back a deleted one. */
const queues = new Map<string, Promise<unknown>>();
function inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) || Promise.resolve()).catch(() => undefined).then(work);
  queues.set(key, run);
  void run.catch(() => undefined).finally(() => { if (queues.get(key) === run) queues.delete(key); });
  return run;
}

async function inGroups<T, R>(items: T[], work: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += CHECKED_AT_ONCE) {
    results.push(...await Promise.all(items.slice(start, start + CHECKED_AT_ONCE).map((item, index) => work(item, start + index))));
  }
  return results;
}

export const newSalvageDraftId = () => `salvage-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

/** Whether forms can be kept: only for a signed-in account. */
export const canSaveSalvageDrafts = () => Boolean(OfflineCaptureStore.getOwnerId());

export async function saveSalvageDraft(draft: Omit<SalvageDraft, 'savedAt'>): Promise<SalvageDraft> {
  const folder = draftFolder(draft.id);
  return inOrder(folder, async () => {
    const saved: SalvageDraft = { ...draft, savedAt: new Date().toISOString() };
    await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
    // Written beside the old copy first: stopping half way leaves one whole copy to read.
    await FileSystem.writeAsStringAsync(`${folder}draft.new.json`, JSON.stringify(saved));
    await FileSystem.deleteAsync(`${folder}draft.json`, { idempotent: true });
    await FileSystem.moveAsync({ from: `${folder}draft.new.json`, to: `${folder}draft.json` });
    return saved;
  });
}

export async function removeSalvageDraft(id: string): Promise<void> {
  const folder = draftFolder(id);
  await inOrder(folder, () => FileSystem.deleteAsync(folder, { idempotent: true }));
}

/** An iPhone app update moves the app's folder; photos kept in ours are found again by their place in it. */
function currentUri(uri: string): string {
  const at = uri.indexOf(`/${FOLDER}`);
  return at < 0 ? uri : `${FileSystem.documentDirectory}${uri.slice(at + 1)}`;
}

async function readDraft(folder: string): Promise<SalvageDraft | null> {
  for (const name of ['draft.json', 'draft.new.json']) {
    try {
      const draft = JSON.parse(await FileSystem.readAsStringAsync(`${folder}${name}`)) as SalvageDraft;
      if (typeof draft?.id !== 'string' || !draft.form || !Array.isArray(draft.photos)) continue;
      return { ...draft, stolen: Array.isArray(draft.stolen) ? draft.stolen : [],
        photos: draft.photos.map((list) => (Array.isArray(list) ? list : []).map((photo) => ({ ...photo, uri: currentUri(photo.uri) }))) };
    } catch { /* No whole copy under this name; the other one may be. */ }
  }
  return null;
}

/** Every saved form of this account, newest first. */
export async function listSalvageDrafts(): Promise<SalvageDraft[]> {
  const root = accountFolder();
  if (!(await FileSystem.getInfoAsync(root)).exists) return [];
  const drafts = await inGroups(await FileSystem.readDirectoryAsync(root), (name) => readDraft(`${root}${name}/`));
  return drafts.filter((draft): draft is SalvageDraft => draft !== null).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

/** Only a clear "not there" counts as gone; a photo that could not be checked is kept. */
async function isGone(uri: string): Promise<boolean> {
  try {
    if (/^content:\/\//i.test(uri)) {
      const native = await loadNativeAuctionCamera();
      return native.getContentUriInfo ? (await native.getContentUriInfo(uri)).exists === false : false;
    }
    return (await FileSystem.getInfoAsync(uri)).exists === false;
  } catch {
    return false;
  }
}

async function opened(draft: SalvageDraft): Promise<OpenedSalvageDraft> {
  let missingPhotos = 0;
  const photos: SalvagePhoto[][] = [];
  for (const list of draft.photos) {
    const gone = await inGroups(list, (photo) => isGone(photo.uri));
    photos.push(list.filter((_, index) => !gone[index]));
    missingPhotos += gone.filter(Boolean).length;
  }
  return { ...draft, photos, missingPhotos };
}

export async function openSalvageDraft(id: string): Promise<OpenedSalvageDraft | null> {
  const draft = await readDraft(draftFolder(id));
  return draft ? opened(draft) : null;
}

/** The newest form saved for an Incoming Appraisal. */
export async function openAppraisalSalvageDraft(workItemId: string): Promise<OpenedSalvageDraft | null> {
  if (!canSaveSalvageDrafts()) return null;
  const draft = (await listSalvageDrafts()).find((item) => item.auctioneer?.workItemId === workItemId);
  return draft ? opened(draft) : null;
}

/**
 * Give photos that sit in the app's cache a place in the form's folder. The
 * gallery picker's own copies are moved; `copy` leaves the original for a camera
 * that still shows it. A photo that cannot be moved keeps its address.
 */
export async function keepSalvagePhotos(draftId: string, photos: SalvagePhoto[], { copy = false } = {}): Promise<SalvagePhoto[]> {
  if (!canSaveSalvageDrafts() || photos.every((photo) => durableMediaOwnership(photo.uri))) return photos;
  const folder = `${draftFolder(draftId)}photos/`;
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    await FileSystem.makeDirectoryAsync(folder, { intermediates: true });
  } catch {
    return photos;
  }
  return inGroups(photos, async (photo, index) => {
    if (durableMediaOwnership(photo.uri)) return photo;
    const extension = /\.([a-z0-9]{2,5})$/i.exec(photo.uri)?.[1] || /\.([a-z0-9]{2,5})$/i.exec(photo.name)?.[1] || 'jpg';
    const to = `${folder}${stamp}-${index + 1}.${extension.toLowerCase()}`;
    try {
      if (copy || !FileSystem.cacheDirectory || !photo.uri.startsWith(FileSystem.cacheDirectory)) await FileSystem.copyAsync({ from: photo.uri, to });
      else await FileSystem.moveAsync({ from: photo.uri, to });
      return { ...photo, uri: to };
    } catch {
      return photo;
    }
  });
}
