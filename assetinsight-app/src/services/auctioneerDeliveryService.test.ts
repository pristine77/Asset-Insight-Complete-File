import api from './api';
import service, {
  auctioneerDeliveryErrorMessage,
  changeableReportTarget,
  reportTypeChangeErrorMessage,
  deliveryMatchesReport,
  parseAuctioneerDelivery,
  type AuctioneerDeliverySummary,
} from './auctioneerDeliveryService';
import { invalidateAuthOperations } from './authSessionOperation';

jest.mock('./api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn() } }));

const fixture = (overrides: Partial<AuctioneerDeliverySummary> = {}): AuctioneerDeliverySummary => ({
  workItemId: 'work/1', reportId: 'report-1', reportModel: 'AssetReport', reportType: 'asset',
  contractId: 'contract-1', contractNo: '94677', accessRevision: 42,
  state: 'ready', canSend: true, canCompleteContract: true, contractCompletionScope: 'user',
  ...overrides,
});
const envelope = (data: unknown) => ({ data: { success: true, data } });
const deferred = () => {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
};
beforeEach(() => jest.clearAllMocks());

it('loads owner-scoped deliveries without inventing client ownership or platform queries', async () => {
  jest.mocked(api.get).mockResolvedValue(envelope([fixture(), fixture({ workItemId: 'lot-work', reportId: 'lot-report', reportModel: 'LotListing', reportType: 'lotListing' })]));
  const result = await service.getDeliveries();
  expect(api.get).toHaveBeenCalledWith('/auctioneer/deliveries');
  expect(result).toHaveLength(2);
  expect(result[0]).toMatchObject({ reportId: 'report-1', accessRevision: 42 });
});

it.each([
  { success: false, data: [] },
  { data: [] },
  { success: true, data: {} },
  { success: true, data: [fixture(), fixture()] },
  { success: true, data: [{ ...fixture(), canSend: 'true' }] },
])('rejects incomplete, negative or duplicate list responses %#', async (data) => {
  jest.mocked(api.get).mockResolvedValue({ data });
  await expect(service.getDeliveries()).rejects.toThrow('could not be verified');
});

it('matches only exact report identity and matching family, not contract number or legacy aliases', () => {
  expect(deliveryMatchesReport(fixture(), 'report-1', 'AssetReport')).toBe(true);
  expect(deliveryMatchesReport(fixture(), 'other-report', 'AssetReport')).toBe(false);
  expect(deliveryMatchesReport(fixture(), 'report-1', 'LotListing')).toBe(false);
  expect(deliveryMatchesReport(fixture({ reportType: 'lotListing' }), 'report-1', 'AssetReport')).toBe(false);
});

it.each([
  { reportModel: null }, { reportType: 'lotListing' }, { state: 'completed' },
  { workItemId: '' }, { reportId: { _id: 'report-1' } }, { contractId: '' },
  { accessRevision: -1 }, { accessRevision: 1.5 }, { accessRevision: true },
  { canSend: undefined }, { destination: 'PublicAuction' },
  { contractTaskCompleted: 'false' }, { contractCompletionScope: 'everybody' },
  { sentAt: 'not-a-date' }, { error: {} },
])('does not accept a malformed delivery or inferred identity %#', (override) => {
  expect(() => parseAuctioneerDelivery({ ...fixture(), ...override })).toThrow('could not be verified');
});

it('keeps numeric zero revision and optional legacy nulls without copying provider extras', () => {
  const result = parseAuctioneerDelivery({
    ...fixture({ accessRevision: 0 }), destination: null, reportStatus: null, releaseStatus: null,
    sentAt: null, contractClosedAt: null, contractTaskCompleted: null,
    reconciliation: { reason: 'https://internal.example/private' }, secret: 'not-public',
  });
  expect(result.accessRevision).toBe(0);
  expect(result).not.toHaveProperty('secret');
  expect(result).not.toHaveProperty('reconciliation');
  expect(result).not.toHaveProperty('sentAt');
});

// owner 2026-12-19 ("let the report go through"): notes and the open part
// are kept only on a sent delivery, and a bad value never hides the delivery.
it('keeps notes and the open part only on a sent delivery', () => {
  const note = "Lot number 82 is already used by another lot in Auctioneer, so this lot went in under Auctioneer's own number.";
  const sent = parseAuctioneerDelivery({ ...fixture({ state: 'sent', canSend: false }), partLeftOpen: true, notes: [note, '', 7, 'x'.repeat(601)] });
  expect(sent).toMatchObject({ state: 'sent', partLeftOpen: true, notes: [note] });
  const failed = parseAuctioneerDelivery({ ...fixture({ state: 'failed' }), partLeftOpen: true, notes: [note] });
  expect(failed.partLeftOpen).toBeUndefined();
  expect(failed.notes).toBeUndefined();
  expect(parseAuctioneerDelivery({ ...fixture({ state: 'sent', canSend: false }), notes: 'not a list' }).notes).toBeUndefined();
});

// owner 2026-12-26: a lot the office deleted in Auctioneer, or pushed again.
it('keeps a deleted or pushed-again lot only on a failed delivery', () => {
  const failed = fixture({ state: 'failed', canSend: false });
  expect(parseAuctioneerDelivery({ ...failed, lotRemoved: { inIncoming: true } }).lotRemoved).toBe(true);
  expect(parseAuctioneerDelivery({ ...failed, canSend: true, lotPushedAgain: true }).lotPushedAgain).toBe(true);
  for (const value of [{ ...failed, lotRemoved: 'yes', lotPushedAgain: 1 }, { ...fixture({ state: 'sent', canSend: false }), lotRemoved: {}, lotPushedAgain: true }]) {
    expect(parseAuctioneerDelivery(value)).not.toHaveProperty('lotRemoved');
    expect(parseAuctioneerDelivery(value)).not.toHaveProperty('lotPushedAgain');
  }
});

it('gets a fresh status through the encoded protected path and validates its immutable context', async () => {
  jest.mocked(api.get).mockResolvedValue(envelope(fixture({ state: 'sent', canSend: false })));
  await expect(service.getDelivery('work/1', fixture())).resolves.toMatchObject({ state: 'sent' });
  expect(api.get).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1');
});

it.each([
  { workItemId: 'other-work' }, { reportId: 'other-report' }, { contractId: 'other-contract' },
  { reportModel: 'LotListing', reportType: 'lotListing' }, { accessRevision: 43 }, { accessRevision: '42' },
])('rejects status responses for a different work, report, contract or epoch %#', async (override) => {
  jest.mocked(api.get).mockResolvedValue(envelope({ ...fixture(), ...override }));
  await expect(service.getDelivery('work/1', fixture())).rejects.toThrow('could not be verified');
});

it.each(['queued', 'sending', 'sent'] as const)('acknowledges the verified %s state without claiming earlier remote success', async (state) => {
  jest.mocked(api.post).mockResolvedValue(envelope(fixture({ state, canSend: false })));
  await expect(service.sendDelivery(fixture(), { destination: 'LottingBoard' })).resolves.toMatchObject({ state });
  expect(api.post).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1/send', {
    destination: 'LottingBoard', completeContract: false,
  }, { skipAuthRefreshReplay: true });
  expect(api.post).toHaveBeenCalledTimes(1);
});

