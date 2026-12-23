import type { MixedLot } from '../camera/types';
import type {
  AuctioneerAppraisalItem,
  AuctioneerScheduleAChoice,
  AuctioneerWorkItemSetup,
} from '../../services/auctioneerService';
import { addedLotIdPrefix, isAddedLotId } from '../../services/scheduleAItemLotField';
import { isProposalListSetup, normalizeProposalLots, proposalLotSource, proposalSeedLots } from './proposalListPolicy';

// owner 2026-10-28: a lot on a Schedule A contract is not sent until the
// appraiser has chosen its Schedule A item. These are the exact messages.
export const SCHEDULE_A_ITEM_NONE_MESSAGE =
  'No Schedule A item on this contract is marked Several lots in Auctioneer 2.0. Ask the office to tick it on the contract, then try again.';
export const SCHEDULE_A_ITEM_CHOOSE_MESSAGE = 'Choose which Schedule A item these lots belong to.';

// One shared empty list keeps form callbacks that depend on the choices stable.
const NO_SCHEDULE_A_CHOICES: AuctioneerScheduleAChoice[] = [];

/** The items offered for this form; none when the setup does not require one. */
export function scheduleAChoicesFor(setup: AuctioneerWorkItemSetup | undefined): AuctioneerScheduleAChoice[] {
  return setup?.requiresScheduleAItem === true && Array.isArray(setup.scheduleAChoices) && setup.scheduleAChoices.length
    ? setup.scheduleAChoices
    : NO_SCHEDULE_A_CHOICES;
}

/** A chosen (or saved) parent lot counts only while it is still offered. */
export function validScheduleAChoice(choices: AuctioneerScheduleAChoice[], parentLotId: unknown): string | undefined {
  return typeof parentLotId === 'string' && choices.some((choice) => choice.parentLotId === parentLotId)
    ? parentLotId
    : undefined;
}

/** Why Submit must stop, or undefined when the lots may be sent. */
export function scheduleAItemBlockMessage(
  required: boolean,
  choices: AuctioneerScheduleAChoice[],
  parentLotId: string | undefined
): string | undefined {
  if (!required) return undefined;
  if (!choices.length) return SCHEDULE_A_ITEM_NONE_MESSAGE;
  return validScheduleAChoice(choices, parentLotId) ? undefined : SCHEDULE_A_ITEM_CHOOSE_MESSAGE;
}

export { scheduleAItemLotField } from '../../services/scheduleAItemLotField';

/**
 * The title an Appraisal item's lot starts with: year, make and model, else
 * its description, else "Item 3". The appraiser can change it.
 */
export function appraisalItemTitle(item: AuctioneerAppraisalItem): string {
  return [item.year, item.make, item.model].filter(Boolean).join(' ') || item.description || `Item ${item.itemNumber}`;
}

export function auctioneerSeedLots(setup: AuctioneerWorkItemSetup): MixedLot[] {
  // owner 2026-10-28: a Proposal worked from its list starts with one lot per
  // listed item still to capture. Only a setup that carries the list; every
  // other kind "unknown" setup still starts empty.
  if (isProposalListSetup(setup)) return proposalSeedLots(setup);
  // owner 2026-12-04: an Appraisal worked as an Asset report starts with one
  // lot per Schedule A item Auctioneer 2.0 pushed, as on the website. Its lots
  // never go to Auctioneer (the report goes back as one PDF), so they carry no
  // source key and can be removed or added to.
  if (setup.kind === 'salvageAppraisal' && setup.reportType === 'asset') {
    return (setup.salvageAppraisal?.items ?? []).map((item, index) => ({
      id: `auctioneer-${setup.workItemId}-${index + 1}`,
      mode: 'single_lot' as const,
      title: appraisalItemTitle(item),
      files: [], extraFiles: [], coverIndex: 0,
    }));
  }
  const count = setup.kind === 'scheduleA' ? setup.lots.length : 0;
  return Array.from({ length: count }, (_, index) => ({
    id: `auctioneer-${setup.workItemId}-${index + 1}`,
    mode: 'single_lot' as const,
    files: [], extraFiles: [], coverIndex: 0,
  }));
}

/**
 * What each lot of an Appraisal's form shows: "Item 2 · 2019 CAT 320" and its
 * serial, hours and odometer, for the lots seeded from the items. A lot the
 * appraiser added shows as usual. Undefined for every other setup.
 */
export function appraisalLotPresentation(
  setup: AuctioneerWorkItemSetup | undefined,
  lots: Pick<MixedLot, 'id'>[]
): { labels: string[]; details: (string | undefined)[] } | undefined {
  if (setup?.kind !== 'salvageAppraisal') return undefined;
  const items = setup.salvageAppraisal?.items ?? [];
  const prefix = `auctioneer-${setup.workItemId}-`;
  const labels: string[] = [];
  const details: (string | undefined)[] = [];
  for (const lot of lots) {
    const position = lot.id.startsWith(prefix) ? Number(lot.id.slice(prefix.length)) : NaN;
    const item = Number.isInteger(position) && position > 0 ? items[position - 1] : undefined;
    if (!item) {
      labels.push('');
      details.push(undefined);
      continue;
    }
    const title = appraisalItemTitle(item);
    labels.push(title === `Item ${item.itemNumber}` ? title : `Item ${item.itemNumber} · ${title}`);
    details.push([
      item.serialNumber ? `S/N ${item.serialNumber}` : '',
      item.hoursShowing ? `Hours ${item.hoursShowing}` : '',
      item.odometerShowing ? `Odometer ${item.odometerShowing}` : '',
    ].filter(Boolean).join(' · ') || undefined);
  }
  return { labels, details };
}

