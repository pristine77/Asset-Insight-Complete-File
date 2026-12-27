import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { act, fireEvent, render as nativeRender, screen, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../context/ThemeContext';
import AuctioneerIncoming, { retainAuctioneerAccessRevision } from './AuctioneerIncoming';
import AuctionManagementScreen from '../../screens/AuctionManagementScreen';
import DrawerContent from '../DrawerContent';
import auctioneerService, {
  type AuctioneerIncomingItem,
  type AuctioneerWorkItemSetup,
} from '../../services/auctioneerService';
import legacyService from '../../services/auctionManagementService';
import OfflineCaptureStore from '../../services/offlineCaptureStore';
import { invalidateAuthOperations } from '../../services/authSessionOperation';

let mockPanelOwner: string | undefined;

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: jest.requireActual('react-native').View,
  useSafeAreaInsets: () => ({ top: 0, left: 0, right: 0, bottom: 0 }),
}));
jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { _id: mockPanelOwner, username: 'Test appraiser' }, logout: jest.fn() }),
}));
jest.mock('../../services/auctioneerService', () => ({
  __esModule: true,
  isEditableAuctioneerSetup: jest.requireActual('../../services/auctioneerService')
    .isEditableAuctioneerSetup,
  isOwnIncomingWork: jest.requireActual('../../services/auctioneerService').isOwnIncomingWork,
  isAppraisal: jest.requireActual('../../services/auctioneerService').isAppraisal,
  isEditableSalvageSetup: jest.requireActual('../../services/auctioneerService').isEditableSalvageSetup,
  default: { getStatus: jest.fn(), getIncoming: jest.fn(), getArrivalPhotoRequests: jest.fn(), getCompletedArrivalPhotoRequests: jest.fn(), getSetup: jest.fn(), claim: jest.fn(), claimSalvage: jest.fn(), getSalvageSetup: jest.fn(), getCapturePermission: jest.fn(), reopenContract: jest.fn(), sendAppraisalReport: jest.fn(), sendToOriginator: jest.fn(), takeBackFromOriginator: jest.fn(), mergeReceivedReports: jest.fn(), removeFromIncoming: jest.fn() },
}));
jest.mock('../../services/auctionManagementService', () => ({
  __esModule: true,
  default: { getTasks: jest.fn(), getTask: jest.fn(), markOpened: jest.fn() },
}));
const mockSavedSalvage = jest.fn(async (_workItemId: string): Promise<any> => null);
jest.mock('../../services/salvageDraftStore', () => ({ openAppraisalSalvageDraft: (workItemId: string) => mockSavedSalvage(workItemId) }));
jest.mock('../forms/SalvageFormSheet', () => {
  const { Text, View, TouchableOpacity } = jest.requireActual('react-native');
  return (props: any) =>
    props.visible ? (
      <View>
        <Text>Salvage form {props.auctioneer.workItemId}</Text>
        <Text>Saved Salvage form {props.savedDraft?.id || 'none'}</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Salvage upload accepted"
          onPress={() => props.onSuccess('salvage-report')}>
          <Text>Accepted</Text>
        </TouchableOpacity>
      </View>
    ) : null;
});
jest.mock('../forms/AssetFormSheet', () => {
  const { Text, View, TouchableOpacity } = jest.requireActual('react-native');
  return (props: any) => {
    const [boundarySession] = require('react').useState(props.auctioneer.workItemId);
    return props.visible ? (
      <View>
        <Text>Boundary session {boundarySession}</Text>
        <Text>Asset form {props.auctioneer.workItemId}</Text>
        <Text>Imported {props.auctioneer.contract.contractNo}</Text>
        <Text>Saved draft {props.draftIdToLoad || 'none'}</Text>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Accepted next form"
          onPress={() =>
            props.onAuctioneerSetupChange({
              ...props.auctioneer,
              workItemId: 'child-2',
              clientSubmissionId: 'submission-2',
              kind: 'unknown',
              lots: [],
            })
          }>
          <Text>Next</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Close Asset form"
          onPress={props.onClose}>
          <Text>Close</Text>
        </TouchableOpacity>
      </View>
    ) : null;
  };
});
jest.mock('../forms/LotListingFormSheet', () => {
  const { Text, View, TouchableOpacity } = jest.requireActual('react-native');
  return (props: any) =>
    props.visible ? (
      <View>
        <Text>Lot form {props.auctioneer?.workItemId || (props.arrivalRequest ? `arrival ${props.arrivalRequest.requestId}` : 'legacy')}</Text>
        <Text>Lot saved draft {props.draftIdToLoad || 'none'}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Confirm arrival send" onPress={props.onSuccess}><Text>Confirm send</Text></TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Cancel arrival capture" onPress={props.onClose}><Text>Cancel capture</Text></TouchableOpacity>
      </View>
    ) : null;
});

const render = (element: React.ReactElement) =>
  nativeRender(<ThemeProvider>{element}</ThemeProvider>);

const available: AuctioneerIncomingItem = {
  cycleKey: 'cycle-1',
  contractId: 'contract-1',
  contractNo: '93530',
  customerName: 'Imported customer',
  eventTitle: 'Sale',
  location: 'Regina',
  kind: 'scheduleA',
  lotCount: 2,
  status: 'available',
};
const setup: AuctioneerWorkItemSetup = {
  workItemId: 'work-1',
  cycleKey: 'cycle-1',
  kind: 'scheduleA',
  reportType: 'asset',
  clientSubmissionId: 'submission-1',
  status: 'claimed',
  contract: {
    id: 'contract-1',
    contractNo: '93530',
    customerName: 'Imported customer',
    eventTitle: 'Sale',
    location: 'Regina',
  },
  lots: [{ sourceKey: 'source-1', lotId: 'existing-lot' }],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockPanelOwner = undefined;
  jest.mocked(auctioneerService.getStatus).mockResolvedValue({ configured: true, enabled: true });
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([available]);
  jest.mocked(auctioneerService.getArrivalPhotoRequests).mockResolvedValue([]);
  jest.mocked(auctioneerService.getCompletedArrivalPhotoRequests).mockResolvedValue([]);
  jest.mocked(auctioneerService.claim).mockResolvedValue(setup);
  jest.mocked(auctioneerService.getSetup).mockResolvedValue(setup);
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue({ reopen: { allowed: false, reason: null, reopenUntil: null } });
  jest.mocked(legacyService.getTasks).mockResolvedValue([]);
});

it('keeps pending Continue recovery inside the assigned-contract scroll list on short screens', async () => {
  mockPanelOwner = 'owner';
  const owner = jest.spyOn(OfflineCaptureStore, 'getOwnerId').mockReturnValue('owner');
  const rows = jest
    .spyOn(OfflineCaptureStore, 'listContinuations')
    .mockResolvedValue([
      {
        id: 'pending',
        ownerId: 'owner',
        type: 'asset',
        stage: 'staged',
        parentSetup: { contract: { contractNo: 'pending-contract' } },
      },
    ] as any);
  try {
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    const button = await screen.findByRole('button', {
      name: 'Retry next lot for pending-contract',
    });
    const ancestors: string[] = [];
    for (let parent = button.parent; parent; parent = parent.parent) ancestors.push(parent.type);
    expect(ancestors.some((type) => /ScrollView/.test(type))).toBe(true);
  } finally {
    owner.mockRestore();
    rows.mockRestore();
  }
});

it.each(['asset', 'lotListing'] as const)(
  'opens an assigned contract in the selected %s form',
  async (type) => {
    jest.mocked(auctioneerService.claim).mockResolvedValue({ ...setup, reportType: type });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(
      await screen.findByRole('button', {
        name: `Open contract 93530 as ${type === 'asset' ? 'Asset' : 'Lot Listing'}`,
      })
    );
    expect(auctioneerService.claim).toHaveBeenCalledWith('cycle-1', type);
    expect(
      await screen.findByText(`${type === 'asset' ? 'Asset' : 'Lot'} form work-1`)
    ).toBeTruthy();
    expect(legacyService.markOpened).not.toHaveBeenCalled();
  }
);

it('locks both claim choices until the same request completes', async () => {
  let resolve!: (value: AuctioneerWorkItemSetup) => void;
  jest.mocked(auctioneerService.claim).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    })
  );
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await fireEvent.press(
    await screen.findByRole('button', { name: 'Open contract 93530 as Asset' })
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Open contract 93530 as Lot Listing' }));
  expect(auctioneerService.claim).toHaveBeenCalledTimes(1);
  await act(async () => resolve(setup));
  expect(await screen.findByText('Asset form work-1')).toBeTruthy();
});

