import { allowsCloudDraft, setDraftCaptureMode } from './offlineDraftPolicy';
import { pauseActiveUploads } from './uploadCancellation';

jest.mock('./uploadCancellation', () => ({ pauseActiveUploads: jest.fn() }));

const draft = (id: string) => ({ id, type: 'asset', captureMode: 'online', formData: { contractNo: '826105' } } as any);

it('an explicit Online choice lifts the hold that Offline put on the draft', () => {
  expect(allowsCloudDraft(draft('switching'))).toBe(true);
  setDraftCaptureMode('switching', 'offline');
  expect(pauseActiveUploads).toHaveBeenCalledWith('offline_mode');
  expect(allowsCloudDraft(draft('switching'))).toBe(false);
  setDraftCaptureMode('switching', 'online');
  expect(allowsCloudDraft(draft('switching'))).toBe(true);
});

it('lifting the hold does not override the draft\'s saved Offline mark', () => {
  setDraftCaptureMode('saved-offline', 'online');
  expect(allowsCloudDraft({ ...draft('saved-offline'), manualSubmissionRequired: true })).toBe(false);
  expect(allowsCloudDraft({ ...draft('saved-offline'), captureMode: 'offline' })).toBe(false);
});
