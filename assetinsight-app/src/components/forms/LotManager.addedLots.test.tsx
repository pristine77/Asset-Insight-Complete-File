import React, { useState } from 'react';
import { Alert, Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import LotManager from './LotManager';
import type { MixedLot } from '../camera/types';

jest.mock('@expo/vector-icons', () => ({
  Feather: ({ name }: { name: string }) => require('react').createElement(require('react-native').Text, null, `icon:${name}`),
}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('expo-file-system/legacy', () => ({}));
jest.mock('./LotImageEditor', () => ({ __esModule: true, default: () => null }));
jest.mock('../../services/imageEditService', () => ({ ImageEditService: {} }));
jest.mock('./CameraCapture', () => ({}));

// owner 2026-12-23, contract 826131: an assigned lot whose contract has an
// unknown number of lots. It stays; lots are added after it and can be deleted.
const lot = (id: string): MixedLot => ({ id, mode: 'single_lot', files: [], extraFiles: [], coverIndex: 0 });
function Harness({ canAdd = true }: { canAdd?: boolean }) {
  const [lots, setLots] = useState([lot('assigned')]);
  const [active, setActive] = useState(0);
  return <><LotManager lots={lots} setLots={setLots} activeLotIdx={active} setActiveLotIdx={setActive}
    onOpenCamera={() => {}} onCreateLot={() => { setLots(current => [...current, lot(`added-${current.length}`)]); return lots.length; }}
    lockedStructure canAddToLocked={canAdd} addedLots={lots.map(item => item.id !== 'assigned')}
    sourceLabels={['Lot 2741', ...lots.slice(1).map((_, index) => `Added lot ${index + 1}`)]} />
    <Text testID="saved-lots">{JSON.stringify(lots.map(item => [item.id, item.mode]))}</Text></>;
}
const saved = () => JSON.parse(screen.getByTestId('saved-lots').props.children);
afterEach(() => jest.restoreAllMocks());

it('adds lots after the assigned one, all one Bundle lot, and deletes only an added one', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await render(<Harness />);
  expect(screen.getByText('Lot 2741')).toBeTruthy();
  expect(screen.queryByText('icon:trash-2')).toBeNull();
  expect(screen.getByText('One lot · Bundle grouping is locked')).toBeTruthy();
  await fireEvent.press(screen.getByText('Add Lot'));
  expect(saved()).toEqual([['assigned', 'single_lot'], ['added-1', 'single_lot']]);
  expect(screen.getByText('Added lot 1')).toBeTruthy();
  expect(screen.getAllByText('icon:trash-2')).toHaveLength(1);
  await fireEvent.press(screen.getByLabelText('Delete Added lot 1'));
  expect(alert).toHaveBeenCalledWith('Delete Lot', 'Are you sure you want to delete Added lot 1?', expect.any(Array));
  await act(async () => { alert.mock.calls[0][2]!.find(button => button.text === 'Delete')!.onPress?.(); });
  expect(saved()).toEqual([['assigned', 'single_lot']]);
});

it('keeps a Schedule A form fixed', async () => {
  await render(<Harness canAdd={false} />);
  expect(screen.queryByText('Add Lot')).toBeNull();
  expect(screen.queryByText('icon:trash-2')).toBeNull();
  expect(screen.getByText('Schedule A · Bundle grouping is locked')).toBeTruthy();
});
