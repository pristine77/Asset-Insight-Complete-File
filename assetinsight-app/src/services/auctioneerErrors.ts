/** Provider URLs and transport diagnostics are not user-facing recovery instructions. */
export const auctioneerReopenReasons: Record<string, string> = {
  LOTS_CLOSING_STARTED: 'Lots have started closing for this event. This contract can no longer be re-opened.',
  EVENT_CLOSED: 'This event is closed or cancelled. This contract cannot be re-opened.',
  PROPOSAL_REVIEWED: 'The proposal has been reviewed. Contact your administrator before adding more lots.',
  REVOKED: 'Your access to this contract has been revoked. Contact your administrator.',
  NO_GRANT: 'You are no longer assigned to this contract. Refresh Incoming or contact your administrator.',
  AMBIGUOUS_REOPEN_USER: 'Your Auctioneer assignment could not be identified. Contact your administrator to check your account mapping.',
};

export function auctioneerReopenReason(reason: unknown): string | undefined {
  return typeof reason === 'string' &&
    Object.prototype.hasOwnProperty.call(auctioneerReopenReasons, reason) &&
    typeof auctioneerReopenReasons[reason] === 'string'
    ? auctioneerReopenReasons[reason]
    : undefined;
}

export function auctioneerReopenErrorMessage(error: unknown): string {
  const value = error as { response?: { data?: { code?: unknown; error?: { code?: unknown } } } } | null;
  const code = value?.response?.data?.code ?? value?.response?.data?.error?.code;
  const reason = auctioneerReopenReason(code);
  if (reason) return reason;
  return auctioneerErrorMessage(error, 'Re-Open was not confirmed. Refresh Incoming to check this contract before trying again.');
}

/**
 * The server's refusal for an Auctioneer lot that Auctioneer 2.0 gave to
 * someone else (owner, 2026-12-03: "Asset Insight releases the first person's
 * lock and closes their draft for that lot. It tells them 'This lot was
 * reassigned to …'"). By the time a phone sees it, the server has already
 * moved the lot's claim, its draft and every photo whose upload it had
 * confirmed to the new holder (assetinsight-backend
 * service/auctioneerReassignmentService.ts). It comes back from the draft's
 * cloud save, the report context and the submission, always as 409 with this
 * code, the owner's message and `toUserName`.
 */
export const AUCTIONEER_LOT_REASSIGNED = 'AUCTIONEER_LOT_REASSIGNED';

export type AuctioneerLotReassigned = { message: string; toUserName?: string };

/**
 * The refusal above, or null for any other error. Only the code is trusted:
 * the server sends it with 409 and nothing else uses it. A wrapper that copied
 * the code onto the error itself is accepted too.
 */
export function auctioneerLotReassigned(error: unknown): AuctioneerLotReassigned | null {
  const value = error as {
    code?: unknown;
    response?: { data?: { code?: unknown; error?: { code?: unknown }; message?: unknown; toUserName?: unknown } };
  } | null;
  const code = value?.response?.data?.code ?? value?.response?.data?.error?.code ?? value?.code;
  if (code !== AUCTIONEER_LOT_REASSIGNED) return null;
  const name = value?.response?.data?.toUserName;
  const toUserName = typeof name === 'string' && name.trim() && name.length <= 200 ? name.trim() : undefined;
  const fallback = `This lot was reassigned to ${toUserName || 'another user'}. Your draft and its photos were handed to them, so this copy is closed.`;
  // Only the server's own sentence or this one: never the generic 409 wording
  // auctioneerErrorMessage gives ("Refresh Incoming"), which would send the
  // person looking for a lot that is no longer theirs.
  const sent = value?.response?.data?.message;
  return {
    ...(toUserName ? { toUserName } : {}),
    message: typeof sent === 'string' && sent.trim()
      ? auctioneerErrorMessage({ response: { data: { message: sent } } }, fallback)
      : fallback,
  };
}

export function auctioneerErrorMessage(error: unknown, fallback: string): string {
  const value = error as {
    message?: unknown;
    response?: { status?: number; data?: { message?: unknown; error?: { message?: unknown } } };
  } | null;
  const status = value?.response?.status;
  const message =
    value?.response?.data?.message ?? value?.response?.data?.error?.message ?? value?.message;
  if (
    typeof message === 'string' &&
    message.trim() &&
    message.length < 500 &&
    !/https?:\/\/|localhost|127\.\d+\.\d+\.\d+|\[::1\]|status code|fetch failed|network error|timeout|ECONN|ENOTFOUND|<!doctype|<html|stack trace|is not a function|TypeError|SyntaxError/i.test(
      message
    )
  ) {
    return message.trim();
  }
  if (status === 401)
    return 'Your session has expired. Sign in again to load your assigned contracts.';
  if (status === 403)
    return 'Your account no longer has access to this work. Refresh Incoming or contact your administrator.';
  if (status === 409)
    return 'This assignment has changed. Refresh Incoming before continuing. Your saved reports and photos have not been removed.';
  if (
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (typeof message === 'string' && /could not reach|fetch failed/i.test(message))
  ) {
    return 'The server could not connect to Auctioneer. Retry shortly; if this continues, contact your administrator. Your saved reports and photos are unchanged.';
  }
  return fallback;
}