it('replaces an accepted form with the returned successor without claiming again', async () => {
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await fireEvent.press(
    await screen.findByRole('button', { name: 'Open contract 93530 as Asset' })
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Accepted next form' }));
  expect(await screen.findByText('Asset form child-2')).toBeTruthy();
  expect(screen.queryByText('Asset form work-1')).toBeNull();
  expect(screen.getByText('Imported 93530')).toBeTruthy();
  expect(screen.getByText('Boundary session work-1')).toBeTruthy();
  expect(auctioneerService.claim).toHaveBeenCalledTimes(1);
});

it('opens an already-used work item as its saved report, not a new capture', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
    {
      ...available,
      status: 'report_created',
      claimedByMe: true,
      workItemId: 'work-1',
      selectedReportType: 'lotListing',
    },
  ]);
  jest.mocked(auctioneerService.getSetup).mockResolvedValue({
    ...setup,
    reportType: 'lotListing',
    status: 'report_created',
    reportId: 'saved-report',
  });
  const onOpenReport = jest.fn();
  await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
  expect(onOpenReport).toHaveBeenCalledWith('saved-report', 'lotListing');
  expect(auctioneerService.claim).not.toHaveBeenCalled();
  expect(screen.queryByText('Lot form work-1')).toBeNull();
});

it('does not load contracts when the backend feature is disabled', async () => {
  jest.mocked(auctioneerService.getStatus).mockResolvedValue({ configured: true, enabled: false });
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText(/currently disabled for your account/)).toBeTruthy();
  expect(auctioneerService.getIncoming).not.toHaveBeenCalled();
});

it('shows a retryable connection error without opening a form', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockRejectedValueOnce(new Error('Connection unavailable'));
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Connection unavailable')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry assigned contracts' }));
  expect(await screen.findByText('Contract 93530')).toBeTruthy();
  expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(true);
  expect(auctioneerService.claim).not.toHaveBeenCalled();
});

/*
 * Owner, 2026-12-07 ("fix it"): Auctioneer 2.0 took 10–15 s for a fresh read,
 * and the phone forced one each time a form closed, so it showed "could not
 * connect" far more than the website. Only the refresh button, pull-down,
 * Retry and Re-Open ask for a fresh read now; a list the server sent from its
 * last good reads says since when instead of showing an error.
 */
it('reloads without a fresh Auctioneer read after a form closes', async () => {
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(false);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530 as Asset' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Close Asset form' }));
  await waitFor(() => expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(2));
  expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(false);
});

it('asks for a fresh read when the refresh button is pressed', async () => {
  const view = await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await screen.findByText('Contract 93530');
  await view.rerender(<ThemeProvider><AuctioneerIncoming refreshVersion={1} onOpenReport={jest.fn()} /></ThemeProvider>);
  await waitFor(() => expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(true));
});

it('shows the last good list with its time when Auctioneer 2.0 is slow', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue(
    Object.assign([available], { staleSince: '2026-12-07T19:42:00.000Z' })
  );
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Contract 93530')).toBeTruthy();
  expect(screen.getByText(/^Auctioneer 2.0 is slow to answer, so this is your list as of .+. Pull down to check again.$/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Retry assigned contracts' })).toBeNull();

  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([available]);
  await fireEvent.press(screen.getByRole('button', { name: 'Open contract 93530 as Asset' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Close Asset form' }));
  await waitFor(() => expect(screen.queryByText(/slow to answer/)).toBeNull());
});

it('does not expose open actions for work claimed by another user', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockResolvedValue([{ ...available, status: 'claimed', claimedByMe: false }]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('This work is not available to open.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Open contract/ })).toBeNull();
});

// owner 2026-12-08: a Proposal the office shared by adding a person says who has it.
it('names who is working on a contract held by someone else, still without open actions', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockResolvedValue([{ ...available, status: 'claimed', claimedByMe: false, heldBy: { name: 'Shane' } }]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Shane is working on this contract, so it cannot be opened here.')).toBeTruthy();
  expect(screen.queryByText('This work is not available to open.')).toBeNull();
  expect(screen.queryByRole('button', { name: /Open contract/ })).toBeNull();
});

/*
 * Rows exactly as the server sent them before 2026-11-27: no claimedByMe at
 * all. claimedBy and workItemId are sent only for the signed-in user's own
 * work. Every such row of the user's own read as someone else's, so contract
 * 825976 offered neither View report nor Continue capture.
 */
describe('own work as the server sends it, without claimedByMe', () => {
  let owner: jest.SpyInstance;
  beforeEach(() => {
    owner = jest.spyOn(OfflineCaptureStore, 'getOwnerId').mockReturnValue('owner');
  });
  afterEach(() => owner.mockRestore());

  it('offers View report on the user’s own report-created contract', async () => {
    jest.mocked(auctioneerService.getSetup).mockResolvedValue({ ...setup, workItemId: 'work-2', reportId: 'report-2' });
    const onOpenReport = jest.fn();
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      { ...available, cycleKey: 'cycle-2', contractId: 'contract-2', contractNo: '825976', status: 'report_created',
        claimedBy: { id: 'owner', name: 'Test appraiser' }, workItemId: 'work-2', selectedReportType: 'asset' },
    ]);
    await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
    expect(await screen.findByText('View report')).toBeTruthy();
    expect(screen.queryByText('This work is not available to open.')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open contract 825976' }));
    expect(auctioneerService.getSetup).toHaveBeenCalledWith('work-2');
    expect(onOpenReport).toHaveBeenCalledWith('report-2', 'asset');
  });

  it('offers Continue capture on the user’s own claim identified by its work item', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      { ...available, status: 'claimed', workItemId: 'work-1', selectedReportType: 'asset' },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Continue capture')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Open contract 93530' }));
    expect(auctioneerService.getSetup).toHaveBeenCalledWith('work-1');
    expect(auctioneerService.claim).not.toHaveBeenCalled();
  });

  it.each([
    ['nothing about the claimant', {}],
    ['another user’s id', { claimedBy: { id: 'someone-else', name: 'Another user' } }],
    ['an explicit refusal', { claimedByMe: false, workItemId: 'work-1' }],
    ['conflicting ownership hints', { claimedByMe: true, claimedBy: { id: 'someone-else' }, workItemId: 'work-1' }],
  ])('still refuses a claim with %s', async (_label, extra) => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...available, status: 'claimed', ...extra }]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('This work is not available to open.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Open contract/ })).toBeNull();
  });
});

/*
 * Continue capture on a claimed contract reopens this phone's saved draft for
 * that assignment (2026-12-16: it opened an empty form, and the 78-lot capture
 * could only be found in Drafts).
 */
