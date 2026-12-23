import {
  acceptAuctioneerLots,
  assignedLotPresentation,
  auctioneerLotSource,
  auctioneerSeedLots,
  canAddAuctioneerLot,
  hasValidAuctioneerLotStructure,
  isAddedAuctioneerLot,
  newAddedAuctioneerLot,
} from './auctioneerFormPolicy';
import { addedLotFields } from '../../services/scheduleAItemLotField';
import type { MixedLot } from '../camera/types';
import type { AuctioneerWorkItemSetup } from '../../services/auctioneerService';

// owner 2026-12-23, contract 826131: "Unknown Number of Lots" in Auctioneer 2.0.
const setup = (fields: Partial<AuctioneerWorkItemSetup> = {}) => ({
  workItemId: 'work', kind: 'scheduleA', reportType: 'asset', unknownNumberOfLots: true,
  lots: [{ sourceKey: 'line-1', lotId: 'upstream-1', lotNumber: '2741', severalLots: true }], ...fields,
}) as AuctioneerWorkItemSetup;
const locked = () => setup({ unknownNumberOfLots: undefined });

it('lets only an assigned lot on an unknown number of lots take more', () => {
  expect(canAddAuctioneerLot(setup())).toBe(true);
  // A Schedule A item ticked Several lots stays fixed on the phone, as before.
  expect(canAddAuctioneerLot(locked())).toBe(false);
  expect(canAddAuctioneerLot(setup({ kind: 'unknown', lots: [] }))).toBe(false);
  expect(canAddAuctioneerLot(setup({ lots: [] }))).toBe(false);
  expect(canAddAuctioneerLot(undefined)).toBe(false);
});

it('sends an added lot as a new lot beside the assigned one', () => {
  const [assigned] = auctioneerSeedLots(setup());
  const first = newAddedAuctioneerLot(setup());
  const second = newAddedAuctioneerLot(setup());
  expect(first.id).not.toBe(second.id);
  expect(first).toMatchObject({ mode: 'single_lot', files: [], extraFiles: [] });
  expect(auctioneerLotSource(setup(), 0, assigned)).toEqual({ source_key: 'line-1', source_lot_id: 'upstream-1', source_submission_id: undefined });
  const source = auctioneerLotSource(setup(), 1, first);
  expect(source).toEqual({ source_key: `line-1:split:${first.id}`, source_parent_key: 'line-1' });
  expect(addedLotFields(source)).toEqual(source);
  expect(addedLotFields({ source_key: 'line-1' })).toEqual({});
  expect(addedLotFields(undefined)).toEqual({});
});

it('keeps the assigned lots first and fixed, and refuses anything that is not an added lot', () => {
  const [assigned] = auctioneerSeedLots(setup());
  const added = newAddedAuctioneerLot(setup());
  const accepts = (lots: MixedLot[], current = setup()) => hasValidAuctioneerLotStructure(current, lots);
  expect(accepts([assigned])).toBe(true);
  expect(accepts([assigned, added, newAddedAuctioneerLot(setup())])).toBe(true);
  // The office gave the contract a Schedule A meanwhile: the captured lots stay; the server decides.
  expect(accepts([assigned, added], locked())).toBe(true);
  expect(accepts([added])).toBe(false);
  expect(accepts([added, assigned])).toBe(false);
  expect(accepts([assigned, added, added])).toBe(false);
  expect(accepts([assigned, { ...added, mode: 'per_photo' }])).toBe(false);
  expect(accepts([assigned, { ...added, id: 'lot-1' }])).toBe(false);
  expect(accepts([assigned, newAddedAuctioneerLot(setup({ workItemId: 'other' }))])).toBe(false);
  expect(isAddedAuctioneerLot(setup(), assigned)).toBe(false);
  const lots = [assigned, added];
  expect(acceptAuctioneerLots(setup(), lots, [added])).toBe(lots);
  expect(acceptAuctioneerLots(setup(), lots, [assigned])).toEqual([assigned]);
});

it('names added lots apart from the assigned one', () => {
  const lots = [...auctioneerSeedLots(setup()), newAddedAuctioneerLot(setup()), newAddedAuctioneerLot(setup())];
  expect(assignedLotPresentation(setup(), lots)).toEqual({ labels: ['Lot 2741', 'Added lot 1', 'Added lot 2'], tags: [undefined], added: [false, true, true] });
  expect(assignedLotPresentation(locked(), lots.slice(0, 1))).toEqual({ labels: ['Lot 2741'], tags: ['Several lots'], added: [false] });
  expect(assignedLotPresentation(setup({ kind: 'unknown' }), lots)).toBeUndefined();
});
