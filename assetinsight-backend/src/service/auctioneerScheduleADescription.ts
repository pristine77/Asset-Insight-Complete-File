/*
   ── "SEE SCHEDULE A" IN INCOMING (owner 2026-12-03) ───────────────────────

   The office often writes only "See Schedule A" as a contract's description,
   which tells the appraiser nothing in the Incoming list. Where the
   description is only such a pointer, Incoming (website and phone app) shows
   the contract's Schedule A items instead:

       "2021 Chevy Blazer (S/N 3746827342374)"
       "2021 Ford F150; Misc Shop Tools; Kubota RTV (+4 more)"

   Display only: the contract, the saved work item and what is sent back to
   Auctioneer never change. Best effort: when Auctioneer cannot answer in
   time, or the contract has no items, the office's own words stay. A user
   sees only items they may see — on a Proposal list, only the items pushed
   to them (see PROPOSAL LISTS in auctioneer2IntegrationService.ts).

   The read is the one Incoming already makes for Proposal lists (shared,
   short cache). The text built from it is kept a few minutes, so a list the
   apps poll does not ask Auctioneer every time; Refresh reads it again.

   BLANK DESCRIPTIONS TOO (owner 2026-12-04, contract 826082 "2018 Ford
   Focus": "Why was this description not flowing from Auction to incoming of
   Asset Insight?", then "Yes, fix it"). A Schedule A contract whose
   description is empty (the "—" rows) is described from its items as well.
   Only a contract Auctioneer says has a Schedule A, or a Proposal list, is
   read for that, so an Unknown Number of Lots contract costs no read. Which
   rows are offered at all is decided in listAuctioneerIncoming (live
   Available and claimed rows; saved and sent rows keep their saved text).
*/
import type { Auctioneer2ScheduleAItem } from "./auctioneer2Client.js";
import { isProposalListResponse, proposalItemsPushedTo } from "./auctioneerProposalList.js";

/*
   The whole description must be the pointer: "See Schedule A", "Sch A",
   "As per Sched. 'A'", "See attached Schedule A", "Schedule A attached".
   Anything more ("Tractors, see Schedule A") is the office's own words and
   stays as written.
*/
const SCHEDULE_A_REFERENCE =
  /^(?:(?:please\s+)?(?:see|refer\s+to|as\s+per|per|as\s+(?:listed|shown)\s+(?:on|in)|listed\s+(?:on|in))\s+)?(?:the\s+)?(?:attached\s+)?sch(?:edule|ed)?\.?\s*["'‘’“”]?a["'‘’“”]?(?:\s+attached)?[\s.!:;-]*$/i;

const NAMED_ITEMS = 3;
const MAX_LENGTH = 200;
const CACHE_MS = 5 * 60_000;
const WAIT_MS = 2_500;

type ItemsRead = { items: Auctioneer2ScheduleAItem[] } | undefined;
/** readProposalList: userId "" reads the whole contract, a userId only that user's Proposal items. */
export type ScheduleAItemsReader = (contractId: string, userId: string) => Promise<ItemsRead>;

type IncomingRowLike = {
  contractId?: unknown;
  description?: unknown;
  kind?: unknown;
  proposalList?: unknown;
};

const descriptionCache = new Map<string, { text: string; expiresAt: number }>();
const descriptionReads = new Map<string, Promise<void>>();

function clean(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\s+/g, " ").trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : "";
}

export function isScheduleAReference(description: unknown): boolean {
  return typeof description === "string" && SCHEDULE_A_REFERENCE.test(description.trim());
}

/*
   What the office typed on the Schedule A item (owner 2026-12-03, from
   Auctioneer's item form): year, make and model — the item's title is built
   from them — then its description when filled in, then the serial / VIN.
       "2021 Chevy Blazer (S/N 3746827342374)"
*/
/**
 * The fields the item text is built from. A contract's Schedule A item
 * (Auctioneer2ScheduleAItem) has them all; a Salvage Appraisal's item has no
 * title and is ordered by its item number, so the caller passes that as
 * sortOrder (see salvageItemsDescription).
 */
export type ScheduleAItemText = {
  title?: unknown;
  year?: unknown;
  make?: unknown;
  model?: unknown;
  description?: unknown;
  serialNumber?: unknown;
  sortOrder?: number;
};

function itemLabel(item: ScheduleAItemText): string {
  const description = clean(item.description);
  const base = clean(item.title) || [item.year, item.make, item.model].map(clean).filter(Boolean).join(" ");
  const what = !base
    ? description
    : description && !base.toLowerCase().includes(description.toLowerCase())
      ? `${base} – ${description}`
      : base;
  const serial = clean(item.serialNumber);
  if (!what) return serial ? `S/N ${serial}` : "";
  return serial && !what.includes(serial) ? `${what} (S/N ${serial})` : what;
}

