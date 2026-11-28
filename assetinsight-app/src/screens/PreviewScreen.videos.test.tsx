/**
 * Lot Listing preview videos on the phone (2026-11-27), matching the website:
 * each lot shows its videos (camera clips included) and the owner can add
 * MP4/MOV videos, which the server stores like camera clips.
 */
import React from 'react';
import { Alert } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import PreviewScreen from './PreviewScreen';
import api from '../services/api';
import lotListingService from '../services/lotListingService';
import assignedApprovalService from '../services/assignedApprovalService';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('react-native/Libraries/Components/RefreshControl/RefreshControl', () => ({
  __esModule: true,
  default: (props: any) => {
    const View = require('react-native').View;
    return <View {...props} />;
  },
}));
jest.mock('@shopify/react-native-skia', () => ({
  Canvas: require('react-native').View, Group: require('react-native').View, Path: () => null, Skia: {}, ImageFormat: {},
}));
jest.mock('expo-file-system/legacy', () => ({ cacheDirectory: 'file:///cache/' }));
jest.mock('expo-sharing', () => ({}));
jest.mock('expo-image-picker', () => ({
  requestMediaLibraryPermissionsAsync: jest.fn(),
  launchImageLibraryAsync: jest.fn(),
  MediaTypeOptions: { Images: 'Images', Videos: 'Videos' },
}));
jest.mock('../utils/photoPickerAccess', () => ({ ensurePhotoPickerAccess: jest.fn(async () => true) }));
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn() } }));
jest.mock('../services/assetService', () => ({ __esModule: true, default: {} }));
jest.mock('../services/lotListingService', () => {
  const actual = jest.requireActual('../services/lotListingService');
  return {
    __esModule: true,
    default: { uploadPreviewLotVideos: jest.fn(), removePreviewLotVideo: jest.fn(), uploadPreviewLotImages: jest.fn() },
    isPreviewLotVideoAsset: actual.isPreviewLotVideoAsset,
    PREVIEW_LOT_VIDEO_MAX_BYTES: actual.PREVIEW_LOT_VIDEO_MAX_BYTES,
    PREVIEW_LOT_VIDEO_MAX_FILES: actual.PREVIEW_LOT_VIDEO_MAX_FILES,
  };
});
jest.mock('../services/assignedApprovalService', () => ({ __esModule: true, default: { getPreview: jest.fn(), uploadPreviewLotImages: jest.fn() } }));
jest.mock('../components/FarmlandValuationSummary', () => () => null);

const cameraClip = 'https://assetinsight.pro/uploads/lot-listing/videos/camera.mp4';
const added = 'https://assetinsight.pro/uploads/lot-listing/preview-additions/videos/abc/def.mp4';
const previewData = (videoUrls?: string[]) => ({
  contract_no: '95500',
  currency: 'CAD',
  lots: [{
    lot_id: 'stable-0', lot_number: '1', title: 'Pallet jack', description: 'Manual pallet jack',
    estimated_value: '200', image_indexes: [0], image_urls: ['https://assetinsight.pro/photo-0.jpg'],
    ...(videoUrls ? { video_urls: videoUrls } : {}),
    condition_report_selections: { condition: 'N/A', completeness: 'N/A', legal: 'N/A' },
  }],
});
const serve = (data: ReturnType<typeof previewData>) =>
  jest.mocked(api.get).mockImplementation(async (url) =>
    String(url).includes('category-specs')
      ? { data: { data: { specs: [] } } }
      : { data: { data: { status: 'preview', preview_data: data, imageUrls: ['https://assetinsight.pro/photo-0.jpg'] } } });
const pick = (assets: Partial<ImagePicker.ImagePickerAsset>[]) =>
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets } as any);
const clip = { uri: 'file:///cache/walk.mp4', fileName: 'walk.mp4', mimeType: 'video/mp4', type: 'video' as const, fileSize: 2_000_000 };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

