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

export const AUCTIONEER_LOT_REASSIGNED = 'AUCTIONEER_LOT_REASSIGNED';

export type AuctioneerLotReassigned = { message: string; toUserName?: string };

/** The server rejects an old assignee with 409. Some callers preserve only its error code. */
export function auctioneerLotReassigned(error: unknown): AuctioneerLotReassigned | null {
  const value = error as {
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown; data?: { code?: unknown; error?: { code?: unknown }; message?: unknown; toUserName?: unknown } };
  } | null;
  const status = value?.response?.status ?? value?.status;
  const code = value?.response?.data?.code ?? value?.response?.data?.error?.code ?? value?.code;
  if (code !== AUCTIONEER_LOT_REASSIGNED || (status != null && status !== 409)) return null;
  const name = value?.response?.data?.toUserName;
  const toUserName = typeof name === 'string' && name.trim() && name.length <= 200 ? name.trim() : undefined;
  const fallback = `This lot was reassigned to ${toUserName || 'another user'}. Refresh Incoming to see your current assignments.`;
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

/**
 * One arrival send carries up to 100 MB of photos (owner, 2026-12-10), the
 * same as the server's own check. The production gateway (nginx
 * client_max_body_size) must allow a little more than that; it stops a larger
 * request before the server with no readable answer. Until 2026-12-10 the
 * gateway stopped anything over 32 MB.
 */
export const ARRIVAL_SEND_GATEWAY_LIMIT_BYTES = 100 * 1024 * 1024;

const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
const NO_MESSAGE = '\u0000';

/**
 * Arrival photos (owner, 2026-12-09): say what went wrong, not only that it
 * did. The server's own reason first; then too large, timed out, connection
 * lost, or the error number.
 */
export function arrivalPhotoSendErrorMessage(
  error: unknown,
  selection: { count: number; bytes?: number }
): string {
  const kept = 'Your photos are kept on this device.';
  const known = auctioneerErrorMessage(error, NO_MESSAGE);
  if (known !== NO_MESSAGE) return known;
  const value = (error ?? {}) as {
    isAxiosError?: unknown;
    request?: unknown;
    response?: { status?: unknown };
    code?: unknown;
    message?: unknown;
  };
  const transport = value.isAxiosError === true || value.request != null || value.response != null;
  const status = typeof value.response?.status === 'number' ? value.response.status : undefined;
  const message = typeof value.message === 'string' ? value.message : '';
  const photos = `${selection.count} photo${selection.count === 1 ? '' : 's'}`;
  const tooBig = typeof selection.bytes === 'number' && selection.bytes > ARRIVAL_SEND_GATEWAY_LIMIT_BYTES;
  if (transport && (status === 413 || (status === undefined && tooBig))) {
    return `${tooBig
      ? `These ${photos} are ${megabytes(selection.bytes as number)} together, more than the server accepts in one send (${megabytes(ARRIVAL_SEND_GATEWAY_LIMIT_BYTES)}).`
      : `These ${photos} are too large to send together.`} They were not sent. Retake them with the in-app Camera, whose photos are much smaller, or send fewer photos: each arrival request takes one set of photos. ${kept}`;
  }
  if (transport && status === undefined && (value.code === 'ETIMEDOUT' || /timeout|timed out/i.test(message))) {
    return `Sending took longer than 10 minutes and was stopped, so the photos are not confirmed. Check the lot in Incoming: if the photos are not there, send again on a stronger connection. ${kept}`;
  }
  if (transport && status === undefined) {
    return `The connection was lost while sending, so the photos are not confirmed. Check the lot in Incoming: if the photos are not there, send again on a stronger Wi-Fi or mobile data connection. ${kept}`;
  }
  if (status !== undefined) {
    return `The server did not confirm the photos (error ${status}). Check the lot in Incoming before sending again: the photos may have arrived. ${kept}`;
  }
  return `${kept} Check the lot in Incoming before sending again; the previous upload may have arrived.`;
}
