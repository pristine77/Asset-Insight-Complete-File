/**
 * The mixed_lots field naming the Schedule A item a lot belongs to (owner
 * 2026-10-28): the Auctioneer parent lot of the item the appraiser chose.
 * Nothing when none was chosen, so other reports send exactly what they did.
 *
 * Every path that builds or rebuilds mixed_lots (the two forms, both upload
 * services and the offline queue) uses this, so the field is never dropped on
 * its way to the server, which refuses a Schedule A lot without it. It has no
 * imports so tests that replace other services still get the real one.
 */
export function scheduleAItemLotField(parentLotId: unknown): { schedule_a_parent_lot_id?: string } {
  return typeof parentLotId === 'string' && parentLotId ? { schedule_a_parent_lot_id: parentLotId } : {};
}

/**
 * The id of a lot added beside an assigned one (owner 2026-12-23). It carries
 * what it is, so drafts, restores and camera recovery can tell it from a lot
 * that must never appear in an assigned form.
 */
export const addedLotIdPrefix = (workItemId: string) => `auctioneer-${workItemId}-added-`;
export const isAddedLotId = (id: unknown): boolean => typeof id === 'string' && /^auctioneer-.+-added-./.test(id);

/**
 * The mixed_lots fields of a lot added beside an assigned one (owner
 * 2026-12-23): its own key and the assigned lot's. Nothing for any other lot.
 * Without both, the server cannot tell it from the assigned lot and refuses
 * the report, so whatever rebuilds mixed_lots keeps them.
 */
export function addedLotFields(
  lot: { source_key?: unknown; source_parent_key?: unknown } | undefined
): { source_key?: string; source_parent_key?: string } {
  const { source_key: key, source_parent_key: parentKey } = lot ?? {};
  return typeof key === 'string' && key && typeof parentKey === 'string' && parentKey
    ? { source_key: key, source_parent_key: parentKey }
    : {};
}
