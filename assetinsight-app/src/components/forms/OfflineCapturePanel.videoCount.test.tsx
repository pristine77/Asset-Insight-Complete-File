/*
 * The capture panel's tiles count videos right after photos (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video").
 * Arrival Photos send no video, so that mode keeps its three tiles.
 */
import React from 'react';
import { cleanup, render, screen } from '@testing-library/react-native';
import OfflineCapturePanel from './OfflineCapturePanel';
import type { MixedLot, PhotoFile } from '../camera/types';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('../../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: { text: '#111', textSecondary: '#555', textMuted: '#777', border: '#ccc', accent: '#900', danger: '#b00' } }) }));
afterEach(async () => { await cleanup(); });

const photo = (uri: string) => ({ uri, name: uri, type: 'image/jpeg' } as PhotoFile);
const clip = { uri: 'file:///clip.mp4', name: 'clip.mp4', type: 'video/mp4' } as PhotoFile;
const lots: MixedLot[] = [
  { id: 'a', lotNumber: '1', files: [photo('a1'), photo('a2')], extraFiles: [photo('a3')], videoFile: clip, coverIndex: 0 },
  { id: 'b', lotNumber: '2', files: [photo('b1')], extraFiles: [], coverIndex: 0 },
];
const tileLabels = () => screen.getAllByTestId(/^capture-stat-/).map((node) => node.props.testID.replace('capture-stat-', ''));

it('shows Lots, Photos, Videos and Report-only', async () => {
  await render(<OfflineCapturePanel mode="online" onChange={jest.fn()} lots={lots} onSave={jest.fn()} />);
  expect(tileLabels()).toEqual(['Lots', 'Photos', 'Videos', 'Report-only']);
  expect(screen.getByTestId('capture-stat-Videos')).toHaveTextContent(/^1\s*Videos$/);
  expect(screen.getByTestId('capture-stat-Photos')).toHaveTextContent(/^4\s*Photos$/);
});

it('shows 0 Videos when no lot has a clip', async () => {
  await render(<OfflineCapturePanel mode="offline" onChange={jest.fn()} lots={[{ ...lots[0], videoFile: undefined }]} onSave={jest.fn()} />);
  expect(screen.getByTestId('capture-stat-Videos')).toHaveTextContent(/^0\s*Videos$/);
});

it('keeps Lots, Photos and Report-only for arrival photos', async () => {
  await render(<OfflineCapturePanel mode="online" onChange={jest.fn()} lots={lots} onSave={jest.fn()} arrivalPhotos />);
  expect(tileLabels()).toEqual(['Lots', 'Photos', 'Report-only']);
});
