/*
 * A draft preview's MEDIA line names its videos after lots and images (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video"). A
 * draft's video is a media item in the 'video' slot or with a video/ type.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import PreviewsScreen from './PreviewsScreen';
import api from '../services/api';
import { assetService } from '../services/assetService';
import salvageService from '../services/salvageService';
import { ThemeProvider } from '../context/ThemeContext';
import reportDraftService from '../services/reportDraftService';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('../components/AssetMergeSheet', () => () => null);
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(), post: jest.fn(), delete: jest.fn() } }));
jest.mock('../services/assetService', () => ({ assetService: { getAssetReports: jest.fn() } }));
jest.mock('../services/reportDraftService', () => ({ __esModule: true, default: { list: jest.fn().mockResolvedValue([]) } }));
jest.mock('../services/salvageService', () => ({ __esModule: true, default: { list: jest.fn() } }));

const props = { onOpenDrawer: jest.fn(), onBack: jest.fn(), onOpenPreview: jest.fn() };
const media = (slot: 'main' | 'extra' | 'video', mimeType: string) => ({ slot, mimeType, clientFileId: `${slot}-${mimeType}` });
const draft = (id: string, title: string, items: ReturnType<typeof media>[]) => ({
  id, type: 'lotListing', title, createdAt: '2026-11-27', updatedAt: '2026-11-27',
  lots: [{ id: 'a' }, { id: 'b' }], media: items,
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(assetService.getAssetReports).mockResolvedValue([]);
  jest.mocked(salvageService.list).mockResolvedValue([]);
  jest.mocked(api.get).mockResolvedValue({ data: { data: [] } });
});

it('names the videos, and 0 videos when there are none', async () => {
  jest.mocked(reportDraftService.list).mockResolvedValue([
    draft('with-video', 'With video', [media('main', 'image/jpeg'), media('extra', 'image/jpeg'), media('video', 'video/mp4')]),
    draft('no-video', 'No video', [media('main', 'image/jpeg')]),
  ] as any);
  await render(<ThemeProvider><PreviewsScreen {...props} /></ThemeProvider>);
  await fireEvent.press(await screen.findByText('Drafts'));
  expect(await screen.findByText('2 lots · 2 images · 1 video')).toBeTruthy();
  expect(screen.getByText('2 lots · 1 images · 0 videos')).toBeTruthy();
});
