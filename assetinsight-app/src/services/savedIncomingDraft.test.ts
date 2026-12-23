import { pickSavedIncomingDraft } from './savedIncomingDraft';
import type { OfflineReportDraft } from './autoSaveService';
import type { AuctioneerWorkItemSetup } from './auctioneerService';

jest.mock('./offlineCaptureStore', () => ({ __esModule: true, default: { listDrafts: jest.fn() } }));

const setup = {
  workItemId: 'work-1',
  clientSubmissionId: 'auctioneer2-1',
  reportType: 'asset',
  status: 'claimed',
  contract: { id: 'contract-1', contractNo: '826144' },
} as AuctioneerWorkItemSetup;

const draft = (id: string, photos: number, updatedAt: string, extra: Partial<OfflineReportDraft> = {}): OfflineReportDraft => ({
  id,
  type: 'asset',
  title: 'Client',
  contractNo: '826144',
  submissionState: 'local',
  createdAt: updatedAt,
  updatedAt,
  activeLotIdx: 0,
  formData: { auctioneerWorkItemId: 'work-1', clientSubmissionId: 'auctioneer2-1', contractNo: '826144' },
  lots: [{ id: `${id}-lot`, mainImages: Array.from({ length: photos }, (_, i) => `photo-${i}`), extraImages: [], videoFiles: [], coverIndex: 0 }],
  ...extra,
} as OfflineReportDraft);

describe('pickSavedIncomingDraft', () => {
  it('picks the capture with photos over newer empty forms for the same assignment', () => {
    const drafts = [
      draft('empty-748', 0, '2026-12-16T13:48:07Z'),
      draft('empty-745', 0, '2026-12-16T13:44:59Z'),
      draft('capture', 1284, '2026-12-15T21:09:51Z'),
    ];
    expect(pickSavedIncomingDraft(drafts, setup, 'asset')).toBe('capture');
  });

  it('counts extra photos and videos as well as main photos', () => {
    const withVideo = draft('video', 0, '2026-12-15T10:00:00Z', {
      lots: [{ id: 'l', mainImages: ['a'], extraImages: ['b'], videoFiles: ['v'], coverIndex: 0 }],
    });
    expect(pickSavedIncomingDraft([draft('two', 2, '2026-12-16T10:00:00Z'), withVideo], setup, 'asset')).toBe('video');
  });

  it('takes the newest when the drafts hold the same number of photos', () => {
    const drafts = [draft('older', 0, '2026-12-15T10:00:00Z'), draft('newer', 0, '2026-12-16T10:00:00Z')];
    expect(pickSavedIncomingDraft(drafts, setup, 'asset')).toBe('newer');
  });

  it.each([
    ['another work item', { formData: { auctioneerWorkItemId: 'work-2', clientSubmissionId: 'auctioneer2-1', contractNo: '826144' } }],
    ['another upload ID', { formData: { auctioneerWorkItemId: 'work-1', clientSubmissionId: 'cv-mobile-1', contractNo: '826144' } }],
    ['another contract', { formData: { auctioneerWorkItemId: 'work-1', clientSubmissionId: 'auctioneer2-1', contractNo: '826145' } }],
    ['another form type', { type: 'lotListing' as const }],
    ['a sent draft', { submissionState: 'submitted' as const }],
    ['an accepted draft', { submissionState: 'accepted' as const }],
    ['a discarded draft', { submissionState: 'discarded' as const }],
    ['an Arrival Photos capture', { formData: { auctioneerWorkItemId: 'work-1', clientSubmissionId: 'auctioneer2-1', contractNo: '826144', capturePurpose: 'arrivalPhotos' } }],
  ])('never reopens %s', (_label, extra) => {
    expect(pickSavedIncomingDraft([draft('other', 50, '2026-12-16T10:00:00Z', extra as Partial<OfflineReportDraft>)], setup, 'asset')).toBeUndefined();
  });

  it('keeps a paused or failed upload so it can be resumed', () => {
    expect(pickSavedIncomingDraft([draft('paused', 10, '2026-12-16T10:00:00Z', { submissionState: 'paused' })], setup, 'asset')).toBe('paused');
    expect(pickSavedIncomingDraft([draft('failed', 10, '2026-12-16T10:00:00Z', { submissionState: 'failed' })], setup, 'asset')).toBe('failed');
  });

  it('returns nothing when the phone has no draft for the assignment', () => {
    expect(pickSavedIncomingDraft([], setup, 'asset')).toBeUndefined();
  });
});

describe('matching the current Schedule A layout', () => {
  const schedule = { ...setup, kind: 'scheduleA', lots: [{ sourceKey: 'a', lotId: 'a' }] } as AuctioneerWorkItemSetup;
  const valid = draft('valid', 2, '2026-12-15T12:00:00Z');
  valid.lots[0].id = 'auctioneer-work-1-1';
  valid.lots[0].mode = 'single_lot';

  it.each(['changed ID', 'changed mode', 'extra lot'])('skips a larger draft with this change: %s', (change) => {
    const stale = draft('stale', 12, '2026-12-16T12:00:00Z');
    stale.lots[0].id = change === 'changed ID' ? 'other' : valid.lots[0].id;
    stale.lots[0].mode = change === 'changed mode' ? 'per_item' : 'single_lot';
    if (change === 'extra lot') stale.lots.push({ ...stale.lots[0], id: 'auctioneer-work-1-2' });
    expect(pickSavedIncomingDraft([stale, valid], schedule, 'asset')).toBe('valid');
    expect(() => pickSavedIncomingDraft([stale], schedule, 'asset')).toThrow(/Schedule A/);
  });

  it('reopens a capture with lots added beside the assigned one, whatever the contract says now', () => {
    const capture = draft('added', 3, '2026-12-16T12:00:00Z');
    capture.lots = [{ ...valid.lots[0], mainImages: [] }, { ...capture.lots[0], id: 'auctioneer-work-1-added-1-a', mode: 'single_lot' }];
    expect(pickSavedIncomingDraft([capture, valid], schedule, 'asset')).toBe('added');
    expect(pickSavedIncomingDraft([capture, valid], { ...schedule, unknownNumberOfLots: true }, 'asset')).toBe('added');
  });

  it('does not hide an incompatible capture behind an empty matching form', () => {
    const empty = { ...valid, lots: [{ ...valid.lots[0], mainImages: [] }] };
    const stale = draft('stale', 12, '2026-12-16T12:00:00Z');
    expect(() => pickSavedIncomingDraft([stale, empty], schedule, 'asset')).toThrow(/Schedule A/);
  });

  it('preserves a paused 78-lot capture over empty reopens', () => {
    const capture = draft('paused', 0, '2026-12-15T12:00:00Z', { submissionState: 'paused' });
    capture.lots = Array.from({ length: 78 }, (_, i) => ({
      ...capture.lots[0], id: 'lot-' + i,
      mainImages: Array.from({ length: i < 36 ? 17 : 16 }, (_, j) => 'photo-' + i + '-' + j),
    }));
    const empty = draft('empty', 0, '2026-12-16T12:00:00Z');
    expect(pickSavedIncomingDraft([empty, capture], setup, 'asset')).toBe('paused');
    expect(capture.lots.flatMap(lot => lot.mainImages)).toHaveLength(1284);
  });
});