it('sends the operations note and close choice explicitly without client actor fields', async () => {
  jest.mocked(api.post).mockResolvedValue(envelope(fixture({ state: 'queued', canSend: false })));
  await service.sendDelivery(fixture(), { destination: 'OpToDoBoard', opTaskDescription: '  Inspect the tractor  ', completeContract: true });
  expect(api.post).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1/send', {
    destination: 'OpToDoBoard', opTaskDescription: 'Inspect the tractor', completeContract: true,
  }, { skipAuthRefreshReplay: true });
});

it.each([
  [{ destination: 'OpToDoBoard', opTaskDescription: '  ' }, 'Add an Operations'],
  [{ destination: 'OpToDoBoard', opTaskDescription: 'x'.repeat(2001) }, '2,000'],
  [{ destination: 'other' }, 'Choose the Posting'],
  [{ destination: 'LottingBoard', completeContract: 'true' }, 'Choose whether'],
])('validates outbound choices before making a mutation %#', async (input, message) => {
  await expect(service.sendDelivery(fixture(), input as never)).rejects.toThrow(message);
  expect(api.post).not.toHaveBeenCalled();
});

it.each(['not_ready', 'queued', 'sending', 'needs_reconciliation', 'sent'] as const)('does not send while state is %s', async (state) => {
  await expect(service.sendDelivery(fixture({ state }), { destination: 'LottingBoard' })).rejects.toThrow('not ready');
  expect(api.post).not.toHaveBeenCalled();
});

