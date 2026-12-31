/*
   ── A CONTRACT AUCTIONEER NO LONGER HAS (owner 2026-12-31) ────────────────

   Incoming asks Auctioneer whether a contract can be re-opened each time it
   shows one: on the phone for every card whenever the app opens. For three
   contracts no longer in Auctioneer the answer was "Contract not found" every
   time, and Auctioneer logs each such refusal as a "Suspicious Pattern", so
   its security page filled with alerts that were only our own question.

   The answer is now remembered and the question is not repeated. A contract
   could still come back (a database restored, say), so it is asked once more
   after a day, then every 30 days. Only the Re-Open question uses this:
   claiming, sending and re-opening always ask Auctioneer itself.

   Who still has the contract is saved with it and logged once per person, so
   the office knows whose Incoming to clear.
*/
import AuctioneerMissingContract from "../models/auctioneerMissingContract.model.js";
import AuctioneerWorkItem from "../models/auctioneerWorkItem.model.js";
import { Auctioneer2ClientError } from "./auctioneer2Client.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const LATER_CHECKS_MS = 30 * DAY_MS;

type MissingContract = { missingSince: Date; checkedAt: Date; users: unknown[] };
/** Somebody whose Incoming still shows the contract. */
type Holder = { id: string; name: string };

/** Auctioneer's own answer for a contract it no longer has, and not a route it lacks. */
export function isContractNotFound(error: unknown): boolean {
  return error instanceof Auctioneer2ClientError && error.upstreamStatus === 404 &&
    /^contract not found\.?$/i.test(error.upstreamReason ?? "");
}

/** What was remembered about this contract; `askAgain` once the answer is old enough to check. */
export async function rememberedMissingContract(contractId: string): Promise<{ askAgain: boolean } | null> {
  const known = await AuctioneerMissingContract.findById(contractId).lean() as MissingContract | null;
  if (!known) return null;
  const checkedAt = known.checkedAt.getTime();
  const confirmed = checkedAt - known.missingSince.getTime() >= DAY_MS;
  return { askAgain: Date.now() - checkedAt >= (confirmed ? LATER_CHECKS_MS : DAY_MS) };
}

/**
 * Saves that this person still has the contract, and with `justChecked` that
 * Auctioneer has just said it is gone. Never rejects: the person's screen does
 * not depend on it, and an answer not saved is only asked for again.
 */
export async function noteMissingContract(contractId: string, holder: Holder, justChecked: boolean): Promise<void> {
  try {
    const now = new Date();
    const already = await AuctioneerMissingContract.exists({ _id: contractId, users: holder.id });
    if (already && !justChecked) return;
    const work = await AuctioneerWorkItem.findOne({ "contract.id": contractId, claimedBy: holder.id })
      .select("contract.contractNo").lean();
    const contractNo = work?.contract?.contractNo;
    await AuctioneerMissingContract.updateOne({ _id: contractId }, {
      $set: { ...(contractNo ? { contractNo } : {}), ...(justChecked ? { checkedAt: now } : {}) },
      $setOnInsert: { missingSince: now },
      $addToSet: { users: holder.id },
    }, { upsert: justChecked });
    if (!already) {
      console.warn("[Auctioneer2] a contract Auctioneer no longer has is still in someone's Incoming", {
        contractNo, contractId, person: holder.name, userId: holder.id,
      });
    }
  } catch (error) {
    console.warn("[Auctioneer2] a contract Auctioneer no longer has could not be noted", {
      contractId, message: error instanceof Error ? error.message : "unexpected",
    });
  }
}

/** Auctioneer has the contract after all. */
export async function forgetMissingContract(contractId: string): Promise<void> {
  await AuctioneerMissingContract.deleteOne({ _id: contractId });
}
