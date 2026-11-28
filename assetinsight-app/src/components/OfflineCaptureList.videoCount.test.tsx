/*
 * Each offline capture's count line names its videos right after its photos
 * (owner, 2026-11-27: "anywhere there is a count of Lot, Images, you add
 * Video"). Arrival Photos send no video, so their line names none.
 */
import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react-native';
import OfflineCaptureList from './OfflineCaptureList';
import OfflineCaptureStore from '../services/offlineCaptureStore';

jest.mock('./camera/nativeAuctionCameraModule', () => ({ loadNativeAuctionCamera: jest.fn() }));
jest.mock('../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: { text: '#111', textSecondary: '#555', warning: '#a50', accent: '#c00' } }) }));
jest.mock('../services/offlineCaptureStore', () => ({ __esModule: true, default: {
  getOwnerId: () => 'owner', listSummaries: jest.fn(), listLegacyDrafts: jest.fn(async () => []), listLegacyJobs: jest.fn(async () => []),
  setSubmissionState: jest.fn(async () => undefined),
} }));
jest.mock('../services/autoSaveService', () => ({ __esModule: true, default: { deleteDraft: jest.fn() } }));
jest.mock('@react-native-community/netinfo', () => ({ __esModule: true, default: { fetch: jest.fn(async () => ({ isConnected: true })), addEventListener: jest.fn(() => () => undefined) } }));
jest.mock('../services/offlineSubmissionService', () => ({ prepareOfflineSubmission: jest.fn(async (draft: unknown) => draft) }));
jest.mock('../services/offlineQueueService', () => ({ __esModule: true, default: {
  getConnectivityStatus: jest.fn(async () => ({ status: 'online' })), getSubmissionError: jest.fn(() => ({ title: 'Upload failed', message: 'Retry.' })),
} }));

afterEach(async () => { await cleanup(); jest.clearAllMocks(); });

const summary = (id: string, videos: number, extra: Record<string, unknown> = {}) => ({
  id, type: 'lotListing', contractNo: `QA-${id}`, captureMode: 'offline', submissionState: 'local',
  updatedAt: '2026-11-27T10:00:00.000Z',
  counts: { lots: 3, images: 12, mainImages: 12, extraImages: 0, videos, missingImages: 0, perLot: [] },
  ...extra,
});

it('names the videos after the photos, singular, plural and none', async () => {
  jest.mocked(OfflineCaptureStore.listSummaries).mockResolvedValue([summary('a', 1), summary('b', 2), summary('c', 0)] as any);
  await render(<OfflineCaptureList onOpen={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('Offline captures · 3')).toBeTruthy());
  expect(screen.getByText('3 lots · 12 photos · 1 video · 0 report-only')).toBeTruthy();
  expect(screen.getByText('3 lots · 12 photos · 2 videos · 0 report-only')).toBeTruthy();
  expect(screen.getByText('3 lots · 12 photos · 0 videos · 0 report-only')).toBeTruthy();
});

it('names no videos for an arrival photos capture', async () => {
  jest.mocked(OfflineCaptureStore.listSummaries).mockResolvedValue([summary('arrival', 0, { arrivalPhotos: true })] as any);
  await render(<OfflineCaptureList onOpen={jest.fn()} />);
  await waitFor(() => expect(screen.getByText('3 lots · 12 photos · 0 report-only')).toBeTruthy());
  expect(screen.queryByText(/videos?/)).toBeNull();
});
