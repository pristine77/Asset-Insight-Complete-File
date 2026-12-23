import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import DashboardScreen from './DashboardScreen';
import { openSalvageDraft } from '../services/salvageDraftStore';

/** Drafts > Salvage forms > Continue opens the saved form on the dashboard (owner 2026-12-23). */
let mockSheet: any;
jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));
jest.mock('../context/AuthContext', () => ({ useAuth: () => ({ user: { username: 'Inspector' } }) }));
jest.mock('../context/NotificationContext', () => ({ useNotifications: () => ({ notifications: [], unreadCount: 0 }) }));
jest.mock('../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: {}, isDark: false }) }));
jest.mock('../services/api', () => ({ __esModule: true, default: { get: jest.fn(async () => ({ data: {} })) } }));
jest.mock('../services/offlineQueueService', () => ({ OfflineQueueService: { getConnectivityStatus: jest.fn(async () => ({ status: 'online' })) } }));
jest.mock('../services/backgroundUploadManager', () => ({ __esModule: true, default: { subscribe: () => () => undefined, onAccepted: () => () => undefined } }));
jest.mock('../services/salvageDraftStore', () => ({ openSalvageDraft: jest.fn() }));
jest.mock('../components/NotificationCenterModal', () => () => null);
jest.mock('../components/dashboard/LotTrendChart', () => () => null);
jest.mock('../components/forms/AssetFormSheet', () => () => null);
jest.mock('../components/forms/RealEstateFormSheet', () => () => null);
jest.mock('../components/forms/LotListingFormSheet', () => () => null);
jest.mock('../components/forms/SalvageFormSheet', () => {
  const { useState } = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return (props: any) => {
    // Like the real form, the saved copy is read once, when it is mounted.
    const [opened] = useState(props.savedDraft?.id || 'blank');
    mockSheet = props;
    return <Text>{`${props.visible ? 'open' : 'closed'} ${opened}`}</Text>;
  };
});

const request = { id: 'saved-1', type: 'salvage' as const };

it('opens a saved Salvage form, and a blank one after it is closed', async () => {
  const auctioneer = { workItemId: 'work-1' };
  jest.mocked(openSalvageDraft).mockResolvedValue({ id: 'saved-1', auctioneer } as any);
  const clear = jest.fn();
  await render(<DashboardScreen onOpenDrawer={jest.fn()} offlineDraftToLoad={request} onClearOfflineDraft={clear} />);
  expect(await screen.findByText('open saved-1')).toBeTruthy();
  expect(openSalvageDraft).toHaveBeenCalledWith('saved-1');
  expect(mockSheet.auctioneer).toBe(auctioneer);
  expect(clear).toHaveBeenCalled();
  await act(async () => { mockSheet.onClose(); });
  expect(screen.getByText('closed blank')).toBeTruthy();
});

it('says so when the saved form cannot be read, and opens nothing over it', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  jest.mocked(openSalvageDraft).mockRejectedValue(new Error('Unreadable'));
  await render(<DashboardScreen onOpenDrawer={jest.fn()} offlineDraftToLoad={request} onClearOfflineDraft={jest.fn()} />);
  expect(alert).toHaveBeenCalledWith('Saved form not found', expect.any(String));
  expect(screen.getByText('closed blank')).toBeTruthy();
});
