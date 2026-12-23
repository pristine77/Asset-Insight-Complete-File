import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';
import SalvageDraftList from './SalvageDraftList';
import { listSalvageDrafts, removeSalvageDraft } from '../services/salvageDraftStore';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: {} }) }));
jest.mock('../services/salvageDraftStore', () => ({ canSaveSalvageDrafts: () => true, listSalvageDrafts: jest.fn(), removeSalvageDraft: jest.fn(async () => undefined) }));

const saved = (id: string, extra: object = {}) => ({ id, savedAt: '2026-12-23T17:00:00Z', stolen: [false], submissionId: null, photos: [[]],
  form: { fileNumber: `FILE-${id}`, insuredName: 'Insured person' }, ...extra });

it('lists saved forms with their photo count, opens one and removes one after asking', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const open = jest.fn(), count = jest.fn();
  jest.mocked(listSalvageDrafts).mockResolvedValue([
    saved('1'), saved('2', { photos: [[{ uri: 'a' }], [{ uri: 'b' }]], auctioneer: { contract: { contractNo: '826311' } } }),
  ] as any);
  await render(<SalvageDraftList refreshing={false} onOpen={open} onCount={count} />);
  expect(screen.getByText('Salvage forms · 2')).toBeTruthy();
  expect(count).toHaveBeenLastCalledWith(2);
  expect(screen.getByText('No photos yet')).toBeTruthy();
  expect(screen.getByText('Contract 826311 · 2 photos')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Continue FILE-2 · Insured person'));
  expect(open).toHaveBeenCalledWith('2');

  jest.mocked(listSalvageDrafts).mockResolvedValue([]);
  await fireEvent.press(screen.getByLabelText('Discard FILE-1 · Insured person'));
  expect(removeSalvageDraft).not.toHaveBeenCalled();
  const discard = (alert.mock.calls[0][2] as { text: string; onPress?: () => void }[]).find((button) => button.text === 'Discard');
  await React.act(async () => { discard?.onPress?.(); });
  expect(removeSalvageDraft).toHaveBeenCalledWith('1');
  expect(screen.queryByText(/Salvage forms/)).toBeNull();
  expect(count).toHaveBeenLastCalledWith(0);
});
