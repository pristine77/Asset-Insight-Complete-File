import React, { useState } from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import LotManager from './LotManager';
import { ImageEditService } from '../../services/imageEditService';
import type { MixedLot } from '../camera/types';

jest.mock('@expo/vector-icons', () => ({
  Feather: ({ name }: { name: string }) => require('react').createElement(require('react-native').Text, null, `icon:${name}`),
}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('./LotImageEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('../../services/imageEditService', () => ({ ImageEditService: { deleteEditedImage: jest.fn() } }));
jest.mock('./CameraCapture', () => ({}));

// Owner 2026-12-10: a draft opened from a backup cut short marks each photo that never reached the cloud.
const kept = { uri: 'https://storage.invalid/kept.jpg', name: 'kept.jpg', type: 'image/jpeg', size: 200 };
const lost = { uri: '', originalUri: '', displayUri: '', name: 'lost.jpg', type: 'image/jpeg', size: 300, availability: 'missing' as const, missing: true };
const initial: MixedLot[] = [{ id: 'restored-lot', lotNumber: '42', files: [kept, lost], extraFiles: [], coverIndex: 0, mode: 'single_lot' }];
function Harness({ draft = initial }: { draft?: MixedLot[] }) {
  const [lots, setLots] = useState(draft);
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

it('shows and removes only the selected missing report-only photo or video', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const draft = [{
    ...initial[0],
    extraFiles: [kept, { ...lost, clientFileId: 'missing-extra' }],
    videoFile: { ...lost, type: 'video/mp4', name: 'clip.mp4' },
  }];
  await render(<Harness draft={draft} />);
  expect(screen.getByLabelText('Lot 42, report-only photo 2 missing')).toBeTruthy();
  expect(screen.getByText('Missing video. Remove this marker before submitting.')).toBeTruthy();

  await fireEvent.press(screen.getByLabelText('Remove missing report-only photo 2 from Lot 42'));
  const removeExtra = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === 'Remove')?.onPress;
  expect(removeExtra).toBeDefined();
  await act(async () => removeExtra?.());
  expect(screen.queryByLabelText(/report-only photo .* missing/)).toBeNull();
  expect(screen.getByLabelText('Lot 42, photo 2 missing')).toBeTruthy();

  await fireEvent.press(screen.getByLabelText('Remove video from Lot 42'));
  const removeVideo = alert.mock.calls.at(-1)?.[2]?.find(button => button.text === 'Remove')?.onPress;
  expect(removeVideo).toBeDefined();
  await act(async () => removeVideo?.());
  expect(screen.queryByText('clip.mp4')).toBeNull();
  expect(screen.getByLabelText('Lot 42, photo 2 missing')).toBeTruthy();
});

it('retains the edited file on disk when a locked Incoming thumbnail is removed', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const setLots = jest.fn();
  const lots = [{ ...initial[0], files: [{ ...kept, editedUri: 'file:///edited.jpg' }] }];
  await render(<LotManager lots={lots} setLots={setLots} activeLotIdx={0} setActiveLotIdx={jest.fn()}
    onOpenCamera={jest.fn()} onCreateLot={() => 0} startedUploadMediaLocked />);
  await fireEvent.press(screen.getByText('icon:x'), { stopPropagation: jest.fn() });
  expect(ImageEditService.deleteEditedImage).not.toHaveBeenCalled();
  expect(setLots).not.toHaveBeenCalled();
  expect(alert).toHaveBeenCalledWith('Upload already started', expect.any(String));
});