it('shows a lot’s camera video and plays it in the shared player', async () => {
  serve(previewData([cameraClip]));
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  expect(await screen.findByText(/Videos \(1\)/)).toBeTruthy();
  // Listing Statistics counts videos beside Lots and Images.
  expect(screen.getByTestId('preview-video-count')).toHaveTextContent(/^1\s*Videos$/);
  expect(screen.queryByLabelText(cameraClip)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Play lot 1 video 1' }));
  expect(screen.getByLabelText(cameraClip)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Close video' }));
  expect(screen.queryByLabelText(cameraClip)).toBeNull();
});

it('adds a picked MP4 to the lot and shows it', async () => {
  serve(previewData());
  jest.mocked(lotListingService.uploadPreviewLotVideos).mockResolvedValue({
    message: 'Videos uploaded.', data: { preview_data: previewData([added]) },
  });
  pick([clip]);
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  expect(await screen.findByText(/Videos \(0\)/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Add video to lot 1' }));
  await waitFor(() => expect(lotListingService.uploadPreviewLotVideos).toHaveBeenCalledTimes(1));
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ mediaTypes: 'Videos', allowsMultipleSelection: true, selectionLimit: 5 }));
  expect(lotListingService.uploadPreviewLotVideos).toHaveBeenCalledWith(
    'listing-report', 'stable-0', [{ uri: clip.uri, name: 'walk.mp4', type: 'video/mp4' }],
    expect.objectContaining({ contract_no: '95500' }), expect.any(Function)
  );
  expect(await screen.findByText(/Videos \(1\)/)).toBeTruthy();
  expect(Alert.alert).toHaveBeenCalledWith('Videos added', expect.stringContaining('like camera videos'));
});

it.each([
  ['a photo', { ...clip, uri: 'file:///cache/p.jpg', fileName: 'p.jpg', mimeType: 'image/jpeg', type: 'image' as const }, 'Not added'],
  ['an oversized video', { ...clip, fileSize: 600 * 1024 * 1024 }, 'Video too large'],
])('refuses %s without uploading', async (_label, asset, title) => {
  serve(previewData());
  pick([asset]);
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Add video to lot 1' }));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(title, expect.any(String)));
  expect(lotListingService.uploadPreviewLotVideos).not.toHaveBeenCalled();
});

it('offers no Add video to an assigned approver', async () => {
  serve(previewData([cameraClip]));
  // Approvers load the preview through their own service, not the owner's endpoint.
  jest.mocked(assignedApprovalService.getPreview).mockResolvedValue({
    status: 'pending_approval', preview_data: previewData([cameraClip]), imageUrls: ['https://assetinsight.pro/photo-0.jpg'],
  } as any);
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" source="assignedApproval" onBack={jest.fn()} />);
  expect(await screen.findByText(/Videos \(1\)/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add video to lot 1' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove video 1 from lot 1' })).toBeNull();
});

it('uploads photos on the assigned approval route for a Lot Listing', async () => {
  const data = previewData();
  const photo = 'https://assetinsight.pro/photo-1.jpg';
  jest.mocked(assignedApprovalService.getPreview).mockResolvedValue({
    status: 'pending_approval', preview_data: data, imageUrls: data.lots[0].image_urls,
  } as any);
  jest.mocked(assignedApprovalService.uploadPreviewLotImages).mockResolvedValue({
    data: { preview_data: data, imageUrls: [...data.lots[0].image_urls, photo] },
  });
  const picked = { uri: 'file:///cache/p.jpg', fileName: 'p.jpg', mimeType: 'image/jpeg', type: 'image' as const };
  pick([picked]);
  await render(<PreviewScreen reportId="assigned-report" reportType="LotListing" mode="pending" source="assignedApproval" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByText('Add photos'));
  expect(assignedApprovalService.uploadPreviewLotImages).toHaveBeenCalledWith(
    'assigned-report', 'stable-0', [{ uri: picked.uri, name: picked.fileName, type: picked.mimeType }],
    expect.objectContaining({ contract_no: '95500' })
  );
  expect(lotListingService.uploadPreviewLotImages).not.toHaveBeenCalled();
  expect(Alert.alert).toHaveBeenCalledWith('Images added', expect.any(String));
});

it('removes a lot video after confirmation', async () => {
  serve(previewData([cameraClip]));
  jest.mocked(lotListingService.removePreviewLotVideo).mockResolvedValue({
    message: 'Video removed.', data: { preview_data: previewData([]) },
  });
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Remove video 1 from lot 1' }));
  const [title, message, buttons] = jest.mocked(Alert.alert).mock.calls[0];
  expect(title).toBe('Remove video');
  expect(message).toContain('no longer go into the listing files or YouTube');
  expect(lotListingService.removePreviewLotVideo).not.toHaveBeenCalled();
  await act(async () => { await buttons?.find((button) => button.style === 'destructive')?.onPress?.(); });
  expect(lotListingService.removePreviewLotVideo).toHaveBeenCalledWith(
    'listing-report', 'stable-0', cameraClip, expect.objectContaining({ contract_no: '95500' })
  );
  expect(await screen.findByText(/Videos \(0\)/)).toBeTruthy();
});

/*
 * Found on the S24 (2026-11-27): the app re-renders the preview with a new
 * onBack whenever the notification count changes. That used to reload the preview.
 * A video upload in flight then dropped its reply and stayed on "Adding 0%".
 */
