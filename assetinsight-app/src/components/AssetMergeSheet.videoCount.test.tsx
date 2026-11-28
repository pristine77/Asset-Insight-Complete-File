/*
 * Merge Asset Reports counts videos beside Reports, Lots and Images, in the
 * summary and on each report card (owner, 2026-11-27: "anywhere there is a
 * count of Lot, Images, you add Video"). The server sends each candidate's
 * videoCount; an older server sends none, which reads as 0.
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import AssetMergeSheet from './AssetMergeSheet';
import assetService from '../services/assetService';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('../services/assetService', () => ({ __esModule: true, default: { getMergeCandidates: jest.fn(), mergeReports: jest.fn() } }));

const candidate = (id: string, clientName: string, lotCount: number, imageCount: number, videoCount?: number) => ({
  id, isAnchor: id === 'anchor', eligible: true, status: 'preview', clientName, contractNo: '95500',
  createdAt: '2026-11-27T10:00:00.000Z', lotCount, lotNumbers: ['1'], imageCount,
  ...(videoCount === undefined ? {} : { videoCount }),
});

beforeEach(() => {
  jest.mocked(assetService.getMergeCandidates).mockResolvedValue({
    contractNo: '95500', contractKey: '95500', anchorReportId: 'anchor',
    candidates: [candidate('anchor', 'Anchor client', 3, 10, 2), candidate('other', 'Other client', 1, 4)],
  });
});

it('adds Videos to the summary and each card', async () => {
  await render(<AssetMergeSheet visible anchorReportId="anchor" onClose={jest.fn()} onCreated={jest.fn()} />);
  expect(await screen.findByText(/· 3 lots · 10 images · 2 videos$/)).toBeTruthy();
  // No videoCount from the server reads as none.
  expect(screen.getByText(/· 1 lots · 4 images · 0 videos$/)).toBeTruthy();
  const labels = screen.getAllByTestId(/^merge-summary-/).map((node) => node.props.testID.replace('merge-summary-', ''));
  expect(labels).toEqual(['Reports', 'Lots', 'Images', 'Videos']);
  expect(screen.getByTestId('merge-summary-Videos')).toHaveTextContent(/^2\s*Videos$/);

  await fireEvent.press(screen.getByText('Other client'));
  expect(screen.getByTestId('merge-summary-Lots')).toHaveTextContent(/^4\s*Lots$/);
  expect(screen.getByTestId('merge-summary-Videos')).toHaveTextContent(/^2\s*Videos$/);
});