describe('Continue capture on a claimed contract', () => {
  const claimed: AuctioneerIncomingItem = {
    ...available, status: 'claimed', claimedByMe: true, workItemId: 'work-1', selectedReportType: 'asset',
  };
  const draft = (id: string, photos: number, updatedAt: string, extra: Record<string, unknown> = {}) => ({
    id, type: 'asset', title: 'Imported customer', contractNo: '93530', submissionState: 'local',
    createdAt: updatedAt, updatedAt, activeLotIdx: 0,
    formData: { auctioneerWorkItemId: 'work-1', clientSubmissionId: 'submission-1', contractNo: '93530' },
    lots: [{ id: 'auctioneer-work-1-1', mode: 'single_lot', mainImages: Array.from({ length: photos }, (_, i) => `photo-${i}`), extraImages: [], videoFiles: [], coverIndex: 0 }],
    ...extra,
  });
  let spies: jest.SpyInstance[];
  beforeEach(() => {
    spies = [
      jest.spyOn(OfflineCaptureStore, 'getOwnerId').mockReturnValue('owner'),
      jest.spyOn(OfflineCaptureStore, 'listContinuations').mockResolvedValue([]),
    ];
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([claimed]);
  });
  afterEach(() => spies.forEach((spy) => spy.mockRestore()));

  it('reopens the saved capture, not a newer empty form', async () => {
    const list = jest.spyOn(OfflineCaptureStore, 'listDrafts').mockResolvedValue([
      draft('empty-reopen', 0, '2026-12-16T13:48:07Z'),
      draft('capture', 1284, '2026-12-15T21:09:51Z'),
    ] as any);
    spies.push(list);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Saved draft capture')).toBeTruthy();
    expect(screen.getByText('Asset form work-1')).toBeTruthy();
    expect(list).toHaveBeenCalledWith('asset');
    expect(auctioneerService.getSetup).toHaveBeenCalledWith('work-1');
    expect(auctioneerService.claim).not.toHaveBeenCalled();
  });

  it('reopens a saved Lot Listing capture in the Lot Listing form', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...claimed, selectedReportType: 'lotListing' }]);
    jest.mocked(auctioneerService.getSetup).mockResolvedValue({ ...setup, reportType: 'lotListing' });
    spies.push(jest.spyOn(OfflineCaptureStore, 'listDrafts').mockResolvedValue([
      draft('lot-capture', 40, '2026-12-15T21:09:51Z', { type: 'lotListing' }),
    ] as any));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Lot saved draft lot-capture')).toBeTruthy();
  });

  it('starts an empty form when this phone has no draft for the assignment', async () => {
    spies.push(jest.spyOn(OfflineCaptureStore, 'listDrafts').mockResolvedValue([
      draft('other-work', 12, '2026-12-16T10:00:00Z', {
        formData: { auctioneerWorkItemId: 'work-9', clientSubmissionId: 'submission-9', contractNo: '93530' },
      }),
    ] as any));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Asset form work-1')).toBeTruthy();
    expect(screen.getByText('Saved draft none')).toBeTruthy();
  });

  it.each(['discarded', 'accepted', 'submitted'])('skips the %s Continue draft and opens the saved capture', async (state) => {
    spies.push(
      jest.spyOn(OfflineCaptureStore, 'listContinuations').mockResolvedValue([
        { id: 'continue-1', setup, successorDraftId: 'next-lot', successorCaptureId: 'next-capture' },
      ] as any),
      jest.spyOn(OfflineCaptureStore, 'getDraft').mockResolvedValue(
        draft('next-lot', 0, '2026-12-16T10:00:00Z', { captureId: 'next-capture', submissionState: state }) as any
      ),
      jest.spyOn(OfflineCaptureStore, 'listDrafts').mockResolvedValue([
        draft('capture', 40, '2026-12-15T21:09:51Z'),
      ] as any)
    );
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Saved draft capture')).toBeTruthy();
  });

  it('keeps the form closed if the local draft lookup fails', async () => {
    spies.push(jest.spyOn(OfflineCaptureStore, 'listDrafts').mockRejectedValue(new Error('Cannot read local drafts.')));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Cannot read local drafts.')).toBeTruthy();
    expect(screen.queryByText('Saved draft none')).toBeNull();
  });

  it('opens a Continue request’s next lot before any other saved draft', async () => {
    spies.push(
      jest.spyOn(OfflineCaptureStore, 'listContinuations').mockResolvedValue([
        { id: 'continue-1', setup: { workItemId: 'work-1' }, successorDraftId: 'next-lot', successorCaptureId: 'next-capture' },
      ] as any),
      jest.spyOn(OfflineCaptureStore, 'getDraft').mockResolvedValue({
        ...draft('next-lot', 0, '2026-12-16T10:00:00Z'), captureId: 'next-capture',
      } as any)
    );
    const list = jest.spyOn(OfflineCaptureStore, 'listDrafts').mockResolvedValue([draft('capture', 1284, '2026-12-15T21:09:51Z')] as any);
    spies.push(list);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
    expect(await screen.findByText('Saved draft next-lot')).toBeTruthy();
    expect(list).not.toHaveBeenCalled();
  });
});

it('opens the current assigned queue directly without the legacy localhost proxy', async () => {
  await render(<AuctionManagementScreen onOpenDrawer={jest.fn()} onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Contract 93530')).toBeTruthy();
  expect(legacyService.getTasks).not.toHaveBeenCalled();
  expect(legacyService.getTask).not.toHaveBeenCalled();
  expect(auctioneerService.getStatus).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Auctionsoft')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh incoming contracts' }));
  expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(true);
  expect(legacyService.getTasks).not.toHaveBeenCalled();
});

it('matches Pristine web Outstanding and Completed without hiding unsent or released claims', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockResolvedValue([
      available,
      {
        ...available,
        cycleKey: 'sent',
        contractNo: '90002',
        status: 'sent',
        claimedByMe: true,
        workItemId: 'sent-work',
      },
      {
        ...available,
        cycleKey: 'created',
        contractNo: '90003',
        status: 'report_created',
        claimedByMe: true,
        workItemId: 'created-work',
      },
      {
        ...available,
        cycleKey: 'released',
        contractNo: '90004',
        status: 'abandoned',
        claimedByMe: true,
      },
    ]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByRole('tab', { name: 'Outstanding contracts, 3' })).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Completed contracts, 1' })).toBeTruthy();
  expect(screen.getByText('Contract 90003')).toBeTruthy();
  expect(screen.getByText('Contract 90004')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Open contract 90004' })).toBeNull();
  expect(screen.queryByText('Contract 90002')).toBeNull();
  await fireEvent.press(screen.getByRole('tab', { name: 'Completed contracts, 1' }));
  expect(screen.getByText('Contract 90002')).toBeTruthy();
  expect(screen.getByText('Sent to Auctioneer')).toBeTruthy();
  expect(screen.queryByText('Contract 90003')).toBeNull();
  jest
    .mocked(auctioneerService.getSetup)
    .mockResolvedValue({ ...setup, reportId: 'saved-sent', status: 'sent' });
  const open = screen.getByRole('button', { name: 'Open contract 90002' });
  await fireEvent.press(open);
  expect(auctioneerService.getSetup).toHaveBeenCalledWith('sent-work');
  expect(auctioneerService.claim).not.toHaveBeenCalled();
});

it('shows contract description and explicit contact roles from the API', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockResolvedValue([
      {
        ...available,
        description: 'Farm equipment',
        consignorName: 'Consignor name',
        salespersonName: 'Salesperson name',
      },
    ]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Description: Farm equipment')).toBeTruthy();
  expect(screen.getByText('Consignor: Consignor name')).toBeTruthy();
  expect(screen.getByText('Salesperson: Salesperson name')).toBeTruthy();
});

// Owner, 2026-12-04: "fix the Incoming contract cards" (phone screenshots).
describe('compact contract card', () => {
  it('names a customer who is also the consignor once, in normal case and with a plural that fits', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      {
        ...available,
        customerName: 'Test Dummy-one-oh-one',
        consignorName: ' test dummy-one-oh-one ',
        eventTitle: 'LINKED EVENT FOR C#826062 - LINKED TO EVENT REGINA WEEKLY AUCTION SALE (REMARKETING TRAINING) R0310',
        lotCount: 1,
      },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Test Dummy-one-oh-one')).toBeTruthy();
    expect(screen.queryByText(/^Consignor:/)).toBeNull();
    expect(
      screen.getByText('Linked Event for C#826062 - Linked to Event Regina Weekly Auction Sale (Remarketing Training) R0310')
    ).toBeTruthy();
    expect(screen.getByText('1 imported lot')).toBeTruthy();
    expect(screen.getByText('Available')).toBeTruthy();
  });

  it('leaves out an event given as N/A', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...available, eventTitle: 'N/A' }]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Contract 93530')).toBeTruthy();
    expect(screen.queryByText('N/A')).toBeNull();
    expect(screen.getByText('Regina')).toBeTruthy();
  });

  // Owner, 2026-12-04: "can you number the files in incoming?"
  it('numbers the cards of the shown list from 1', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      available,
      { ...available, cycleKey: 'cycle-2', contractId: 'contract-2', contractNo: '93531' },
      { ...completed, cycleKey: 'cycle-3', contractId: 'contract-3', contractNo: '93532' },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByLabelText('1 of 2')).toBeTruthy();
    expect(screen.getByLabelText('2 of 2')).toBeTruthy();
    await fireEvent.press(screen.getByRole('tab', { name: 'Completed contracts, 1' }));
    expect(await screen.findByLabelText('1 of 1')).toBeTruthy();
    expect(screen.queryByLabelText('2 of 2')).toBeNull();
  });

  it('says nothing about Re-Open on an unsent contract that cannot be re-opened', async () => {
    jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue({
      reopen: { allowed: false, reason: 'LOTS_CLOSING_STARTED', reopenUntil: '2026-12-04T19:00:00.000Z' },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Open contract 93530 as Asset' })).toBeTruthy();
    await act(async () => Promise.resolve());
    expect(auctioneerService.getCapturePermission).toHaveBeenCalledWith('contract-1');
    expect(screen.queryByText(/Re-open until/)).toBeNull();
    expect(screen.queryByText(/Lots have started closing/)).toBeNull();
    expect(screen.queryByText(/Checking Re-Open/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Re-Open/ })).toBeNull();
  });

  it('explains a refused Re-Open on a sent contract, without a deadline', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([completed]);
    jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue({
      reopen: { allowed: false, reason: 'EVENT_CLOSED', reopenUntil: '2026-09-15T18:00:00.000Z' },
    });
    await showCompleted();
    expect(await screen.findByText(/This event is closed or cancelled/)).toBeTruthy();
    expect(screen.queryByText(/Re-open until/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Re-Open/ })).toBeNull();
  });
});