it('honors fresh canSend and canCompleteContract decisions', async () => {
  await expect(service.sendDelivery(fixture({ canSend: false }), { destination: 'LottingBoard' })).rejects.toThrow('not ready');
  await expect(service.sendDelivery(fixture({ canCompleteContract: false }), { destination: 'LottingBoard', completeContract: true })).rejects.toThrow('cannot close');
  expect(api.post).not.toHaveBeenCalled();
});

it('requires an explicit capability before asking to close a contract', async () => {
  await expect(service.sendDelivery(fixture({ canCompleteContract: undefined }), {
    destination: 'LottingBoard', completeContract: true,
  })).rejects.toThrow('cannot close');
  expect(api.post).not.toHaveBeenCalled();
});

it.each([
  { destination: undefined, completeContract: false },
  { destination: 'LottingBoard', completeContract: undefined },
])('never invents missing original settings for a failed retry %#', async (override) => {
  await expect(service.sendDelivery(fixture({ state: 'failed', ...override } as never), {
    destination: 'LottingBoard', completeContract: false,
  })).rejects.toThrow('original delivery settings could not be verified');
  expect(api.post).not.toHaveBeenCalled();
});

it('retries the original saved settings and delivery identity rather than creating another delivery', async () => {
  const prior = fixture({ state: 'failed', destination: 'OpToDoBoard', opTaskDescription: 'Review engine', completeContract: true });
  jest.mocked(api.post).mockResolvedValue(envelope({ ...prior, state: 'queued', canSend: false }));
  await service.sendDelivery(prior, { destination: 'OpToDoBoard', opTaskDescription: 'Review engine', completeContract: true });
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1/send', {
    destination: 'OpToDoBoard', opTaskDescription: 'Review engine', completeContract: true,
  }, { skipAuthRefreshReplay: true });
});

it.each([
  { destination: 'LottingBoard', completeContract: true },
  { destination: 'OpToDoBoard', opTaskDescription: 'Different note', completeContract: true },
  { destination: 'OpToDoBoard', opTaskDescription: 'Review engine', completeContract: false },
])('refuses changed failed-delivery settings before sending %#', async (input) => {
  const prior = fixture({ state: 'failed', destination: 'OpToDoBoard', opTaskDescription: 'Review engine', completeContract: true });
  await expect(service.sendDelivery(prior, input as never)).rejects.toThrow('original delivery');
  expect(api.post).not.toHaveBeenCalled();
});

it.each([
  { reportId: 'other-report' }, { workItemId: 'other-work' }, { accessRevision: 43 },
  { accessRevision: undefined }, { state: 'ready' }, { state: 'failed' },
])('does not accept a false or mismatched send receipt %#', async (override) => {
  jest.mocked(api.post).mockResolvedValue(envelope({ ...fixture({ state: 'queued', canSend: false }), ...override }));
  await expect(service.sendDelivery(fixture(), { destination: 'LottingBoard' })).rejects.toThrow('could not be verified');
  expect(api.post).toHaveBeenCalledTimes(1);
});

