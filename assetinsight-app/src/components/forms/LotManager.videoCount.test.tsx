/*
 * LotManager's summary bar counts videos beside Lots and Images (owner,
 * 2026-11-27: "anywhere there is a count of Lot, Images, you add Video").
 * A lot holds one clip at most; Arrival Photos send none, so that mode keeps
 * Lots and Images only.
 */
import React from 'react';
import { render, screen } from '@testing-library/react-native';
import LotManager from './LotManager';
import type { MixedLot } from '../camera/types';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('./LotImageEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('../../services/imageEditService', () => ({ ImageEditService: {} }));
jest.mock('./CameraCapture', () => ({}));

const photo = (name: string) => ({ uri: `file:///photos/${name}`, name, type: 'image/jpeg' });
const video = { uri: 'content://media/external/video/media/720', name: 'walk.mp4', type: 'video/mp4' };
const lots: MixedLot[] = [
  { id: 'one', files: [photo('a.jpg'), photo('b.jpg')], extraFiles: [], coverIndex: 0, mode: 'single_lot', videoFile: video },
  { id: 'two', files: [photo('c.jpg')], extraFiles: [], coverIndex: 0, mode: 'single_lot' },
];
const show = (props: Partial<React.ComponentProps<typeof LotManager>> = {}) => render(
  <LotManager lots={lots} setLots={jest.fn()} activeLotIdx={0} setActiveLotIdx={jest.fn()}
    onOpenCamera={jest.fn()} onCreateLot={() => 0} {...props} />
);

it('shows Lots, Images and Videos in that order', async () => {
  await show();
  expect(screen.getByTestId('lot-manager-video-count')).toHaveTextContent(/^1\s*Videos$/);
  const labels = screen.getAllByText(/^(Lots|Images|Videos)$/).map((node) => node.props.children);
  expect(labels).toEqual(['Lots', 'Images', 'Videos']);
});

it('shows 0 Videos when no lot has a clip', async () => {
  await show({ lots: lots.map((lot) => ({ ...lot, videoFile: undefined })) });
  expect(screen.getByTestId('lot-manager-video-count')).toHaveTextContent(/^0\s*Videos$/);
});

it('keeps Lots and Images only for arrival photos', async () => {
  await show({ photosOnly: true });
  expect(screen.getByText('Lots')).toBeTruthy();
  expect(screen.getByText('Images')).toBeTruthy();
  expect(screen.queryByTestId('lot-manager-video-count')).toBeNull();
});