it('shows Retry instead of an empty success state or internal URL when the provider fails', async () => {
  jest
    .mocked(auctioneerService.getIncoming)
    .mockRejectedValueOnce({
      response: {
        status: 502,
        data: {
          message:
            'Could not reach Auctionsoft at http://127.0.0.1:3331/api/integrations/auction-management/tasks: fetch failed',
        },
      },
    });
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText(/server could not connect to Auctioneer/)).toBeTruthy();
  expect(screen.queryByText(/127\.0\.0\.1|fetch failed|No outstanding/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry assigned contracts' }));
  expect(await screen.findByText('Contract 93530')).toBeTruthy();
});

it('retains previously loaded contracts while a refresh fails', async () => {
  await render(<AuctionManagementScreen onOpenDrawer={jest.fn()} onOpenReport={jest.fn()} />);
  await screen.findByText('Contract 93530');
  jest.mocked(auctioneerService.getIncoming).mockRejectedValueOnce(new Error('Network Error'));
  await fireEvent.press(screen.getByRole('button', { name: 'Refresh incoming contracts' }));
  expect(await screen.findByText(/Showing the last loaded contracts/)).toBeTruthy();
  expect(screen.getByText('Contract 93530')).toBeTruthy();
  expect(screen.queryByText(/No outstanding/)).toBeNull();
});

it('does not open a blank form when a saved work item is no longer editable', async () => {
  jest
    .mocked(auctioneerService.getSetup)
    .mockResolvedValue({ ...setup, status: 'sent', reportId: undefined });
  jest
    .mocked(auctioneerService.getIncoming)
    .mockResolvedValue([
      { ...available, status: 'report_created', claimedByMe: true, workItemId: 'work-1' },
    ]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 93530' }));
  expect(await screen.findByText(/no longer available for a new capture/)).toBeTruthy();
  expect(screen.queryByText('Asset form work-1')).toBeNull();
});

it('ignores a late failed claim after the sign-in session changes', async () => {
  let reject!: (cause: unknown) => void;
  jest.mocked(auctioneerService.claim).mockReturnValue(
    new Promise((_, fail) => {
      reject = fail;
    })
  );
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await fireEvent.press(
    await screen.findByRole('button', { name: 'Open contract 93530 as Asset' })
  );
  invalidateAuthOperations();
  await act(async () => reject(new Error('Previous account private error')));
  expect(screen.queryByText('Previous account private error')).toBeNull();
  expect(screen.queryByText('Asset form work-1')).toBeNull();
});

it('provides a reachable Incoming entry in the listing drawer', async () => {
  const onNavigate = jest.fn();
  const onClose = jest.fn();
  await render(
    <DrawerContent activeScreen="auctionManagement" onNavigate={onNavigate} onClose={onClose} />
  );
  const incoming = screen.getByRole('button', { name: 'Incoming' });
  expect(incoming.props.accessibilityState.selected).toBe(true);
  await fireEvent.press(incoming);
  expect(onNavigate).toHaveBeenCalledWith('auctionManagement');
  expect(onClose).toHaveBeenCalledTimes(1);
});

const completed = { ...available, status: 'sent' as const, claimedByMe: true, workItemId: 'old-work' };

it('retains receipt revision 42 while waiting but lets fresh server revision 43 replace it', () => {
  expect(retainAuctioneerAccessRevision(available, 42).accessRevision).toBe(42);
  expect(retainAuctioneerAccessRevision({ ...available, accessRevision: 43 }, 42).accessRevision).toBe(43);
  expect(retainAuctioneerAccessRevision({ ...available, accessRevision: 0 }, 42).accessRevision).toBe(0);
});
const canReopen = { reopen: { allowed: true, reason: null, reopenUntil: '2026-10-27T15:00:00.000Z' }, accessRevision: 3 };
const showCompleted = async () => {
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await fireEvent.press(await screen.findByRole('tab', { name: 'Completed contracts, 1' }));
};

it('offers Re-Open for fresh upstream permission even when the local row is still unsent', async () => {
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue(canReopen);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByRole('button', { name: 'Re-Open contract 93530' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Open contract 93530 as Asset' })).toBeTruthy();
  expect(auctioneerService.reopenContract).not.toHaveBeenCalled();
});

it('loads Re-Open permission only for rendered Completed cards and never infers it from the deadline', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...completed, reopenUntil: '2099-10-27T15:00:00.000Z' }]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  await screen.findByRole('tab', { name: 'Completed contracts, 1' });
  expect(auctioneerService.getCapturePermission).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('tab', { name: 'Completed contracts, 1' }));
  await screen.findByText('Contract 93530');
  expect(auctioneerService.getCapturePermission).toHaveBeenCalledWith('contract-1');
  expect(screen.queryByRole('button', { name: 'Re-Open contract 93530' })).toBeNull();
  expect(auctioneerService.reopenContract).not.toHaveBeenCalled();
});

it('rechecks permission, locks duplicate taps and reloads fresh work after confirmed Re-Open', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValueOnce([completed]).mockResolvedValue([{ ...available, cycleKey: 'fresh-cycle', kind: 'unknown', lotCount: 0 }]);
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue(canReopen);
  let finish!: (value: any) => void;
  jest.mocked(auctioneerService.reopenContract).mockReturnValue(new Promise((done) => { finish = done; }));
  await showCompleted();
  const action = await screen.findByRole('button', { name: 'Re-Open contract 93530' });
  await fireEvent.press(action);
  await fireEvent.press(action);
  expect(auctioneerService.getCapturePermission).toHaveBeenCalledTimes(2);
  expect(auctioneerService.reopenContract).toHaveBeenCalledTimes(1);
  await act(async () => finish({ contractId: 'contract-1', reopened: true, alreadyOpen: false, accessRevision: 4 }));
  expect(await screen.findByText(/Contract re-opened. Choose Asset/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open contract 93530 as Asset' }));
  expect(auctioneerService.claim).toHaveBeenCalledWith('fresh-cycle', 'asset');
  expect(auctioneerService.getSetup).not.toHaveBeenCalled();
});

it('does not post when fresh permission revokes a previously displayed Re-Open', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([completed]);
  jest.mocked(auctioneerService.getCapturePermission)
    .mockResolvedValueOnce(canReopen)
    .mockResolvedValue({ reopen: { allowed: false, reason: 'LOTS_CLOSING_STARTED', reopenUntil: null } });
  await showCompleted();
  await fireEvent.press(await screen.findByRole('button', { name: 'Re-Open contract 93530' }));
  expect((await screen.findAllByText(/Lots have started closing/)).length).toBeGreaterThan(0);
  expect(auctioneerService.reopenContract).not.toHaveBeenCalled();
  expect(screen.queryByText(/Contract re-opened/)).toBeNull();
});

it('shows a refusal reason, refreshes permission and retains the previous report', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([completed]);
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValueOnce(canReopen).mockResolvedValueOnce(canReopen)
    .mockResolvedValue({ reopen: { allowed: false, reason: 'EVENT_CLOSED', reopenUntil: null } });
  jest.mocked(auctioneerService.reopenContract).mockRejectedValue({ response: { status: 409, data: { code: 'EVENT_CLOSED' } } });
  await showCompleted();
  await fireEvent.press(await screen.findByRole('button', { name: 'Re-Open contract 93530' }));
  expect((await screen.findAllByText(/This event is closed or cancelled/)).length).toBeGreaterThan(0);
  expect(screen.getByText('Contract 93530')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Re-Open contract 93530' })).toBeNull();
  expect(auctioneerService.getCapturePermission).toHaveBeenCalledTimes(3);
  expect(auctioneerService.claim).not.toHaveBeenCalled();
});