it.each([
  [{ externalLotId: '  upstream-lot  ' }, { externalLotId: 'upstream-lot' }],
  [{ confirmNotCreated: true }, { confirmNotCreated: true }],
])('reconciles only the same work receipt and leaves an explicit retry rather than auto sending %#', async (input, body) => {
  const prior = fixture({ state: 'needs_reconciliation', canSend: false });
  jest.mocked(api.post).mockResolvedValue(envelope(fixture({ state: 'failed' })));
  await expect(service.reconcileDelivery(prior, input as never)).resolves.toMatchObject({ state: 'failed' });
  expect(api.post).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1/reconcile', body, { skipAuthRefreshReplay: true });
  expect(api.post).toHaveBeenCalledTimes(1);
});

it.each([{}, { externalLotId: 'lot', confirmNotCreated: true }, { externalLotId: '  ' }, { confirmNotCreated: false }])('refuses ambiguous reconciliation choice %#', async (input) => {
  await expect(service.reconcileDelivery(fixture({ state: 'needs_reconciliation' }), input as never)).rejects.toThrow('choose only one');
  expect(api.post).not.toHaveBeenCalled();
});

it('never automatically replays a failed or lost send response', async () => {
  jest.mocked(api.post).mockRejectedValue(new Error('Network Error'));
  await expect(service.sendDelivery(fixture(), { destination: 'LottingBoard' })).rejects.toThrow('Sending was not confirmed');
  expect(api.post).toHaveBeenCalledTimes(1);
});

it.each(['list', 'status', 'send', 'reconcile'] as const)('rejects late %s results after account change', async (action) => {
  const pending = deferred();
  jest.mocked(api.get).mockReturnValue(pending.promise as never);
  jest.mocked(api.post).mockReturnValue(pending.promise as never);
  const request = action === 'list' ? service.getDeliveries() :
    action === 'status' ? service.getDelivery('work/1', fixture()) :
    action === 'send' ? service.sendDelivery(fixture(), { destination: 'LottingBoard' }) :
    service.reconcileDelivery(fixture({ state: 'needs_reconciliation' }), { confirmNotCreated: true });
  const outcome = request.catch((error) => error);
  invalidateAuthOperations();
  pending.resolve(envelope(action === 'list' ? [fixture()] : fixture({ state: action === 'reconcile' ? 'failed' : 'queued', canSend: false })));
  await expect(outcome).resolves.toMatchObject({ code: 'ERR_CANCELED' });
});

it('suppresses a late failure from a previous account as well as a success', async () => {
  const pending = deferred();
  jest.mocked(api.post).mockReturnValue(pending.promise as never);
  const outcome = service.sendDelivery(fixture(), { destination: 'LottingBoard' }).catch((error) => error);
  invalidateAuthOperations();
  pending.reject({ response: { status: 409, data: { message: 'Old private contract failure' } } });
  await expect(outcome).resolves.toMatchObject({ code: 'ERR_CANCELED' });
});

it.each([
  'Request failed with status code 409', 'Network Error', 'fetch failed',
  'Cannot reach http://127.0.0.1:3331/private', '<html>Provider error</html>',
  'TypeError: credentials is not a function',
])('sanitizes transport/provider diagnostics in stored and immediate errors: %s', (message) => {
  expect(auctioneerDeliveryErrorMessage({ message }, 'Safe recovery guidance')).toBe('Safe recovery guidance');
  expect(parseAuctioneerDelivery(fixture({ error: message })).error).toContain('needs attention');
});

// Owner 2026-12-17 (826258): the real reason everywhere, including the server's timeout sentence.
it.each([
  'Auctioneer 2.0 did not respond before the timeout.',
  'Auctioneer 2.0 rejected the request with status 409: Lot 1515 is already linked to another Asset Insight report.',
])('shows the server\'s own reason: %s', (message) => {
  expect(auctioneerDeliveryErrorMessage({ response: { status: 502, data: { message } } })).toBe(message);
  expect(parseAuctioneerDelivery(fixture({ error: message })).error).toBe(message);
});

