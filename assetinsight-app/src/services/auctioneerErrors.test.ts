import {
  arrivalPhotoSendErrorMessage,
  auctioneerErrorMessage,
  auctioneerLotReassigned,
  auctioneerReopenErrorMessage,
  auctioneerReopenReason,
  auctioneerReopenReasons,
} from './auctioneerErrors';

const fallback = 'Could not load assigned contracts. Check your connection and retry.';

it('preserves useful provider instructions', () => {
  expect(
    auctioneerErrorMessage(
      {
        response: {
          status: 409,
          data: {
            message: 'This contract is now assigned to another appraiser. Refresh Incoming.',
          },
        },
      },
      fallback
    )
  ).toBe('This contract is now assigned to another appraiser. Refresh Incoming.');
});

it.each(Object.keys(auctioneerReopenReasons))('explains Re-Open refusal %s without exposing its transport code', (code) => {
  const result = auctioneerReopenErrorMessage({ response: { status: 409, data: { code, message: 'Request failed with status code 409' } } });
  expect(result).toBe(auctioneerReopenReasons[code]);
  expect(result).not.toMatch(/409|LOTS_CLOSING_STARTED|EVENT_CLOSED|PROPOSAL_REVIEWED|REVOKED|NO_GRANT|AMBIGUOUS_REOPEN_USER/);
});

it.each(['__proto__', 'constructor', 'toString', 'UNKNOWN_REOPEN_CODE'])('keeps inherited or unknown Re-Open reason %s out of rendered output', (code) => {
  expect(auctioneerReopenReason(code)).toBeUndefined();
  expect(auctioneerReopenErrorMessage({ response: { status: 409, data: { code, message: 'Request failed with status code 409' } } })).toBe(
    'This assignment has changed. Refresh Incoming before continuing. Your saved reports and photos have not been removed.'
  );
});

it.each([
  'http://127.0.0.1:3331/api/tasks',
  'https://private-upstream.example/api/tasks',
  'localhost:3331',
  'Request failed with status code 409',
  'Network Error',
  '<html>502 Bad Gateway</html>',
])('replaces transport diagnostics with recovery instructions: %s', (message) => {
  const result = auctioneerErrorMessage({ response: { status: 409, data: { message } } }, fallback);
  expect(result).toContain('assignment has changed');
  expect(result).not.toMatch(/https?:|localhost|status code|<html>/);
});

it('distinguishes an upstream server failure from the phone connection', () => {
  expect(
    auctioneerErrorMessage(
      { response: { status: 502, data: { message: 'fetch failed' } } },
      fallback
    )
  ).toContain('server could not connect');
  expect(auctioneerErrorMessage(new Error('Network Error'), fallback)).toBe(fallback);
});

it.each([null, undefined, {}, { message: {} }])(
  'handles missing or malformed errors without throwing %#',
  (error) => {
    expect(auctioneerErrorMessage(error, fallback)).toBe(fallback);
  }
);

// Owner, 2026-12-03: the server's refusal for a lot reassigned in Auctioneer 2.0.
describe('auctioneerLotReassigned', () => {
  const sent = 'This lot was reassigned to Bob. Your draft and its photos were handed to them, so this copy is closed.';

  it("reads the server's code, message and new holder", () => {
    expect(auctioneerLotReassigned({ response: { status: 409, data: { code: 'AUCTIONEER_LOT_REASSIGNED', message: sent, toUserName: ' Bob ', lotNumber: '157' } } }))
      .toEqual({ message: sent, toUserName: 'Bob' });
  });

  it('accepts the code copied onto the error by a wrapper', () => {
    expect(auctioneerLotReassigned(Object.assign(new Error(sent), { code: 'AUCTIONEER_LOT_REASSIGNED' }))?.message)
      .toBe('This lot was reassigned to another user. Refresh Incoming to see your current assignments.');
  });

  it.each([undefined, '', 'Request failed with status code 409', 'http://127.0.0.1:3000/api'])(
    'keeps the assignee in a safe fallback (message %p)',
    (message) => {
      const result = auctioneerLotReassigned({ response: { status: 409, data: { code: 'AUCTIONEER_LOT_REASSIGNED', message, toUserName: 'Bob' } } });
      expect(result?.message).toBe('This lot was reassigned to Bob. Refresh Incoming to see your current assignments.');
    }
  );

  it.each([
    null,
    undefined,
    new Error('Network Error'),
    { response: { status: 500, data: { code: 'AUCTIONEER_LOT_REASSIGNED' } } },
    { response: { status: 409, data: { code: 'AUCTIONEER_WORK_ITEM_NOT_OWNER', message: 'claimed by another user' } } },
    { response: { status: 409, data: { code: 'DRAFT_ALREADY_PROMOTED' } } },
  ])('is null for any other error %#', (error) => {
    expect(auctioneerLotReassigned(error)).toBeNull();
  });
});

describe('arrivalPhotoSendErrorMessage', () => {
  const MB = 1024 * 1024;
  const network = (extra: Record<string, unknown> = {}) => ({ isAxiosError: true, request: {}, message: 'Network Error', ...extra });

  it("keeps the server's own reason", () => {
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 413, data: {
      message: 'Send up to 60 photos, below 20 MB each and 100 MB total. Keep the photos and retry with a smaller selection.',
    } } }, { count: 9, bytes: 40 * MB })).toBe('Send up to 60 photos, below 20 MB each and 100 MB total. Keep the photos and retry with a smaller selection.');
  });

  it('says the photos are too large, with their size, when the gateway refuses them', () => {
    const message = arrivalPhotoSendErrorMessage(
      { isAxiosError: true, message: 'Request failed with status code 413', response: { status: 413, data: '<html>413 Request Entity Too Large</html>' } },
      { count: 9, bytes: 108 * MB }
    );
    expect(message).toContain('These 9 photos are 108 MB together, more than the server accepts in one send (100 MB).');
    expect(message).toContain('Retake them with the in-app Camera');
    expect(message).toContain('Your photos are kept on this device.');
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 413, data: '' } }, { count: 2 }))
      .toContain('These 2 photos are too large to send together.');
  });

  it('calls a dropped send of a too-large selection too large', () => {
    expect(arrivalPhotoSendErrorMessage(network(), { count: 9, bytes: 108 * MB }))
      .toContain('These 9 photos are 108 MB together');
  });

  it('says the connection was lost, or the send timed out, for a small selection', () => {
    expect(arrivalPhotoSendErrorMessage(network(), { count: 9, bytes: 2 * MB }))
      .toContain('The connection was lost while sending');
    expect(arrivalPhotoSendErrorMessage(network({ code: 'ECONNABORTED', message: 'timeout of 600000ms exceeded' }), { count: 9, bytes: 2 * MB }))
      .toContain('Sending took longer than 10 minutes');
  });

  it('gives the error number for any other unreadable server answer', () => {
    expect(arrivalPhotoSendErrorMessage({ isAxiosError: true, response: { status: 520, data: '<html></html>' } }, { count: 3, bytes: MB }))
      .toContain('The server did not confirm the photos (error 520).');
  });

  it("keeps the app's own errors as they are", () => {
    expect(arrivalPhotoSendErrorMessage(new Error('Auctioneer did not confirm all arrival photos. Your local photos are kept. Check Incoming before sending again.'), { count: 9, bytes: 45 * MB }))
      .toBe('Auctioneer did not confirm all arrival photos. Your local photos are kept. Check Incoming before sending again.');
  });
});