it('requires an explicit outcome check after an uncertain POST, even when ordinary permission is now false', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValueOnce([completed]).mockResolvedValue([available]);
  const pending = { reopen: { allowed: false, reason: null, reopenUntil: null }, confirmationPending: true };
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValueOnce(canReopen).mockResolvedValueOnce(canReopen).mockResolvedValue(pending);
  jest.mocked(auctioneerService.reopenContract).mockRejectedValueOnce(new Error('Network Error')).mockResolvedValue({ contractId: 'contract-1', reopened: false, alreadyOpen: true, accessRevision: 4 });
  await showCompleted();
  await fireEvent.press(await screen.findByRole('button', { name: 'Re-Open contract 93530' }));
  const check = await screen.findByRole('button', { name: 'Check Re-Open contract 93530' });
  expect(auctioneerService.reopenContract).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Contract re-opened/)).toBeNull();
  await fireEvent.press(check);
  expect(await screen.findByText(/This contract is already open. Choose Asset/)).toBeTruthy();
  expect(auctioneerService.reopenContract).toHaveBeenCalledTimes(2);
});

it('ignores a late Re-Open success after the sign-in session changes', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([completed]);
  jest.mocked(auctioneerService.getCapturePermission).mockResolvedValue(canReopen);
  let finish!: (value: any) => void;
  jest.mocked(auctioneerService.reopenContract).mockReturnValue(new Promise((done) => { finish = done; }));
  await showCompleted();
  await fireEvent.press(await screen.findByRole('button', { name: 'Re-Open contract 93530' }));
  invalidateAuthOperations();
  await act(async () => finish({ contractId: 'contract-1', reopened: true, accessRevision: 4 }));
  expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/Contract re-opened/)).toBeNull();
});

it('does not turn a stale outcome-check action into a new Re-Open intent', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([completed]);
  jest.mocked(auctioneerService.getCapturePermission)
    .mockResolvedValueOnce({ reopen: { allowed: false, reason: null, reopenUntil: null }, confirmationPending: true })
    .mockResolvedValue(canReopen);
  await showCompleted();
  await fireEvent.press(await screen.findByRole('button', { name: 'Check Re-Open contract 93530' }));
  expect(await screen.findByText(/Refresh Incoming to check its status/)).toBeTruthy();
  expect(auctioneerService.reopenContract).not.toHaveBeenCalled();
});

// owner 2026-10-28: a Proposal worked from its list shows how many listed items
// this user still has to capture; any other lots-free row reads as before.
it('labels a Proposal list row with its listed items to capture', async () => {
  jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
    { ...available, kind: 'unknown', lotCount: 3, proposalList: true },
    { ...available, cycleKey: 'cycle-2', contractNo: '93531', kind: 'unknown', lotCount: 1, proposalList: true },
    { ...available, cycleKey: 'cycle-3', contractNo: '93532', kind: 'unknown', lotCount: 0 },
  ]);
  await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
  expect(await screen.findByText('Proposal list · 3 listed items to capture')).toBeTruthy();
  expect(screen.getByText('Proposal list · 1 listed item to capture')).toBeTruthy();
  expect(screen.getByText('New lot capture')).toBeTruthy();
});

/*
 * Arrival Photos tab (owner, 2026-11-03): lots the office asked this user to
 * photograph on arrival. "Take photos" opens Lot Listing with the switch on
 * for that request; an unreadable list never stops the contracts loading.
 */