it('preserves the real safe business refusal instead of exposing an HTTP code', async () => {
  const message = 'The Asset Listing must be approved, released, and have all required files before sending.';
  jest.mocked(api.post).mockRejectedValue({ response: { status: 409, data: { code: 'delivery_not_ready', message } }, message: 'Request failed with status code 409' });
  await expect(service.sendDelivery(fixture(), { destination: 'LottingBoard' })).rejects.toThrow(message);
});

it('does not copy arbitrary transport messages even when they look like a short business message', async () => {
  jest.mocked(api.post).mockRejectedValue(new Error('ERR_NETWORK'));
  const error = await service.sendDelivery(fixture(), { destination: 'LottingBoard' }).catch((failure) => failure);
  expect(error.message).toContain('Sending was not confirmed');
  expect(auctioneerDeliveryErrorMessage(error)).toContain('Sending was not confirmed');
  expect(auctioneerDeliveryErrorMessage(new Error('Private transport diagnostics'), 'Safe fallback')).toBe('Safe fallback');
});

it('preserves safe stored backend guidance while suppressing private diagnostics', () => {
  expect(parseAuctioneerDelivery(fixture({ error: 'The delivery must be reconciled before retrying.' })).error).toBe('The delivery must be reconciled before retrying.');
});

// owner 2026-10-28: Auctioneer 2.0 refuses a lot without a valid Schedule A item.
// Its reason must reach the person exactly as written, not a generic message.
it.each([
  'SCHEDULE_A_ITEM_REQUIRED: Choose which Schedule A item this lot belongs to, then send it again.',
  'SCHEDULE_A_ITEM_NOT_SEVERAL_LOTS: The chosen Schedule A item is not marked Several lots in Auctioneer 2.0. Ask the office to tick it.',
])('keeps a stored Schedule A refusal unchanged: %s', (error) => {
  expect(parseAuctioneerDelivery(fixture({ state: 'failed', error })).error).toBe(error);
});

it('keeps the queue refusal message when Send is refused for a missing Schedule A item', async () => {
  const message = 'Choose which Schedule A item this lot belongs to.';
  jest.mocked(api.post).mockRejectedValue({
    response: { status: 409, data: { success: false, code: 'AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED', message } },
    message: 'Request failed with status code 409',
  });
  const error = await service.sendDelivery(fixture(), { destination: 'LottingBoard' }).catch((failure) => failure);
  expect(error.message).toBe(message);
  expect(auctioneerDeliveryErrorMessage(error)).toBe(message);
});

