/*
   ── A LOT THE OFFICE PUSHES BACK IS OFFERED AGAIN (owner 2026-12-23, 826178) ──

   "This contract has been pushed to Jeremys asset insight but is not coming
   through to his incoming board." Jeremy's report on the lot had been sent on
   December 17. The office then pushed the lot to Asset Insight again from the
   Operations To-Do Board, which puts it back in Auctioneer's own list of the
   person's lots. Incoming hid it all the same: a lot keeps one key for good
   (taskCycleKeyFor), so a second push looks exactly like the first, and a sent
   key is never shown again, to anyone.

   Hiding is still right for a lot that is simply finished: one sent to the
   To-Do Board stays in Auctioneer's list until its services are done. Only
   Auctioneer can tell the two apart, and it does: GET /lots/:id says
   awaitingAssetInsightReinspection while a job pushed for the lot is out with
   Asset Insight and not finished. The send already relies on it
   (remoteAwaitingReinspection, auctioneer2DeliveryService.ts).

   Such a lot starts a new round: a key of its own, so a new claim, a new
   report and a new send. The work item and report of every earlier round stay
   as they are.
*/
import { createHash } from "node:crypto";
import AuctioneerWorkItem from "../models/auctioneerWorkItem.model.js";
import { getLot, type Auctioneer2Record } from "./auctioneer2Client.js";

const RECHECK_MS = 2 * 60_000;
const FORGET_MS = 30 * 60_000;
const WAIT_MS = 5_000;
const MAX_LOTS_PER_READ = 10;

/** Shown after the lot in Incoming, so a lot already done once does not read as a mistake. */
export const PUSHED_BACK_NOTE = "Sent back by the office to do again";

/** The Incoming key of a lot's second and later rounds; the first keeps the lot's own key. */
function roundCycleKey(contractId: string, lotId: string, round: number): string {
  return createHash("sha256").update(`${contractId}:lot:${lotId}:round:${round}`).digest("hex");
}

/** For a lot that has been sent: the first round that has not. */
export function nextRoundCycleKey(contractId: string, lotId: string, sentCycleKeys: ReadonlySet<string>): string {
  let round = 2;
  while (sentCycleKeys.has(roundCycleKey(contractId, lotId, round))) round += 1;
  return roundCycleKey(contractId, lotId, round);
}

/**
 * Whether the lot is out with Asset Insight again. A lot that has moved on
 * (Lotting Board, online, sold) is not, whatever its old job still says.
 *
 * Nor is one with nothing after its own completed report: before 2026-10-03
 * Auctioneer left the job of a finished lot open, so a lot still on the To-Do
 * Board from then would read as pushed. Every push writes a line of its own.
 */
function isPushedBack(lot: Auctioneer2Record): boolean {
  if (lot.awaitingAssetInsightReinspection !== true || String(lot.status ?? "").trim().toLowerCase() !== "optodo") return false;
  const newest = (Array.isArray(lot.lifecycle) ? lot.lifecycle : [])
    .map((entry) => ({ notes: String(entry?.notes ?? ""), at: Date.parse(String(entry?.createdAt ?? "")) }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => b.at - a.at)[0];
  return !newest || !/^CR completed via API/i.test(newest.notes);
}

/** Asked afresh, for a claim. Rejects when Auctioneer cannot say. */
export async function isLotPushedBack(lotId: string): Promise<boolean> {
  return isPushedBack(await getLot(lotId));
}

export type SentLot = {
  /** The key of its next round (nextRoundCycleKey). */
  cycleKey: string;
  lotId: string;
  /** Assigned since its report was sent: a new push needs an assignment, so these are asked about first. */
  assignedSinceSent: boolean;
};

/** Next round's key → what Auctioneer last said, and when it was last asked. */
const answers = new Map<string, { pushedBack: boolean; askedAt: number }>();

/**
 * Which of these sent lots the office has pushed back, by the key of their next
 * round. Each is asked about at most every two minutes unless the user
 * refreshes, ten a read, and the list waits at most five seconds: a slower
 * answer shows on the next read. Never rejects; without an answer the last one
 * stands, so a slow Auctioneer does not make a row come and go.
 */
export async function findPushedBackLots(
  lots: readonly SentLot[],
  options: { force: boolean; ask: boolean }
): Promise<Set<string>> {
  const now = Date.now();
  for (const [key, answer] of answers) if (now - answer.askedAt >= FORGET_MS) answers.delete(key);
  const askedAt = (lot: SentLot) => answers.get(lot.cycleKey)?.askedAt ?? 0;
  const due = options.ask
    ? lots
      .filter((lot) => options.force || now - askedAt(lot) >= RECHECK_MS)
      .sort((a, b) => Number(b.assignedSinceSent) - Number(a.assignedSinceSent) || askedAt(a) - askedAt(b))
      .slice(0, MAX_LOTS_PER_READ)
    : [];
  if (due.length) {
    const asking = Promise.all(due.map(async ({ cycleKey, lotId }) => {
      const last = answers.get(cycleKey)?.pushedBack ?? false;
      answers.set(cycleKey, { pushedBack: last, askedAt: now });
      try {
        answers.set(cycleKey, { pushedBack: await isLotPushedBack(lotId), askedAt: now });
      } catch (error) {
        console.warn("[Auctioneer2] could not check whether a sent lot was pushed back", {
          lotId, message: error instanceof Error ? error.message : "unexpected",
        });
      }
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([asking, new Promise<void>((resolve) => {
      timer = setTimeout(resolve, WAIT_MS);
      timer.unref?.();
    })]);
    if (timer) clearTimeout(timer);
  }
  return new Set(lots.filter((lot) => answers.get(lot.cycleKey)?.pushedBack).map((lot) => lot.cycleKey));
}

/**
 * The same lots, each under the key of the round it is in now. A reassignment
 * names the lot by its own key; when that round was sent, the draft to hand
 * over is the next round's.
 */
export async function inCurrentRound<T extends { cycleKey: string; contractId: string; lotId: string }>(
  lots: readonly T[]
): Promise<T[]> {
  const sent = new Set<string>();
  let current = [...lots];
  let unchecked = new Set(current.map((lot) => lot.cycleKey));
  while (unchecked.size) {
    const found = await AuctioneerWorkItem.find({
      cycleKey: { $in: [...unchecked] },
      $or: [{ status: "sent" }, { "delivery.status": "sent" }],
    }).select("cycleKey").lean();
    const newlySent = new Set(found.map((workItem) => String(workItem.cycleKey)));
    newlySent.forEach((key) => sent.add(key));
    current = current.map((lot) => newlySent.has(lot.cycleKey) && lot.lotId
      ? { ...lot, cycleKey: nextRoundCycleKey(lot.contractId, lot.lotId, sent) }
      : lot);
    unchecked = new Set(current.map((lot) => lot.cycleKey).filter((key) => !sent.has(key) && !unchecked.has(key)));
  }
  return current;
}

export function clearPushedBackLotAnswersForTests(): void {
  answers.clear();
}