describe('Arrival Photos tab', () => {
  const request = {
    requestId: 'request-1',
    requestedAt: '2026-11-03T15:42:00Z',
    requestedBy: 'Shelby Office',
    lotId: 'lot-1',
    lotNumber: '3012',
    description: '2014 John Deere 8360R tractor',
    serialNumber: '1RW8360R',
    make: null,
    model: null,
    year: null,
    location: 'Regina, SK',
    contractId: 'contract-9',
    contractNumber: '825712',
    consignorName: 'Dale Kostenuk',
    eventNumber: null,
    officeOnlyPhotoCount: 0,
  };

  it('lists the requests and opens Lot Listing for the chosen one', async () => {
    jest.mocked(auctioneerService.getArrivalPhotoRequests).mockResolvedValue([request]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('tab', { name: /^Arrival photo requests, \d+$/ }));
    expect(await screen.findByText('Lot 3012')).toBeTruthy();
    expect(screen.getByText('S/N 1RW8360R')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Take arrival photos for lot 3012' }));
    expect(await screen.findByText('Lot form arrival request-1')).toBeTruthy();
    expect(auctioneerService.claim).not.toHaveBeenCalled();
  });

  // Owner, 2026-11-04, phone screenshot: "arrange this". Completed had wrapped
  // onto a second line behind a camera and the words "Arrival photos", and
  // "Outstanding" split mid-word as "Outsta / nding".
  it('lays Waiting and Completed out as one row of equal halves, and never splits a tab word', async () => {
    jest.mocked(auctioneerService.getArrivalPhotoRequests).mockResolvedValue([request]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('tab', { name: /^Arrival photo requests, \d+$/ }));
    const waiting = await screen.findByRole('tab', { name: 'Waiting arrival photo requests, 1' });
    const completed = screen.getByRole('tab', { name: /^Completed arrival photo requests/ });
    expect(StyleSheet.flatten(waiting.props.style)).toMatchObject({ flex: 1 });
    expect(StyleSheet.flatten(completed.props.style)).toMatchObject({ flex: 1 });
    expect(screen.queryByText('Arrival photos')).toBeNull();
    // 2026-12-04: each tab name sits on one line that shrinks to fit, so a
    // word is never split; the count is a separate pill.
    for (const name of ['Outstanding', 'Completed', 'Arrival Photos']) {
      for (const label of screen.getAllByText(name)) {
        expect(label.props.numberOfLines).toBe(1);
        expect(label.props.adjustsFontSizeToFit).toBe(true);
      }
    }
    expect(screen.getByRole('tab', { name: 'Outstanding contracts, 1' })).toBeTruthy();
  });

  it('still loads the contracts when the arrival list cannot be read', async () => {
    jest.mocked(auctioneerService.getArrivalPhotoRequests).mockRejectedValue(new Error('offline'));
    jest.mocked(auctioneerService.getCompletedArrivalPhotoRequests).mockRejectedValue(new Error('offline'));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Contract 93530')).toBeTruthy();
    expect(screen.queryByText(/Retry/)).toBeNull();
  });

  // Owner, 2026-11-04: Waiting / Completed inside the tab, as on the website.
  it('lists the sent requests under Completed, with when and how many photos', async () => {
    const { officeOnlyPhotoCount: _notOnACompletedRequest, ...rest } = request;
    jest.mocked(auctioneerService.getArrivalPhotoRequests).mockResolvedValue([request]);
    jest.mocked(auctioneerService.getCompletedArrivalPhotoRequests).mockResolvedValue([
      { ...rest, requestId: 'done-1', lotNumber: '0563', receivedAt: '2026-11-04T19:20:00Z', photoCount: 12 },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('tab', { name: /^Arrival photo requests, \d+$/ }));
    expect(await screen.findByRole('tab', { name: 'Waiting arrival photo requests, 1' })).toBeTruthy();
    await fireEvent.press(screen.getByRole('tab', { name: 'Completed arrival photo requests, 1' }));
    expect(await screen.findByText('Lot 0563')).toBeTruthy();
    expect(screen.getByLabelText('12 photos')).toBeTruthy();
    expect(screen.getByText(/^Sent /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Take arrival photos/ })).toBeNull();
  });
  it('shows failed Completed history as unavailable and retries without false empty history', async () => {
    jest.mocked(auctioneerService.getCompletedArrivalPhotoRequests).mockRejectedValueOnce(new Error('offline'));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('tab', { name: /^Arrival photo requests, \d+$/ }));
    await fireEvent.press(screen.getByRole('tab', { name: 'Completed arrival photo requests, 0' }));
    expect(screen.queryByText(/No arrival photos sent yet/)).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry completed arrival photos' });
    jest.mocked(auctioneerService.getCompletedArrivalPhotoRequests).mockResolvedValue([{ ...request, requestId:'completed-one', receivedAt:null, photoCount:4 }]);
    await fireEvent.press(retry);
    expect(await screen.findByLabelText('4 photos')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry completed arrival photos' })).toBeNull();
  });

  it('moves to Completed only after successful Arrival Send, not cancellation', async () => {
    jest.mocked(auctioneerService.getArrivalPhotoRequests).mockResolvedValue([request]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('tab', { name: /^Arrival photo requests, \d+$/ }));
    await fireEvent.press(screen.getByRole('button', { name:'Take arrival photos for lot 3012' }));
    await fireEvent.press(screen.getByRole('button', { name:'Cancel arrival capture' }));
    expect(screen.getByRole('tab', { name:'Waiting arrival photo requests, 1' }).props.accessibilityState.selected).toBe(true);
    await fireEvent.press(await screen.findByRole('button', { name:'Take arrival photos for lot 3012' }));
    await fireEvent.press(screen.getByRole('button', { name:'Confirm arrival send' }));
    expect(screen.getByRole('tab', { name:'Completed arrival photo requests, 0' }).props.accessibilityState.selected).toBe(true);
  });

});

/*
  Appraisals on the phone (2026-12-07): contract 826095 was in Riley's
  Incoming on the website but not in the app.
*/
describe('an Appraisal from Auctioneer 2.0', () => {
  let owner: jest.SpyInstance;
  beforeEach(() => {
    owner = jest.spyOn(OfflineCaptureStore, 'getOwnerId').mockReturnValue('owner');
  });
  afterEach(() => owner.mockRestore());

  const appraisal: AuctioneerIncomingItem = {
    cycleKey: 'appraisal-cycle',
    contractId: 'a2-contract',
    contractNo: '826095',
    customerName: 'Insurer Ltd',
    eventTitle: '',
    location: 'Regina, Saskatchewan, Canada',
    kind: 'salvageAppraisal',
    lotCount: 2,
    status: 'available',
    claimedByMe: false,
    selectedReportType: 'asset',
    alsoWith: [{ id: 'u2', name: 'Sam' }],
  };
  const mine = (extra: Partial<AuctioneerIncomingItem>): AuctioneerIncomingItem => ({
    ...appraisal,
    status: 'report_created',
    claimedByMe: true,
    claimedBy: { id: 'owner', name: 'Test appraiser' },
    workItemId: 'appraisal-work',
    ...extra,
  });

  it('is listed with its items and the other people, opens only as an Asset report when shared, and offers no Re-Open', async () => {
    // Signed out, as the other open-form tests are: no saved draft is looked up.
    owner.mockReturnValue(null);
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...appraisal, reportTypes: ['asset'] }]);
    jest.mocked(auctioneerService.claim).mockResolvedValue({ ...setup, workItemId: 'appraisal-work', kind: 'salvageAppraisal', lots: [] });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Contract 826095')).toBeTruthy();
    expect(screen.getByText('2 Schedule A items · Appraisal')).toBeTruthy();
    expect(screen.getByText('Also with: Sam')).toBeTruthy();
    // Owner 2026-12-19: no Lot Listing on an Appraisal; Salvage is for one person only.
    expect(screen.queryByRole('button', { name: 'Open contract 826095 as Lot Listing' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open contract 826095 as Salvage' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open contract 826095 as Asset' }));
    expect(auctioneerService.claim).toHaveBeenCalledWith('appraisal-cycle', 'asset');
    expect(await screen.findByText('Asset form appraisal-work')).toBeTruthy();
    expect(auctioneerService.getCapturePermission).not.toHaveBeenCalled();
  });

  it('sends the approved report to Auctioneer 2.0 and moves it to Completed', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([mine({ salvageReturn: { state: 'ready' } })]);
    jest.mocked(auctioneerService.sendAppraisalReport).mockResolvedValue({
      workItemId: 'appraisal-work', status: 'sent', salvageReturn: { state: 'sent' },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText(/The report is approved and released/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Send the report for contract 826095 to Auctioneer 2.0' }));
    });
    expect(auctioneerService.sendAppraisalReport).toHaveBeenCalledWith('appraisal-work');
    expect(await screen.findByText(/the report was sent to Auctioneer 2.0/)).toBeTruthy();
    expect(screen.queryByText('Contract 826095')).toBeNull();
  });

  it('shows a failed send with its reason and Retry', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      mine({ salvageReturn: { state: 'failed', error: 'Auctioneer 2.0 refused the PDF.' } }),
    ]);
    jest.mocked(auctioneerService.sendAppraisalReport).mockResolvedValue({
      workItemId: 'appraisal-work', status: 'report_created', salvageReturn: { state: 'failed', error: 'Still refused.' },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Auctioneer 2.0 refused the PDF.')).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Retry sending the report for contract 826095 to Auctioneer 2.0' }));
    });
    expect(await screen.findAllByText('Still refused.')).not.toHaveLength(0);
  });

  it('says to wait for approval, without a Send button, until the report is approved', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([mine({ salvageReturn: { state: 'awaiting_approval' } })]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText(/once it is approved and released/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /to Auctioneer 2.0/ })).toBeNull();
    expect(screen.getByText('View report')).toBeTruthy();
  });

  /*
    Owner 2026-12-19: "can the add Salvage option so user can do salvage
    report?", "Remove the Lot Listing", "Salvage is only done by one person."
  */
  const solo: AuctioneerIncomingItem = { ...appraisal, alsoWith: undefined, reportTypes: ['asset', 'salvage'] };
  const salvageSetup = {
    workItemId: 'salvage-work', cycleKey: 'appraisal-cycle', kind: 'salvageAppraisal' as const, reportType: 'salvage' as const,
    clientSubmissionId: 'appraisal:salvage', status: 'claimed' as const, reportId: null,
    contract: { id: 'a2-contract', contractNo: '826095', customerName: 'Insurer Ltd', location: '' },
    salvageAppraisal: { items: [] },
  };

  it('offers Asset Listing and Salvage, not Lot Listing, when pushed to one person', async () => {
    const onOpenReport = jest.fn();
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([solo]);
    jest.mocked(auctioneerService.claimSalvage).mockResolvedValue(salvageSetup);
    await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
    expect(await screen.findByText('Contract 826095')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open contract 826095 as Asset' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open contract 826095 as Lot Listing' })).toBeNull();
    expect(screen.getByText('Salvage')).toBeTruthy();

    // It asks first, since the Appraisal then stays a Salvage report (2026-12-19).
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.text === 'Open as Salvage')?.onPress?.();
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Open contract 826095 as Salvage' }));
    expect(alert).toHaveBeenCalledWith('Open as Salvage?', expect.stringContaining('Contract 826095 becomes your Salvage report'), expect.any(Array), expect.any(Object));
    alert.mockRestore();
    expect(auctioneerService.claimSalvage).toHaveBeenCalledWith('appraisal-cycle');
    expect(auctioneerService.claim).not.toHaveBeenCalled();
    expect(await screen.findByText('Salvage form salvage-work')).toBeTruthy();

    // Once the upload is accepted, its preview opens.
    await fireEvent.press(screen.getByRole('button', { name: 'Salvage upload accepted' }));
    expect(onOpenReport).toHaveBeenCalledWith('salvage-report', 'salvage');
    expect(screen.queryByText('Salvage form salvage-work')).toBeNull();
  });

  it('claims nothing when Open as Salvage is cancelled', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([solo]);
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.text === 'Cancel')?.onPress?.();
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 826095 as Salvage' }));
    expect(auctioneerService.claimSalvage).not.toHaveBeenCalled();
    alert.mockRestore();
  });

  it('offers only Salvage on a legacy Appraisal, from a new or an older server', async () => {
    for (const reportTypes of [['salvage'] as const, undefined]) {
      jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...appraisal, alsoWith: undefined, selectedReportType: 'salvage', reportTypes: reportTypes ? [...reportTypes] : undefined }]);
      const view = await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
      expect(await screen.findByRole('button', { name: 'Open contract 826095 as Salvage' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Open contract 826095 as Asset' })).toBeNull();
      await view.unmount();
    }
  });

  it('refreshes the card and shows the reason when opening as Salvage is refused', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([solo]);
    jest.mocked(auctioneerService.claimSalvage).mockRejectedValue(new Error('Salvage is done by one person. This Appraisal was pushed to several people, so open it as Asset and merge your reports.'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      buttons?.find((button) => button.text === 'Open as Salvage')?.onPress?.();
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 826095 as Salvage' }));
    expect(await screen.findByText(/Salvage is done by one person/)).toBeTruthy();
    expect(jest.mocked(auctioneerService.getIncoming).mock.calls.length).toBeGreaterThanOrEqual(2);
    alert.mockRestore();
  });

  it('opens the Salvage form again for an Appraisal claimed as Salvage', async () => {
    const onOpenReport = jest.fn();
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([mine({ status: 'claimed', selectedReportType: 'salvage', workItemId: 'salvage-work' })]);
    jest.mocked(auctioneerService.getSalvageSetup).mockResolvedValue(salvageSetup);
    // The form this phone saved for it opens, never an empty one over it (2026-12-23).
    mockSavedSalvage.mockResolvedValueOnce({ id: 'saved-form' });
    await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
    expect(await screen.findByText('Open Salvage form')).toBeTruthy();
    expect(screen.queryByText(/Asset Insight website/)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open contract 826095' }));
    expect(auctioneerService.getSalvageSetup).toHaveBeenCalledWith('salvage-work');
    expect(auctioneerService.getSetup).not.toHaveBeenCalled();
    expect(await screen.findByText('Salvage form salvage-work')).toBeTruthy();
    expect(mockSavedSalvage).toHaveBeenCalledWith('salvage-work');
    expect(screen.getByText('Saved Salvage form saved-form')).toBeTruthy();
  });

  it('opens the Salvage preview for an Appraisal whose Salvage report is made', async () => {
    const onOpenReport = jest.fn();
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([mine({ selectedReportType: 'salvage', workItemId: 'salvage-work' })]);
    jest.mocked(auctioneerService.getSalvageSetup).mockResolvedValue({ ...salvageSetup, status: 'report_created', reportId: 'salvage-report' });
    await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Open contract 826095' }));
    expect(onOpenReport).toHaveBeenCalledWith('salvage-report', 'salvage');
  });
});