/** "" when no item has anything to show. */
export function scheduleADescriptionFromItems(items: readonly ScheduleAItemText[]): string {
  const ordered = items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => ((a.item.sortOrder ?? 0) - (b.item.sortOrder ?? 0)) || (a.index - b.index))
    .map(({ item }) => item);
  const labels = ordered.map(itemLabel).filter(Boolean);
  if (!labels.length) return "";
  let named = Math.min(NAMED_ITEMS, labels.length);
  const text = (count: number) => {
    const more = ordered.length - count;
    return `${labels.slice(0, count).join("; ")}${more > 0 ? ` (+${more} more)` : ""}`;
  };
  while (named > 1 && text(named).length > MAX_LENGTH) named -= 1;
  const result = text(named);
  if (result.length <= MAX_LENGTH) return result;
  // One very long title: shorten it, keeping the count of the rest.
  const more = ordered.length - 1;
  const suffix = more > 0 ? ` (+${more} more)` : "";
  return `${labels[0].slice(0, Math.max(1, MAX_LENGTH - suffix.length - 1)).trimEnd()}…${suffix}`;
}

function readKey(contractId: string, userId: string, proposalList: boolean) {
  return `${contractId}\u0000${userId.trim().toLowerCase()}\u0000${proposalList ? "list" : "contract"}`;
}

function readDescription(
  key: string,
  contractId: string,
  userId: string,
  proposalList: boolean,
  read: ScheduleAItemsReader,
  fresh: boolean
): Promise<void> {
  const inFlight = descriptionReads.get(key);
  if (!fresh && inFlight) return inFlight;
  if (fresh) descriptionCache.delete(key);
  const promise = Promise.resolve()
    .then(() => read(contractId, proposalList ? userId : ""))
    .then((result) => {
      if (!result || descriptionReads.get(key) !== promise) return;
      // Treat any per-item assignment metadata as scoped, even if the
      // provider omitted other Proposal markers or ignored the user filter.
      const scoped = proposalList || isProposalListResponse(result.items) ||
        result.items.some((item) => Boolean(item.assetInsightUserId));
      const items = scoped
        ? proposalItemsPushedTo(result.items, userId)
        : result.items;
      descriptionCache.set(key, { text: scheduleADescriptionFromItems(items), expiresAt: Date.now() + CACHE_MS });
    })
    .catch(() => {
      console.warn("[Auctioneer2] Schedule A items for an Incoming description could not be read", { contractId });
    })
    .finally(() => {
      if (descriptionReads.get(key) === promise) descriptionReads.delete(key);
    });
  descriptionReads.set(key, promise);
  return promise;
}

/**
 * A "See Schedule A" pointer is always replaced. A blank description only on
 * a Schedule A contract (a "scheduleA" row, a contract named in
 * scheduleAContractIds) or a Proposal list; the office's own words never.
 */
function wantsItems(row: IncomingRowLike, contractId: string, scheduleAContractIds?: ReadonlySet<string>): boolean {
  if (isScheduleAReference(row.description)) return true;
  if (clean(row.description)) return false;
  return row.kind === "scheduleA" || row.proposalList === true || Boolean(scheduleAContractIds?.has(contractId));
}

/**
 * The rows with each "See Schedule A" description replaced by the contract's
 * Schedule A items. Never rejects and never waits longer than waitMs: a read
 * still running then finishes in the background and is used on the next load.
 */
export async function withScheduleADescriptions<T extends IncomingRowLike>(
  rows: T[],
  userId: string,
  read: ScheduleAItemsReader,
  options: {
    fresh?: boolean;
    waitMs?: number;
    /** Contracts Auctioneer says have a Schedule A: their blank descriptions are read too. */
    scheduleAContractIds?: ReadonlySet<string>;
  } = {}
): Promise<T[]> {
  try {
    const now = Date.now();
    for (const [key, value] of descriptionCache) if (value.expiresAt <= now) descriptionCache.delete(key);
    const keys = new Map<T, string>();
    const reads = new Map<string, Promise<void>>();
    for (const row of rows) {
      if (row.kind !== "scheduleA" && row.kind !== "unknown") continue;
      const contractId = clean(row.contractId);
      if (!contractId || !wantsItems(row, contractId, options.scheduleAContractIds)) continue;
      const proposalList = row.proposalList === true;
      const key = readKey(contractId, userId, proposalList);
      keys.set(row, key);
      if (reads.has(key) || (!options.fresh && descriptionCache.has(key))) continue;
      reads.set(key, readDescription(key, contractId, userId, proposalList, read, options.fresh === true));
    }
    if (!keys.size) return rows;
    if (reads.size) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        Promise.all(reads.values()),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.waitMs ?? WAIT_MS);
          timer.unref?.();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    return rows.map((row) => {
      const key = keys.get(row);
      const text = key ? descriptionCache.get(key)?.text : "";
      return text ? { ...row, description: text } : row;
    });
  } catch (error) {
    console.warn("[Auctioneer2] Incoming kept the contracts' own descriptions", {
      message: error instanceof Error ? error.message : String(error),
    });
    return rows;
  }
}

export function clearScheduleADescriptionCacheForTests() {
  descriptionCache.clear();
  descriptionReads.clear();
}
