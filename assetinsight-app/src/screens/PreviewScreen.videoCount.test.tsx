/*
 * The saved preview names its videos beside lots and images (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video"):
 * the Lot Listing badge, and the Asset preview's Report Statistics. Videos are
 * each lot's video_urls, every URL counted once, shown even at 0.
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen } from '@testing-library/react-native';
import PreviewScreen from './PreviewScreen';
import api from '../services/api';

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
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn() } }));
jest.mock('../services/assetService', () => ({ __esModule: true, default: {} }));
jest.mock('../services/lotListingService', () => {
  const actual = jest.requireActual('../services/lotListingService');
  return {
    __esModule: true,
    default: {},
    isPreviewLotVideoAsset: actual.isPreviewLotVideoAsset,
    PREVIEW_LOT_VIDEO_MAX_BYTES: actual.PREVIEW_LOT_VIDEO_MAX_BYTES,
    PREVIEW_LOT_VIDEO_MAX_FILES: actual.PREVIEW_LOT_VIDEO_MAX_FILES,
  };
});
jest.mock('../services/assignedApprovalService', () => ({ __esModule: true, default: {} }));
jest.mock('../components/FarmlandValuationSummary', () => () => null);

const clip = (name: string) => `https://assetinsight.pro/uploads/videos/${name}.mp4`;
const lot = (index: number, videoUrls?: string[]) => ({
  lot_id: `stable-${index}`, lot_number: String(index + 1), title: `Item ${index + 1}`, description: `Item ${index + 1}`,
  estimated_value: '200', image_indexes: [index], image_urls: [`https://assetinsight.pro/photo-${index}.jpg`],
  ...(videoUrls ? { video_urls: videoUrls } : {}),
  condition_report_selections: { condition: 'N/A', completeness: 'N/A', legal: 'N/A' },
});
const serve = (lots: ReturnType<typeof lot>[]) =>
  jest.mocked(api.get).mockImplementation(async (url) =>
    String(url).includes('category-specs')
      ? { data: { data: { specs: [] } } }
      : { data: { data: {
        status: 'preview', grouping_mode: 'Bundle',
        preview_data: { client_name: 'Client', contract_no: '95500', currency: 'CAD', lots },
        imageUrls: lots.map((item) => item.image_urls[0]),
      } } });

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('Lot Listing badge', () => {
  it('reads lots | images | videos', async () => {
    serve([lot(0, [clip('a'), clip('b')]), lot(1, [clip('a')]), lot(2)]);
    await render(<PreviewScreen reportId="listing" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
    expect(await screen.findByTestId('lot-listing-preview-badge-counts')).toHaveTextContent('3 lots | 3 images | 2 videos');
  });

  it('says 0 videos when no lot has one', async () => {
    serve([lot(0)]);
    await render(<PreviewScreen reportId="listing" reportType="LotListing" mode="pending" onBack={jest.fn()} />);
    expect(await screen.findByTestId('lot-listing-preview-badge-counts')).toHaveTextContent('1 lots | 1 images | 0 videos');
  });
});

describe('Asset Report Statistics', () => {
  it('shows Videos right after Images', async () => {
    serve([lot(0, [clip('walk')]), lot(1)]);
    await render(<PreviewScreen reportId="asset" reportType="Asset" mode="pending" onBack={jest.fn()} />);
    expect(await screen.findByTestId('asset-preview-video-count')).toHaveTextContent(/^1\s*Videos$/);
    const labels = screen.getAllByText(/^(Lots|Currency|Mode|Images|Videos)$/).map((node) => node.props.children);
    const at = labels.lastIndexOf('Currency');
    expect(labels.slice(at - 1, at + 4)).toEqual(['Lots', 'Currency', 'Mode', 'Images', 'Videos']);
  });

  it('shows 0 Videos when no lot has one', async () => {
    serve([lot(0)]);
    await render(<PreviewScreen reportId="asset" reportType="Asset" mode="pending" onBack={jest.fn()} />);
    expect(await screen.findByTestId('asset-preview-video-count')).toHaveTextContent(/^0\s*Videos$/);
  });
});