/*
 * A Proposal shared by several people (owner 2026-12-11): everyone claims
 * their own copy and sends their report to the Originator, the salesperson
 * named on it, who merges them into one and sends that one to Auctioneer 2.0.
 * "The 'Send to Originator' button will only show when it is applicable."
 */
describe('a shared Proposal and its Originator', () => {
  let owner: jest.SpyInstance;
  let alert: jest.SpyInstance;
  beforeEach(() => {
    owner = jest.spyOn(OfflineCaptureStore, 'getOwnerId').mockReturnValue('owner');
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => {
    owner.mockRestore();
    alert.mockRestore();
  });

  const pat = { id: 'u-pat', name: 'Pat Seller', isMe: false };
  const proposal: AuctioneerIncomingItem = {
    ...available,
    cycleKey: 'proposal-cycle',
    contractId: 'p-contract',
    contractNo: '826200',
    kind: 'unknown',
    lotCount: 0,
    status: 'report_created',
    claimedByMe: true,
    workItemId: 'my-work',
    selectedReportType: 'asset',
    salespersonName: 'Pat Seller',
  };
  const canSend: AuctioneerIncomingItem = { ...proposal, sharedProposal: { originator: pat, canSendToOriginator: true } };
  const sent: AuctioneerIncomingItem = {
    ...proposal,
    sharedProposal: { originator: pat, sentToOriginator: { at: '2026-12-11T15:00:00.000Z' } },
  };
  const sam = { workItemId: 'w-sam', fromName: 'Sam', reportId: 'r-sam', at: '2026-12-11T14:00:00.000Z', merged: false };
  const kim = { workItemId: 'w-kim', fromName: 'Kim', reportId: 'r-kim', at: '2026-12-11T14:30:00.000Z', merged: false };
  const originatorRow = (sharedProposal: Omit<NonNullable<AuctioneerIncomingItem['sharedProposal']>, 'originator'>, extra: Partial<AuctioneerIncomingItem> = {}): AuctioneerIncomingItem => ({
    ...proposal,
    ...extra,
    sharedProposal: { originator: { ...pat, isMe: true }, ...sharedProposal },
  });
  const merged = { workItemId: 'my-work', reportId: 'r-merged', status: 'processing', resumed: false, sourceCount: 3, mergedFrom: ['Sam', 'Kim'], lotCount: 9, conflictCount: 0 };
  const pressSend = (buttons?: { text?: string; onPress?: () => void }[]) => buttons?.find((button) => button.text === 'Send')?.onPress?.();

  it('shows Send to the Originator only on the card where the server says it applies', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      canSend,
      { ...proposal, cycleKey: 'p2', contractId: 'p2', contractNo: '826201', workItemId: 'w2', sharedProposal: { originator: pat } },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Send the report for contract 826200 to Pat Seller' })).toBeTruthy();
    expect(screen.getAllByText('Send to Pat Seller')).toHaveLength(1);
    expect(screen.getByText('Contract 826201')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /826201 to Pat Seller/ })).toBeNull();
    expect(screen.queryByText(/to merge/)).toBeNull();
    expect(screen.queryByText('Take back')).toBeNull();
    expect(screen.queryByText(/is working on this contract/)).toBeNull();
    // Both still open their own report.
    expect(screen.getByRole('button', { name: 'Open contract 826200' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Open contract 826201' })).toBeTruthy();
  });

  it('asks first, then sends the report to the Originator and refreshes Incoming', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValueOnce([canSend]).mockResolvedValue([sent]);
    jest.mocked(auctioneerService.sendToOriginator).mockResolvedValue({
      workItemId: 'my-work', originatorId: 'u-pat', sentToOriginator: { name: 'Pat Seller', at: '2026-12-11T15:00:00.000Z' },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    const send = await screen.findByRole('button', { name: 'Send the report for contract 826200 to Pat Seller' });
    await fireEvent.press(send);
    expect(alert).toHaveBeenCalledWith(
      'Send to Pat Seller?',
      "Pat Seller merges everyone's reports for contract 826200 and sends one report to Auctioneer 2.0. You can take yours back until then.",
      [expect.objectContaining({ text: 'Cancel', style: 'cancel' }), expect.objectContaining({ text: 'Send' })]
    );
    // Cancel (the dialog closed without Send) sends nothing.
    expect(auctioneerService.sendToOriginator).not.toHaveBeenCalled();

    alert.mockImplementation((_title, _body, buttons) => pressSend(buttons));
    await act(async () => {
      fireEvent.press(send);
    });
    expect(auctioneerService.sendToOriginator).toHaveBeenCalledWith('my-work');
    expect(await screen.findByText(/^Sent to Pat Seller to merge · .+$/)).toBeTruthy();
    expect(screen.getByText('Contract 826200: your report was sent to Pat Seller to merge.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' })).toBeTruthy();
    expect(screen.queryByText('Send to Pat Seller')).toBeNull();
    await waitFor(() => expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(2));
    expect(auctioneerService.getIncoming).toHaveBeenLastCalledWith(false);
  });

  it('shows the sent state and takes the report back without asking', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValueOnce([sent]).mockResolvedValue([canSend]);
    jest.mocked(auctioneerService.takeBackFromOriginator).mockResolvedValue({ workItemId: 'my-work', takenBack: true, originatorId: 'u-pat' });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText(/^Sent to Pat Seller to merge · .+$/)).toBeTruthy();
    expect(screen.queryByText('Send to Pat Seller')).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' }));
    });
    expect(alert).not.toHaveBeenCalled();
    expect(auctioneerService.takeBackFromOriginator).toHaveBeenCalledWith('my-work');
    expect(await screen.findByText('Contract 826200: your report was taken back from Pat Seller.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Send the report for contract 826200 to Pat Seller' })).toBeTruthy();
    expect(screen.queryByText(/^Sent to Pat Seller to merge/)).toBeNull();
    expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(2);
  });

  // The Originator's merged report already has this report: it can no longer be taken back.
  it('shows a report already in the merged report as merged, without Take back', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      { ...proposal, sharedProposal: { originator: pat, sentToOriginator: { at: '2026-12-11T15:00:00.000Z', merged: true } } },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Sent to Pat Seller · merged')).toBeTruthy();
    expect(screen.queryByText('Take back')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Take back the report/ })).toBeNull();
    expect(screen.queryByText(/Send to Pat Seller/)).toBeNull();
    expect(screen.queryByText(/to merge/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open contract 826200' })).toBeTruthy();
  });

  it('shows a Take back the server refuses because the report was merged meanwhile', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([sent]);
    const message = 'Pat Seller has already merged your report, so it can no longer be taken back. Ask them if something in it needs changing.';
    jest.mocked(auctioneerService.takeBackFromOriginator).mockRejectedValue({
      response: { status: 409, data: { success: false, code: 'auctioneer_proposal_already_merged', message } },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' }));
    });
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.queryByText(/was taken back/)).toBeNull();
  });

  it('keeps the buttons disabled while a request is in flight, and shows a refusal as the server wrote it', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([sent]);
    let refuse!: (cause: unknown) => void;
    jest.mocked(auctioneerService.takeBackFromOriginator).mockReturnValue(new Promise((_, fail) => { refuse = fail; }));
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    const takeBack = await screen.findByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' });
    await fireEvent.press(takeBack);
    expect(screen.getByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' }).props.accessibilityState).toMatchObject({ disabled: true });
    expect(screen.getByRole('button', { name: 'Open contract 826200' }).props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(takeBack);
    expect(auctioneerService.takeBackFromOriginator).toHaveBeenCalledTimes(1);
    await act(async () => refuse({ response: { status: 409, data: { success: false, code: 'auctioneer_proposal_handover_sending', message: 'Pat Seller is already sending the merged report with yours.' } } }));
    expect(await screen.findByText('Pat Seller is already sending the merged report with yours.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take back the report for contract 826200 from Pat Seller' }).props.accessibilityState).toMatchObject({ disabled: false });
  });

  it('never offers a person’s Asset report straight to Auctioneer 2.0 from Incoming', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      { ...proposal, kind: 'salvageAppraisal', salvageReturn: { state: 'ready' }, sharedProposal: { originator: pat } },
    ]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText(/The report is approved and released/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /to Auctioneer 2.0$/ })).toBeNull();
  });

  it('lists the reports sent to the Originator and merges them into one without claiming again', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([originatorRow({ received: [sam, kim] })]);
    jest.mocked(auctioneerService.mergeReceivedReports).mockResolvedValue(merged);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('Sent to you to merge')).toBeTruthy();
    expect(screen.getByText(/^Sam · .+$/)).toBeTruthy();
    expect(screen.getByText(/^Kim · .+$/)).toBeTruthy();
    expect(screen.queryByText('Merged')).toBeNull();
    expect(screen.queryByText(/Send to Pat Seller/)).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Merge the reports sent to you for contract 826200 into one report' }));
    });
    expect(auctioneerService.mergeReceivedReports).toHaveBeenCalledWith('my-work');
    expect(auctioneerService.claim).not.toHaveBeenCalled();
    expect(await screen.findByText('Contract 826200: merged report is being prepared.')).toBeTruthy();
    await waitFor(() => expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/Asset form/)).toBeNull();
  });

  it('claims an unclaimed Proposal as an Asset report first, then merges, without opening the capture form', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      originatorRow({ received: [sam] }, { status: 'available', claimedByMe: false, workItemId: undefined, selectedReportType: undefined }),
    ]);
    jest.mocked(auctioneerService.claim).mockResolvedValue({ ...setup, workItemId: 'claimed-work', cycleKey: 'proposal-cycle', kind: 'unknown', lots: [] });
    jest.mocked(auctioneerService.mergeReceivedReports).mockResolvedValue({ ...merged, workItemId: 'claimed-work' });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByRole('button', { name: 'Open contract 826200 as Asset' })).toBeTruthy();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Merge the reports sent to you for contract 826200 into one report' }));
    });
    expect(auctioneerService.claim).toHaveBeenCalledWith('proposal-cycle', 'asset');
    expect(auctioneerService.mergeReceivedReports).toHaveBeenCalledWith('claimed-work');
    expect(jest.mocked(auctioneerService.claim).mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(auctioneerService.mergeReceivedReports).mock.invocationCallOrder[0]
    );
    expect(await screen.findByText('Contract 826200: merged report is being prepared.')).toBeTruthy();
    expect(screen.queryByText('Asset form claimed-work')).toBeNull();
    expect(auctioneerService.getSetup).not.toHaveBeenCalled();
  });

  it('refreshes after a claim whose merge was refused, and says why', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      originatorRow({ received: [sam] }, { status: 'available', claimedByMe: false, workItemId: undefined, selectedReportType: undefined }),
    ]);
    jest.mocked(auctioneerService.claim).mockResolvedValue({ ...setup, workItemId: 'claimed-work' });
    jest.mocked(auctioneerService.mergeReceivedReports).mockRejectedValue({
      response: { status: 409, data: { success: false, code: 'auctioneer_proposal_nothing_received', message: 'Nobody has sent you their report for this Proposal yet.' } },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await act(async () => {
      fireEvent.press(await screen.findByRole('button', { name: 'Merge the reports sent to you for contract 826200 into one report' }));
    });
    expect(await screen.findByText('Nobody has sent you their report for this Proposal yet.')).toBeTruthy();
    expect(auctioneerService.getIncoming).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/merged report is being prepared/)).toBeNull();
  });

  it('offers Merge again for a late report, and Merged report ready with Open once everything is merged', async () => {
    const onOpenReport = jest.fn();
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([
      originatorRow({ received: [{ ...sam, merged: true }, kim], merged: { reportId: 'r-old', at: '2026-12-11T14:10:00.000Z' } }),
      originatorRow(
        { received: [{ ...sam, merged: true }], merged: { reportId: 'r-merged', at: '2026-12-11T14:40:00.000Z' } },
        { cycleKey: 'done-cycle', contractId: 'done', contractNo: '826202', workItemId: 'done-work' }
      ),
    ]);
    await render(<AuctioneerIncoming onOpenReport={onOpenReport} />);
    const again = await screen.findByRole('button', { name: 'Merge again the reports sent to you for contract 826200 into one report' });
    expect(again).toBeTruthy();
    expect(screen.getByText('Merge again')).toBeTruthy();
    expect(screen.getAllByText('Merged')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /contract 826202 into one report/ })).toBeNull();
    expect(screen.getAllByText('Merged report ready')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Open the merged report for contract 826202' }));
    expect(onOpenReport).toHaveBeenCalledWith('r-merged', 'asset');
    expect(screen.queryByRole('button', { name: 'Open the merged report for contract 826200' })).toBeNull();
  });
});