// owner 2026-10-28: a Proposal list is never closed from Asset Insight; it
// leaves Auctioneer's queue once every listed item is back.
describe('Proposal list deliveries', () => {
  const list = (proposalReturn: unknown, fields: Record<string, unknown> = {}) =>
    ({ ...fixture({ canCompleteContract: false }), proposalList: true, proposalReturn, ...fields }) as unknown as AuctioneerDeliverySummary;

  it('keeps the list marker and what the last send returned', () => {
    expect(parseAuctioneerDelivery(list({ returnedAt: '2026-10-28T15:00:00.000Z', itemCount: 3, remainsInAssetInsight: true })))
      .toMatchObject({ proposalList: true, canCompleteContract: false,
        proposalReturn: { returnedAt: '2026-10-28T15:00:00.000Z', itemCount: 3, remainsInAssetInsight: true } });
    expect(parseAuctioneerDelivery(list(null)).proposalReturn).toBeNull();
  });

  it('drops malformed optional fields instead of hiding the delivery', () => {
    expect(parseAuctioneerDelivery(list({ returnedAt: 'yesterday', itemCount: -1, remainsInAssetInsight: 'yes' })).proposalReturn)
      .toEqual({ remainsInAssetInsight: null });
    const plain = parseAuctioneerDelivery({ ...fixture(), proposalList: 'yes', proposalReturn: { remainsInAssetInsight: true } } as any);
    expect(plain).not.toHaveProperty('proposalList');
    expect(plain).not.toHaveProperty('proposalReturn');
    expect(parseAuctioneerDelivery(fixture())).not.toHaveProperty('proposalList');
  });

  it('never asks Auctioneer to close a Proposal list, even if close were offered', async () => {
    await expect(service.sendDelivery(list(null, { canCompleteContract: true }), { destination: 'LottingBoard', completeContract: true }))
      .rejects.toThrow('closes in Auctioneer by itself');
    expect(api.post).not.toHaveBeenCalled();
    jest.mocked(api.post).mockResolvedValue(envelope({ ...list(null), state: 'queued' }));
    await service.sendDelivery(list(null), { destination: 'LottingBoard' });
    expect(api.post).toHaveBeenCalledWith('/auctioneer/deliveries/work%2F1/send',
      { destination: 'LottingBoard', completeContract: false }, { skipAuthRefreshReplay: true });
  });
});

describe('Change report type', () => {
  it('offers the other type only before Send', () => {
    expect(changeableReportTarget(fixture({ state: 'ready' }))).toBe('lotListing');
    expect(changeableReportTarget(fixture({ state: 'not_ready', reportModel: 'LotListing', reportType: 'lotListing' }))).toBe('asset');
    for (const state of ['queued', 'sending', 'failed', 'needs_reconciliation', 'sent'] as const) {
      expect(changeableReportTarget(fixture({ state }))).toBeNull();
    }
  });

  it('asks the server to change the job report and answers with the new report', async () => {
    jest.mocked(api.post).mockResolvedValue(envelope({
      workItemId: 'work/1', reportType: 'lotListing', reportId: 'listing-new', previousReportType: 'asset',
      previousReportId: 'report-1', alreadyChanged: false,
    }));

    const result = await service.changeReportType(fixture());

    expect(api.post).toHaveBeenCalledWith('/auctioneer/work-items/work%2F1/report-type',
      { reportType: 'lotListing', reportId: 'report-1' }, { skipAuthRefreshReplay: true, timeout: 60_000 });
    expect(result).toEqual({ workItemId: 'work/1', reportId: 'listing-new', reportType: 'lotListing', previousReportId: 'report-1' });
  });

  it.each([
    ['another type', { workItemId: 'work/1', reportType: 'asset', reportId: 'listing-new', previousReportId: 'report-1' }],
    ['no new report', { workItemId: 'work/1', reportType: 'lotListing', previousReportId: 'report-1' }],
    ['another job', { workItemId: 'work/2', reportType: 'lotListing', reportId: 'listing-new', previousReportId: 'report-1' }],
  ])('refuses an answer with %s', async (_label, data) => {
    jest.mocked(api.post).mockResolvedValue(envelope(data));
    await expect(service.changeReportType(fixture())).rejects.toThrow('The report type change could not be confirmed.');
  });

  it('never asks once Send was pressed', async () => {
    await expect(service.changeReportType(fixture({ state: 'failed' }))).rejects.toThrow('only be changed before Send');
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows the server's reason, and says when the server does not have the change yet", async () => {
    jest.mocked(api.post).mockRejectedValueOnce({ response: { status: 409, data: {
      code: 'report_type_change_sent', message: "The report type can't be changed after Send to Auctioneer.",
    } } });
    await expect(service.changeReportType(fixture())).rejects.toThrow("The report type can't be changed after Send to Auctioneer.");

    jest.mocked(api.post).mockRejectedValueOnce({ response: { status: 404, data: '<!DOCTYPE html><pre>Cannot POST</pre>' } });
    await expect(service.changeReportType(fixture())).rejects.toThrow("Changing the report type isn't available on the server yet.");
    expect(reportTypeChangeErrorMessage({ response: { status: 404, data: { code: 'work_item_not_found', message: 'Job not found.' } } }))
      .toBe('Job not found.');
  });
});