it.each([
  ['an added video', { message: 'Videos uploaded.', data: { preview_data: previewData([added]) } }, /Videos \(1\)/, 'Videos added'],
  ['the server refusing', { response: { status: 404 } }, /Videos \(0\)/, 'Upload failed'],
])('shows %s when the back callback changes during the upload', async (_label, outcome, count, title) => {
  serve(previewData());
  let settle!: (value?: unknown) => void;
  const pending = new Promise((resolve, reject) => { settle = 'response' in outcome ? () => reject(outcome) : () => resolve(outcome); });
  jest.mocked(lotListingService.uploadPreviewLotVideos).mockReturnValue(pending as any);
  pick([clip]);
  const view = await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Add video to lot 1' }));
  expect(await screen.findByText('Uploading…')).toBeTruthy();
  // A new notification count: the app passes a new onBack, while the same report stays open.
  await view.rerender(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  expect(jest.mocked(api.get).mock.calls.filter(([url]) => String(url).includes('/preview'))).toHaveLength(1);
  await act(async () => { settle(); await Promise.resolve(); });
  expect(await screen.findByText(count)).toBeTruthy();
  expect(await screen.findByText('Add video')).toBeTruthy();
  expect(screen.queryByText('Uploading…')).toBeNull();
  expect(Alert.alert).toHaveBeenCalledWith(title, expect.any(String));
});

/*
 * A parent rerender must preserve an in-flight photo upload, too.
 */
it.each([
  ['added photos', { data: { preview_data: previewData(), imageUrls: ['https://assetinsight.pro/photo-0.jpg', 'https://assetinsight.pro/photo-1.jpg'] } }, 'Images added'],
  ['a refusal', { response: { status: 400, data: { message: 'This lot can accept 0 more photo(s).' } } }, 'Upload failed'],
])('finishes a photo upload with %s when the back callback changes during the upload', async (_label, outcome, title) => {
  serve(previewData());
  let settle!: () => void;
  const pending = new Promise((resolve, reject) => { settle = 'response' in outcome ? () => reject(outcome) : () => resolve(outcome); });
  jest.mocked(lotListingService.uploadPreviewLotImages).mockReturnValue(pending as any);
  pick([{ uri: 'file:///cache/p.jpg', fileName: 'p.jpg', mimeType: 'image/jpeg', type: 'image' }]);
  const view = await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  // Add photos hands its upload promise to the press, so the press finishes
  // only after the upload settles: start it, reload, settle, then await it.
  const pressing = fireEvent.press(await screen.findByText('Add photos'));
  expect(await screen.findByText('Adding')).toBeTruthy();
  await view.rerender(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  expect(jest.mocked(api.get).mock.calls.filter(([url]) => String(url).includes('/preview'))).toHaveLength(1);
  await act(async () => { settle(); await Promise.resolve(); });
  await pressing;
  expect(await screen.findByText('Add photos')).toBeTruthy();
  expect(screen.queryByText('Adding')).toBeNull();
  expect(Alert.alert).toHaveBeenCalledWith(title, expect.any(String));
});

it('keeps the second media action and refresh idle while the first picker is open', async () => {
  serve(previewData());
  let cancelPicker!: (result: ImagePicker.ImagePickerResult) => void;
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockReturnValueOnce(
    new Promise((resolve) => { cancelPicker = resolve; })
  );
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  const addVideo = await screen.findByRole('button', { name: 'Add video to lot 1' });
  await fireEvent.press(addVideo);
  await waitFor(() => expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1));
  await fireEvent.press(screen.getByText('Add photos'));
  await fireEvent(screen.getByTestId('preview-refresh'), 'refresh');
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
  expect(jest.mocked(api.get).mock.calls.filter(([url]) => String(url).includes('/preview'))).toHaveLength(1);

  await act(async () => { cancelPicker({ canceled: true, assets: null }); });
  expect(await screen.findByRole('button', { name: 'Add video to lot 1' })).toBeEnabled();
  expect(lotListingService.uploadPreviewLotVideos).not.toHaveBeenCalled();
});

it('leaves a newly opened report alone when the previous upload finishes', async () => {
  serve(previewData());
  let releaseUpload!: (response: unknown) => void;
  jest.mocked(lotListingService.uploadPreviewLotVideos).mockReturnValueOnce(
    new Promise((resolve) => { releaseUpload = resolve; })
  );
  pick([clip]);
  const view = await render(<PreviewScreen reportId="first-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Add video to lot 1' }));
  expect(await screen.findByText('Uploading…')).toBeTruthy();

  await view.rerender(<PreviewScreen reportId="second-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  expect(await screen.findByText(/Videos \(0\)/)).toBeTruthy();
  await act(async () => { releaseUpload({ data: { preview_data: previewData([added]) } }); });
  expect(screen.queryByText(/Videos \(1\)/)).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
});

it('releases the upload lock when the picker rejects', async () => {
  serve(previewData());
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockRejectedValueOnce(new Error('Picker failed'));
  await render(<PreviewScreen reportId="listing-report" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Add video to lot 1' }));
  await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith('Upload failed', expect.any(String)));
  expect(screen.getByRole('button', { name: 'Add video to lot 1' })).toBeEnabled();
  expect(lotListingService.uploadPreviewLotVideos).not.toHaveBeenCalled();
});