// Owner 2026-12-26: the office deleted the lot after its report was made, or pushed it again.
describe('a lot deleted in Auctioneer', () => {
  const message = 'This lot was removed in Auctioneer. Ask the office to push it again.';
  const removed: AuctioneerIncomingItem = {
    ...available, status: 'report_created', workItemId: 'work-1', claimedByMe: true, selectedReportType: 'lotListing', lotRemoved: { message },
  };
  const press = async (label: string) => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await fireEvent.press(screen.getByRole('button', { name: 'Remove contract 93530 from Incoming' }));
    const [title, body, buttons] = alert.mock.calls[0];
    alert.mockRestore();
    expect([title, body]).toEqual(['Remove from Incoming?', 'Your report and photos stay in My Reports.']);
    await act(async () => { buttons!.find((button) => button.text === label)!.onPress?.(); });
  };

  beforeEach(() => jest.mocked(auctioneerService.removeFromIncoming).mockReset().mockResolvedValue(undefined));

  it('says so, and leaves Incoming only when the person confirms Remove', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([removed]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('Removed in Auctioneer')).toBeTruthy();
    expect(screen.getByText('View report')).toBeTruthy();
    await press('Cancel');
    expect(auctioneerService.removeFromIncoming).not.toHaveBeenCalled();
    expect(screen.getByText('Contract 93530')).toBeTruthy();

    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([]);
    await press('Remove');
    expect(auctioneerService.removeFromIncoming).toHaveBeenCalledWith('work-1');
    expect(await screen.findByText('Contract 93530 was removed from Incoming. Its report is in My Reports.')).toBeTruthy();
    expect(screen.queryByText('Contract 93530')).toBeNull();
  });

  it('keeps the card and gives the reason when it cannot be removed', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([removed]);
    jest.mocked(auctioneerService.removeFromIncoming).mockRejectedValue({
      response: { status: 409, data: { message: 'This lot can still be sent. Refresh Incoming to see it.' } },
    });
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    await screen.findByText(message);
    await press('Remove');
    expect(await screen.findByText('This lot can still be sent. Refresh Incoming to see it.')).toBeTruthy();
    expect(screen.getByText('Contract 93530')).toBeTruthy();
  });

  it('says to send the report once the office pushed it again', async () => {
    jest.mocked(auctioneerService.getIncoming).mockResolvedValue([{ ...removed, lotRemoved: undefined, lotPushedAgain: true }]);
    await render(<AuctioneerIncoming onOpenReport={jest.fn()} />);
    expect(await screen.findByText('The office pushed this lot again. Send your report from My Reports.')).toBeTruthy();
    expect(screen.getByText('Ready to send')).toBeTruthy();
    expect(screen.queryByText('Remove from Incoming')).toBeNull();
  });
});
