/*
 * Owner, 2026-11-28: Forced Liquidation first ("make it first in reports too").
 * An Asset preview saved with methods ticked FML, FLV, OLV lists them FLV, OLV,
 * FML in its badges and comparison cards, like the form and the generated reports.
 * Only the display order changes: the saved selection and records stay as saved,
 * and an edit on a reordered card updates its own record.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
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
  MediaTypeOptions: { Images: 'Images' },
}));
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(), put: jest.fn(), post: jest.fn() } }));
jest.mock('../services/assetService', () => ({ __esModule: true, default: {} }));
jest.mock('../services/lotListingService', () => ({ __esModule: true, default: {} }));
jest.mock('../services/assignedApprovalService', () => ({ __esModule: true, default: {} }));
jest.mock('../components/FarmlandValuationSummary', () => () => null);

const records = [
  { method: 'FML', fullName: 'Fair Market Value', percentage: 100, value: 1000 },
  { method: 'FLV', fullName: 'Forced Liquidation Value', percentage: 52, value: 520 },
  { method: 'OLV', fullName: 'Orderly Liquidation Value', percentage: 77, value: 770 },
];
const previewData = () => ({
  client_name: 'Client', contract_no: '95600', currency: 'CAD',
  include_valuation_table: true,
  valuation_methods: ['FML', 'FLV', 'OLV'],
  valuation_data: { baseFMV: 1000, methods: structuredClone(records) },
  lots: [{
    lot_id: 'order-1', lot_number: '1', title: 'Item 1', description: 'Item 1', estimated_value: '1000',
    image_indexes: [0], image_urls: ['https://assetinsight.pro/photo-0.jpg'],
    condition_report_selections: { condition: 'N/A', completeness: 'N/A', legal: 'N/A' },
  }],
});
let saved: ReturnType<typeof previewData>;

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  saved = previewData();
  jest.mocked(api.get).mockImplementation(async (url) =>
    String(url).includes('category-specs')
      ? { data: { data: { specs: [] } } }
      : { data: { data: { status: 'preview', grouping_mode: 'Bundle', preview_data: saved, imageUrls: saved.lots[0].image_urls } } });
  jest.mocked(api.post).mockImplementation(async (_url, body) => {
    saved = structuredClone((body as { preview_data: ReturnType<typeof previewData> }).preview_data);
    return { data: { data: {} } };
  });
  jest.mocked(api.put).mockImplementation(async (_url, body) => {
    saved = structuredClone((body as { preview_data: ReturnType<typeof previewData> }).preview_data);
    return { data: { data: saved } };
  });
});
afterEach(() => jest.restoreAllMocks());

const confirmGeneration = () => jest.mocked(Alert.alert).mock.calls
  .filter(([title]) => title === 'Save')
  .at(-1)![2]!.find((button) => button.text === 'Save')!;

it('lists FLV, OLV, FML and saves an edit to the right record', async () => {
  await render(<PreviewScreen reportId="method-order" reportType="Asset" mode="pending" onBack={jest.fn()} />);
  await screen.findByText('Valuation Methods Selected');

  // Badges first, then the comparison cards' codes: both in the report order.
  expect(screen.getAllByText(/^(FLV|TKV|OLV|FML)$/).map((text) => text.props.children))
    .toEqual(['FLV', 'OLV', 'FML', 'FLV', 'OLV', 'FML']);
  const values = screen.getAllByLabelText(/ valuation value$/);
  expect(values.map((input) => input.props.accessibilityLabel)).toEqual([
    'FLV valuation value', 'OLV valuation value', 'FML valuation value',
  ]);
  expect(values.map((input) => input.props.value)).toEqual(['520', '770', '1000']);

  // The first card shown is the second saved record.
  await fireEvent.changeText(values[0], '600');
  await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
  await act(async () => { await confirmGeneration().onPress?.(); });
  expect(saved.valuation_methods).toEqual(['FML', 'FLV', 'OLV']);
  expect(saved.valuation_data.methods).toEqual([records[0], { ...records[1], value: 600 }, records[2]]);
});
