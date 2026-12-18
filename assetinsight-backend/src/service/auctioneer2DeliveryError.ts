/**
 * The failure an Auctioneer delivery is allowed to show the operator.
 *
 * A delivery reports one of two things. Either it knows what went wrong and the
 * person retrying it can act on the answer — a photo on an untrusted host, an
 * attachment that is not an image, a lot the contract does not have — or it hit
 * something nobody anticipated, in which case the message is deliberately vague
 * because it would otherwise leak internals into a screen.
 *
 * THE DIFFERENCE IS THE TYPE, NOT THE WORDING. safeDeliveryError used to decide
 * it by matching the start of the message against a list of known phrases, which
 * meant a new message — or an edited one — silently became "Auctioneer delivery
 * failed while preparing or uploading the approved report data" and stopped
 * being actionable. Two of the photo service's own messages were in exactly that
 * state: they named the problem precisely and the operator never saw either.
 *
 * So anything thrown as this is meant to be read by the person retrying, and
 * anything else is a bug worth logging.
 */
export class AuctioneerDeliveryError extends Error {
  /** Auctioneer 2.0 was slow, busy or unreachable underneath this failure. */
  readonly auctioneerUnavailable: boolean;
  /** Another send or close for the same contract is still running; this one waits for it. */
  readonly waitForContract: boolean;
  constructor(message: string, options: { auctioneerUnavailable?: boolean; waitForContract?: boolean } = {}) {
    super(message);
    this.name = "AuctioneerDeliveryError";
    this.auctioneerUnavailable = Boolean(options.auctioneerUnavailable);
    this.waitForContract = Boolean(options.waitForContract);
  }
}

/*
   ── A SEND WAITS FOR THE OTHER SEND ON ITS CONTRACT (deep check 2026-12-17)

   A user who sent two reports of one contract together, both with "close my
   part", saw one fail as soon as its lots were in: "another delivery for this
   contract is unfinished" (826236, 826152), and only a Retry a minute later
   finished it. A send whose lots are all in now waits while the other send
   is still sending, or while another close of the contract holds it, and
   closes the part by itself afterwards. It waits up to about an hour; a send
   that has failed is named instead, since waiting would not help.
*/
export const AUCTIONEER_CONTRACT_WAIT_DELAYS_MS = [1, 1, 2, 2, 3, 5, 5, 10, 10, 15].map((minutes) => minutes * 60_000);

/** True when the send should wait for another send or close of the same contract. */
export function auctioneerContractBusy(error: unknown): boolean {
  if (error instanceof AuctioneerDeliveryError) return error.waitForContract;
  return error instanceof Error && error.name === "Auctioneer2ClientError" &&
    (error as Error & { code?: string }).code === "auctioneer_contract_operation_busy";
}

/*
   ── A SEND TRIES AGAIN BY ITSELF (owner 2026-12-08, contract 826121) ──────

   Charles's send failed with "Auctioneer 2.0 did not respond before the
   timeout" while Auctioneer 2.0 was answering slowly, and stayed "Failed —
   Retry" until a person pressed Retry. A send resumes from its saved
   checkpoints, so a retry is safe; when one of its steps fails only because
   Auctioneer 2.0 did not answer in time, was busy (429 / 5xx) or could not be
   reached, the send now waits and tries again by itself
   (AUCTIONEER_DELIVERY_RETRY_DELAYS_MS), and shows "Failed — Retry" only once
   those tries have failed too. Anything else fails at once, as before, and a
   lot whose creation Auctioneer did not confirm still stops for
   reconciliation.
*/
export const AUCTIONEER_DELIVERY_RETRY_DELAYS_MS = [2, 5, 10].map((minutes) => minutes * 60_000);

/** True when Auctioneer 2.0 did not answer in time, was busy, or could not be reached. */
export function auctioneerWasUnavailable(error: unknown): boolean {
  if (error instanceof AuctioneerDeliveryError) return error.auctioneerUnavailable;
  if (!(error instanceof Error) || error.name !== "Auctioneer2ClientError") return false;
  const { code, upstreamStatus } = error as Error & { code?: string; upstreamStatus?: number };
  if (code === "auctioneer2_timeout" || code === "auctioneer2_unreachable") return true;
  const status = Number(upstreamStatus);
  return (code === "auctioneer2_rate_limited" && status === 429) ||
    (code === "auctioneer2_upstream_error" && (status === 429 || status >= 500));
}

/**
 * Thrown by a send that will try again at `retryAt`. The job queue keeps the
 * job and runs it again then (reportJobMongoQueue failJob); the send itself
 * is already back to "queued" with the reason saved.
 */
export class AuctioneerDeliveryRetryLater extends Error {
  constructor(message: string, readonly retryAt: Date) {
    super(message);
    this.name = "AuctioneerDeliveryRetryLater";
  }
}

/** Keep stack locations, never raw provider messages, URLs, payloads or credentials. */
export function deliveryErrorDiagnostic(error: unknown) {
  const name = error instanceof Error && ["Error", "TypeError", "RangeError", "SyntaxError", "DocumentNotFoundError", "VersionError", "AuctioneerDeliveryError", "Auctioneer2ClientError"].includes(error.name) ? error.name : "Error";
  const frames = error instanceof Error ? (error.stack || "").split("\n").filter(line => /^\s+at /.test(line)).slice(0, 12) : [];
  return { name, stack: frames.map(line => line.replace(/(?:https?|mongodb(?:\+srv)?):\/\/[^\s)]+/gi, "[redacted-url]").slice(0, 400)).join("\n") };
}