/*
   An assigned lot whose contract has an "Unknown Number of Lots" (owner
   2026-12-23, contract 826131). Auctioneer 2.0 names one lot; the field worker
   finds several. The assigned lot stays first and fixed, and the lots added
   after it go back as new lots beside it, as the website already sends them.
   Each is one Bundle lot. An added lot carries what it is in its own id, which
   survives drafts, restores and the camera, so it is told apart from a lot
   that must never appear here even if the contract changes in the office after
   it was photographed; the server then decides, and no photo is dropped.
*/
/** May this form add lots beside its assigned one? */
export function canAddAuctioneerLot(setup: AuctioneerWorkItemSetup | undefined): boolean {
  return setup?.kind === 'scheduleA' && setup.unknownNumberOfLots === true && setup.lots.length > 0;
}

export function isAddedAuctioneerLot(setup: AuctioneerWorkItemSetup | undefined, lot: Pick<MixedLot, 'id'> | undefined): boolean {
  return setup?.kind === 'scheduleA' && isAddedLotId(lot?.id) && lot!.id.startsWith(addedLotIdPrefix(setup.workItemId));
}

/** A fresh, empty lot beside the assigned one. */
export function newAddedAuctioneerLot(setup: AuctioneerWorkItemSetup): MixedLot {
  return {
    id: `${addedLotIdPrefix(setup.workItemId)}${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    mode: 'single_lot',
    files: [], extraFiles: [], coverIndex: 0,
  };
}

/** What each lot of an assigned form is called; undefined for every other setup. */
export function assignedLotPresentation(
  setup: AuctioneerWorkItemSetup | undefined,
  lots: Pick<MixedLot, 'id'>[]
): { labels: string[]; tags: (string | undefined)[]; added: boolean[] } | undefined {
  if (setup?.kind !== 'scheduleA') return undefined;
  const assigned = setup.lots;
  const added = lots.map((lot) => isAddedAuctioneerLot(setup, lot));
  return {
    labels: [
      ...assigned.map((lot, index) => lot.lotNumber ? `Lot ${lot.lotNumber}` : `Lot ${index + 1}`),
      ...lots.slice(assigned.length).map((_, index) => `Added lot ${index + 1}`),
    ],
    // "Several lots" is the office's tick on a Schedule A item, not this.
    tags: assigned.map((lot) => lot.severalLots && !setup.unknownNumberOfLots ? 'Several lots' : undefined),
    added,
  };
}

export function hasValidAuctioneerLotStructure(setup: AuctioneerWorkItemSetup | undefined, lots: ReadonlyArray<Pick<MixedLot, 'id' | 'mode'>>): boolean {
  if (!setup || setup.kind !== 'scheduleA') return true;
  return lots.length >= setup.lots.length && new Set(lots.map((lot) => lot.id)).size === lots.length &&
    lots.every((lot, index) => lot.mode === 'single_lot' && (index < setup.lots.length
      ? lot.id === `auctioneer-${setup.workItemId}-${index + 1}`
      : setup.lots.length > 0 && isAddedAuctioneerLot(setup, lot)));
}

/**
 * The lots a form keeps after a change: a changed Schedule A layout is refused
 * (as before), and on a Proposal list each listed lot stays one Bundle lot
 * (owner 2026-10-28). Any other setup keeps exactly what it was given.
 */
export function acceptAuctioneerLots(
  setup: AuctioneerWorkItemSetup | undefined,
  previous: MixedLot[],
  next: MixedLot[]
): MixedLot[] {
  return hasValidAuctioneerLotStructure(setup, next) ? normalizeProposalLots(setup, next) : previous;
}

/**
 * The source fields one lot sends. A Schedule A lot names its line by position;
 * on a Proposal list (owner 2026-10-28) a listed lot names its item by its own
 * id, so removing or reordering lots never moves a key to another lot. A lot
 * added beside an assigned one has its own key and names the assigned lot's.
 */
export function auctioneerLotSource(setup: AuctioneerWorkItemSetup | undefined, index: number, lot?: Pick<MixedLot, 'id'>) {
  if (isProposalListSetup(setup)) return proposalLotSource(setup, lot);
  if (setup && lot && isAddedAuctioneerLot(setup, lot) && setup.lots[0]) {
    const parentKey = setup.lots[0].sourceKey;
    return { source_key: `${parentKey}:split:${lot.id}`, source_parent_key: parentKey };
  }
  const source = setup?.kind === 'scheduleA' ? setup.lots[index] : undefined;
  return source ? {
    source_key: source.sourceKey,
    source_lot_id: source.lotId,
    source_submission_id: source.submissionId,
  } : {};
}

export function acceptedAuctioneerReportId(value: unknown): string | undefined {
  const reportId = value && typeof value === 'object' ? (value as { reportId?: unknown }).reportId : undefined;
  return typeof reportId === 'string' && reportId.trim() ? reportId.trim() : undefined;
}
