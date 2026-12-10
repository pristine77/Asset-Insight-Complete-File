import React, { useState } from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import LotManager from './LotManager';
import type { MixedLot } from '../camera/types';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('./LotImageEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('../../services/imageEditService', () => ({ ImageEditService: {} }));
jest.mock('./CameraCapture', () => ({}));

// Owner 2026-12-10: a draft opened from a backup cut short marks each photo that never reached the cloud.
const kept = { uri: 'https://storage.invalid/kept.jpg', name: 'kept.jpg', type: 'image/jpeg', size: 200 };
const lost = { uri: '', originalUri: '', displayUri: '', name: 'lost.jpg', type: 'image/jpeg', size: 300, availability: 'missing' as const, missing: true };
const initial: MixedLot[] = [{ id: 'restored-lot', lotNumber: '42', files: [kept, lost], extraFiles: [], coverIndex: 0, mode: 'single_lot' }];
function Harness() {
  const [lots, setLots] = useState(initial);
  const [active, setActive] = useState(0);
  return <LotManager lots={lots} setLots={setLots} activeLotIdx={active} setActiveLotIdx={setActive} onOpenCamera={() => {}} onCreateLot={() => 0} />;
}
afterEach(() => jest.restoreAllMocks());

it('shows a missing photo as a marked tile and explains it instead of opening an empty viewer', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<Harness />);
  expect(screen.getAllByText('Missing')).toHaveLength(1);
  await fireEvent.press(screen.getByLabelText('Lot 42, photo 2 missing'));
  expect(alert).toHaveBeenCalledWith('Photo missing', expect.stringContaining('Retake it or add it from the gallery'));
  expect(alert.mock.calls[0][1]).toContain("can't be submitted while a photo is missing");
});