// owner 2026-12-11: a shared Proposal's reports go through its Originator; the server's refusal reaches the user as written.
it.each([
  ['auctioneer_proposal_send_to_originator', 'Pat Seller merges this Proposal and sends it to Auctioneer 2.0. Send your report to Pat Seller instead.'],
  ['auctioneer_proposal_sent_to_originator', 'You sent this report to Pat Seller to merge. Take it back first if you want to send it yourself.'],
  ['auctioneer_proposal_merge_first', 'Merge the reports sent to you first (Sam), then send the merged report.'],
  ['auctioneer_proposal_merge_again', 'Someone took their report back after you merged. Merge again so the merged report leaves it out.'],
])('shows the shared Proposal refusal %s as the server wrote it', async (code, message) => {
  jest.mocked(api.post).mockRejectedValue({ response: { status: 409, data: { success: false, code, message } } });
  const error = await service.sendDelivery(fixture(), { destination: 'LottingBoard' }).catch((cause: unknown) => cause);
  expect(error).toBeInstanceOf(Error);
  expect(auctioneerDeliveryErrorMessage(error)).toBe(message);
});

/*
   owner 2026-12-17: the close is offered on the last of a person's reports on
   a contract, and a sent report can close the part when none offered it.
*/
describe('close my part on the last report', () => {
  it('reads which other reports go first and drops malformed lot numbers', () => {
    expect(parseAuctioneerDelivery({ ...fixture({ canCompleteContract: false }), closeAfterOtherReports: { count: 2, lotNumbers: ['14', '', 7, 'x'.repeat(41), '15'] } }))
      .toMatchObject({ canCompleteContract: false, closeAfterOtherReports: { count: 2, lotNumbers: ['14', '15'] } });
    expect(parseAuctioneerDelivery({ ...fixture(), closeAfterOtherReports: { count: 0 } })).not.toHaveProperty('closeAfterOtherReports');
    expect(parseAuctioneerDelivery({ ...fixture(), closeAfterOtherReports: 'soon' })).not.toHaveProperty('closeAfterOtherReports');
  });

  it('closes the part of a sent report with its access revision and checks the receipt', async () => {
    const sent = fixture({ state: 'sent', canSend: false });
    jest.mocked(api.post).mockResolvedValue(envelope({ contractId: 'contract-1', closedAt: '2026-12-17T20:00:00.000Z', taskCompleted: false, alreadyCompleted: false, userStatus: 'completed' }));
    await expect(service.closeContractPart(sent)).resolves.toEqual({
      contractId: 'contract-1', closedAt: '2026-12-17T20:00:00.000Z', taskCompleted: false, userStatus: 'completed',
    });
    expect(api.post).toHaveBeenCalledWith('/auctioneer/contracts/contract-1/close-my-part', { accessRevision: 42 }, { skipAuthRefreshReplay: true, timeout: 30_000 });

    jest.mocked(api.post).mockResolvedValue(envelope({ contractId: 'other-contract', closedAt: '2026-12-17T20:00:00.000Z', taskCompleted: true }));
    await expect(service.closeContractPart(sent)).rejects.toThrow('Closing your part was not confirmed');
  });

  it('refuses to close from a report that is not sent, already closed or waiting for another report', async () => {
    for (const delivery of [
      fixture(),
      fixture({ state: 'sent', canSend: false, contractClosedAt: '2026-12-17T20:00:00.000Z' }),
      fixture({ state: 'sent', canSend: false, canCompleteContract: false }),
    ]) await expect(service.closeContractPart(delivery)).rejects.toThrow('cannot be closed from here');
    expect(api.post).not.toHaveBeenCalled();
  });
});
