import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ThemeProvider } from '../../context/ThemeContext';
import { invalidateAuthOperations } from '../../services/authSessionOperation';
import auctioneerDeliveryService, {
  type AuctioneerDeliverySummary,
} from '../../services/auctioneerDeliveryService';
import AuctioneerDeliveryAction from './AuctioneerDeliveryAction';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock')
);
jest.mock('react-native-safe-area-context', () => ({
  SafeAreaView: jest.requireActual('react-native').View,
}));
let mockUser: { _id: string } | null = { _id: 'owner-a' };
jest.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: mockUser }) }));
jest.mock('../../services/auctioneerDeliveryService', () => {
  const actual = jest.requireActual('../../services/auctioneerDeliveryService');
  return {
    ...actual,
    __esModule: true,
    default: { getDelivery: jest.fn(), sendDelivery: jest.fn(), closeContractPart: jest.fn() },
  };
});

const ready: AuctioneerDeliverySummary = {
  workItemId: 'work-a',
  reportId: 'report-a',
  reportModel: 'LotListing',
  reportType: 'lotListing',
  contractId: 'contract-a',
  contractNo: '93530',
  accessRevision: 2,
  state: 'ready',
  canSend: true,
  canCompleteContract: true,
  contractCompletionScope: 'user',
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function mount(delivery = ready, onUpdated = jest.fn()) {
  const view = await render(
    <ThemeProvider>
      <AuctioneerDeliveryAction delivery={delivery} onUpdated={onUpdated} />
    </ThemeProvider>
  );
  return { ...view, onUpdated };
}
async function open(retry = false) {
  await fireEvent.press(
    screen.getByRole('button', { name: retry ? 'Retry Auctioneer delivery' : 'Send to Auctioneer' })
  );
}
async function confirm() {
  await fireEvent.press(screen.getByRole('button', { name: 'Confirm send to Auctioneer' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { _id: 'owner-a' };
  jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue(ready);
  jest
    .mocked(auctioneerDeliveryService.sendDelivery)
    .mockResolvedValue({ ...ready, state: 'queued', canSend: false });
});

it('requires explicit confirmation, refreshes the exact delivery and shows queued rather than sent', async () => {
  const view = await mount();
  expect(auctioneerDeliveryService.getDelivery).not.toHaveBeenCalled();
  await open();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  expect(
    screen.getByRole('checkbox', { name: 'Close my part after sending' }).props.accessibilityState
      .checked
  ).toBe(false);
  await confirm();
  expect(auctioneerDeliveryService.getDelivery).toHaveBeenCalledWith('work-a', ready);
  expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(ready, {
    destination: 'LottingBoard',
    completeContract: false,
  });
  const queued = { ...ready, state: 'queued' as const, canSend: false };
  expect(view.onUpdated).toHaveBeenCalledWith(queued);
  await view.rerender(
    <ThemeProvider>
      <AuctioneerDeliveryAction delivery={queued} onUpdated={view.onUpdated} />
    </ThemeProvider>
  );
  expect(screen.getByText('Auctioneer delivery queued. You can continue working.')).toBeTruthy();
  expect(screen.queryByText('Sent to Auctioneer.')).toBeNull();
});

it('Cancel never reads or sends a delivery', async () => {
  await mount();
  await open();
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel Auctioneer delivery' }));
  expect(auctioneerDeliveryService.getDelivery).not.toHaveBeenCalled();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Confirm send to Auctioneer' })).toBeNull();
});

it('requires an Operations note and sends its trimmed content and explicit own-part close choice', async () => {
  await mount();
  await open();
  await fireEvent.press(screen.getByRole('radio', { name: 'Operations To-Do' }));
  await confirm();
  expect(screen.getByRole('alert').props.children).toBe(
    'Add an Operations To-Do note before sending.'
  );
  expect(auctioneerDeliveryService.getDelivery).not.toHaveBeenCalled();
  await fireEvent.changeText(
    screen.getByLabelText('Operations To-Do note'),
    '  Please photograph the serial tag.  '
  );
  await fireEvent.press(screen.getByRole('checkbox', { name: 'Close my part after sending' }));
  await confirm();
  expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(ready, {
    destination: 'OpToDoBoard',
    opTaskDescription: 'Please photograph the serial tag.',
    completeContract: true,
  });
});

it('bounds Operations notes and keeps close unavailable without server permission', async () => {
  await mount({ ...ready, canCompleteContract: false });
  await open();
  expect(screen.queryByRole('checkbox')).toBeNull();
  await fireEvent.press(screen.getByRole('radio', { name: 'Operations To-Do' }));
  expect(screen.getByLabelText('Operations To-Do note').props.maxLength).toBe(2000);
  await fireEvent.changeText(screen.getByLabelText('Operations To-Do note'), 'x'.repeat(2001));
  await confirm();
  expect(screen.getByText('Keep the Operations To-Do note within 2,000 characters.')).toBeTruthy();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
});

it.each(['not_ready', 'ready', 'failed'] as const)(
  'disables %s when the server does not allow sending',
  async (state) => {
    await mount({ ...ready, state, canSend: false });
    const button = screen.getByRole('button', {
      name: state === 'failed' ? 'Retry Auctioneer delivery' : 'Send to Auctioneer',
    });
    expect(button.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(button);
    expect(screen.queryByRole('button', { name: 'Confirm send to Auctioneer' })).toBeNull();
    expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  }
);

it.each(['queued', 'sending', 'sent', 'needs_reconciliation'] as const)(
  'does not offer a fresh send for %s',
  async (state) => {
    await mount({ ...ready, state, canSend: true });
    expect(screen.queryByRole('button', { name: 'Send to Auctioneer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry Auctioneer delivery' })).toBeNull();
    expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
    if (state === 'needs_reconciliation')
      expect(
        screen.getByText(/Open this report on the website to check and reconcile/)
      ).toBeTruthy();
  }
);

it('keeps the original failed delivery manifest and disables changing it', async () => {
  const failed: AuctioneerDeliverySummary = {
    ...ready,
    state: 'failed',
    destination: 'OpToDoBoard',
    opTaskDescription: 'Original note',
    completeContract: true,
  };
  jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue(failed);
  await mount(failed);
  await open(true);
  expect(
    screen.getByRole('radio', { name: 'Posting Board / Lien Tracker' }).props.accessibilityState
      .disabled
  ).toBe(true);
  expect(screen.getByLabelText('Operations To-Do note').props.editable).toBe(false);
  expect(screen.getByRole('checkbox').props.accessibilityState.disabled).toBe(true);
  await confirm();
  expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(failed, {
    destination: 'OpToDoBoard',
    opTaskDescription: 'Original note',
    completeContract: true,
  });
});

it.each([
  { state: 'sent', canSend: false },
  { state: 'needs_reconciliation', canSend: false },
  { canSend: false },
  { accessRevision: 3 },
  { contractId: 'another-contract' },
  { reportId: 'another-report' },
  { reportModel: 'AssetReport', reportType: 'asset' },
] as const)('refuses a changed fresh delivery %# before any mutation', async (change) => {
  jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue({ ...ready, ...change });
  await mount();
  await open();
  await confirm();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  expect(screen.getByText(/This delivery has changed/)).toBeTruthy();
});

it('refuses changed retry settings and never creates another delivery', async () => {
  const failed: AuctioneerDeliverySummary = {
    ...ready,
    state: 'failed',
    destination: 'LottingBoard',
    completeContract: false,
  };
  jest
    .mocked(auctioneerDeliveryService.getDelivery)
    .mockResolvedValue({ ...failed, destination: 'OpToDoBoard', opTaskDescription: 'Changed' });
  await mount(failed);
  await open(true);
  await confirm();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  expect(screen.getByText(/This delivery has changed/)).toBeTruthy();
});

it('refuses a retry without its saved destination', async () => {
  await mount({ ...ready, state: 'failed' });
  await open(true);
  await confirm();
  expect(screen.getByText(/saved delivery destination is missing/)).toBeTruthy();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
});

it('refuses a retry without its explicit saved close choice', async () => {
  await mount({ ...ready, state: 'failed', destination: 'LottingBoard' });
  await open(true);
  await confirm();
  expect(screen.getByText(/saved delivery close choice is missing/)).toBeTruthy();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
});

it.each([
  {
    state: 'failed',
    destination: 'OpToDoBoard',
    opTaskDescription: 'Saved retry',
    completeContract: true,
  },
  { destination: 'OpToDoBoard' },
  { opTaskDescription: 'Changed server note' },
  { completeContract: true },
  { canCompleteContract: false },
  { contractCompletionScope: 'contract' },
] as const)(
  'invalidates an open confirmation when its displayed configuration changes %#',
  async (change) => {
    const view = await mount();
    await open();
    await view.rerender(
      <ThemeProvider>
        <AuctioneerDeliveryAction delivery={{ ...ready, ...change }} onUpdated={view.onUpdated} />
      </ThemeProvider>
    );
    expect(screen.queryByRole('button', { name: 'Confirm send to Auctioneer' })).toBeNull();
    expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  }
);

it('does not confirm an old modal after the same account starts a new authentication epoch', async () => {
  await mount();
  await open();
  invalidateAuthOperations();
  await confirm();
  expect(auctioneerDeliveryService.getDelivery).not.toHaveBeenCalled();
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
});

it.each([{ canCompleteContract: false }, { contractCompletionScope: 'contract' }] as const)(
  'refuses a fresh close-authority change %# even when the delivery is still ready',
  async (change) => {
    jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue({ ...ready, ...change });
    await mount();
    await open();
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Close my part after sending' }));
    await confirm();
    expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
    expect(screen.getByText(/This delivery has changed/)).toBeTruthy();
  }
);

it('does not continue a pending preflight after a retry manifest arrives through refresh', async () => {
  const pending = deferred<AuctioneerDeliverySummary>();
  jest.mocked(auctioneerDeliveryService.getDelivery).mockReturnValue(pending.promise);
  const view = await mount();
  await open();
  await confirm();
  await view.rerender(
    <ThemeProvider>
      <AuctioneerDeliveryAction
        delivery={{
          ...ready,
          state: 'failed',
          destination: 'LottingBoard',
          completeContract: false,
        }}
        onUpdated={view.onUpdated}
      />
    </ThemeProvider>
  );
  await act(async () => pending.resolve(ready));
  expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
  expect(view.onUpdated).not.toHaveBeenCalled();
});

it('blocks duplicate confirmation and cannot cancel during a mutation', async () => {
  const pending = deferred<AuctioneerDeliverySummary>();
  jest.mocked(auctioneerDeliveryService.sendDelivery).mockReturnValue(pending.promise);
  await mount();
  await open();
  const button = screen.getByRole('button', { name: 'Confirm send to Auctioneer' });
  await fireEvent.press(button);
  await fireEvent.press(button);
  expect(auctioneerDeliveryService.getDelivery).toHaveBeenCalledTimes(1);
  expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole('button', { name: 'Cancel Auctioneer delivery' }).props.accessibilityState
      .disabled
  ).toBe(true);
  await act(async () => pending.resolve({ ...ready, state: 'queued', canSend: false }));
});

it('shows safe conflict guidance instead of a status code or internal URL', async () => {
  jest
    .mocked(auctioneerDeliveryService.sendDelivery)
    .mockRejectedValue({
      response: { status: 409 },
      message: 'Request failed with status code 409 http://127.0.0.1/private',
    });
  await mount();
  await open();
  await confirm();
  expect(screen.getByText(/This delivery or contract has changed/)).toBeTruthy();
  expect(screen.queryByText(/status code|127\.0\.0\.1/)).toBeNull();
});

it('keeps the actual safe refusal reason visible', async () => {
  jest
    .mocked(auctioneerDeliveryService.sendDelivery)
    .mockRejectedValue({
      response: {
        status: 409,
        data: { message: 'This event is closed. No additional lots can be sent.' },
      },
    });
  await mount();
  await open();
  await confirm();
  expect(screen.getByText('This event is closed. No additional lots can be sent.')).toBeTruthy();
});

it.each(['epoch', 'owner', 'unmount'] as const)(
  'does not send after a preflight interrupted by %s',
  async (interruption) => {
    const pending = deferred<AuctioneerDeliverySummary>();
    jest.mocked(auctioneerDeliveryService.getDelivery).mockReturnValue(pending.promise);
    const view = await mount();
    await open();
    await confirm();
    if (interruption === 'epoch') invalidateAuthOperations();
    if (interruption === 'owner') {
      mockUser = { _id: 'owner-b' };
      await view.rerender(
        <ThemeProvider>
          <AuctioneerDeliveryAction delivery={ready} onUpdated={view.onUpdated} />
        </ThemeProvider>
      );
    }
    if (interruption === 'unmount') await view.unmount();
    await act(async () => pending.resolve(ready));
    expect(auctioneerDeliveryService.sendDelivery).not.toHaveBeenCalled();
    expect(view.onUpdated).not.toHaveBeenCalled();
  }
);

it.each(['epoch', 'owner', 'unmount'] as const)(
  'does not show a mutation result after %s',
  async (interruption) => {
    const pending = deferred<AuctioneerDeliverySummary>();
    jest.mocked(auctioneerDeliveryService.sendDelivery).mockReturnValue(pending.promise);
    const view = await mount();
    await open();
    await confirm();
    expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledTimes(1);
    if (interruption === 'epoch') invalidateAuthOperations();
    if (interruption === 'owner') {
      mockUser = { _id: 'owner-b' };
      await view.rerender(
        <ThemeProvider>
          <AuctioneerDeliveryAction delivery={ready} onUpdated={view.onUpdated} />
        </ThemeProvider>
      );
    }
    if (interruption === 'unmount') await view.unmount();
    await act(async () => pending.resolve({ ...ready, state: 'queued', canSend: false }));
    expect(view.onUpdated).not.toHaveBeenCalled();
  }
);

it('does not offer sending without a signed-in owner', async () => {
  mockUser = null;
  await mount();
  expect(
    screen.getByRole('button', { name: 'Send to Auctioneer' }).props.accessibilityState.disabled
  ).toBe(true);
});

// owner 2026-10-28: Schedule A refusals reach the person exactly as Auctioneer
// 2.0 or the queue wrote them.
it('shows a stored Schedule A delivery refusal unchanged', async () => {
  const error =
    'SCHEDULE_A_ITEM_NOT_SEVERAL_LOTS: The chosen Schedule A item is not marked Several lots in Auctioneer 2.0.';
  await mount({
    ...ready,
    state: 'failed',
    destination: 'LottingBoard',
    completeContract: false,
    error,
  });
  expect(screen.getByText(error)).toBeTruthy();
});

it('shows the queue refusal for a missing Schedule A item instead of a generic message', async () => {
  const message = 'Choose which Schedule A item this lot belongs to.';
  jest.mocked(auctioneerDeliveryService.sendDelivery).mockRejectedValue({
    response: {
      status: 409,
      data: { success: false, code: 'AUCTIONEER_SCHEDULE_A_ITEM_REQUIRED', message },
    },
  });
  await mount();
  await open();
  await confirm();
  expect(screen.getByText(message)).toBeTruthy();
  expect(screen.queryByText(/This delivery or contract has changed/)).toBeNull();
});

// owner 2026-10-28: Proposal list work is never closed from Asset Insight; the
// Proposal leaves Auctioneer's queue once every listed item is back.
describe('Proposal list delivery', () => {
  const list: AuctioneerDeliverySummary = { ...ready, canCompleteContract: false, proposalList: true, proposalReturn: null };

  it('offers no contract or part close and sends without closing, even if close were reported', async () => {
    const odd = { ...list, canCompleteContract: true };
    jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue(odd);
    await mount(odd);
    await open();
    expect(screen.queryByRole('checkbox', { name: 'Close my part after sending' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Complete the contract after sending' })).toBeNull();
    expect(screen.getByText(/This Proposal is not closed from here\. The Proposal stays open in Auctioneer until every listed item is back\./)).toBeTruthy();
    await confirm();
    expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(odd, { destination: 'LottingBoard', completeContract: false });
  });

  it.each([
    [true, 'Sent to Auctioneer. The Proposal stays open in Auctioneer until every listed item is back.'],
    [false, 'Sent to Auctioneer. Every listed item of this Proposal is back in Auctioneer.'],
    [null, 'Sent to Auctioneer.'],
  ])('says after sending whether the Proposal still waits (%p)', async (remainsInAssetInsight, text) => {
    await mount({ ...list, state: 'sent', canSend: false, proposalReturn: { itemCount: 2, remainsInAssetInsight } });
    expect(screen.getByText(text)).toBeTruthy();
  });
});

/*
   owner 2026-12-17: one person's reports on one contract go in any order and
   never block each other; the close is offered on the last one only.
*/
describe('Close my part on the last report', () => {
  it('offers no close while another report of the contract is unsent, says why, and sends false', async () => {
    const waiting = { ...ready, canCompleteContract: false, closeAfterOtherReports: { count: 1, lotNumbers: ['14'] } };
    jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue(waiting);
    await mount(waiting);
    await open();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText(
      "Your other report for this contract (lot 14) isn't in Auctioneer yet. Send your reports in any order; the option to close your part appears on the last one."
    )).toBeTruthy();
    await confirm();
    await act(async () => {});
    expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(
      waiting,
      expect.objectContaining({ completeContract: false })
    );
  });

  it('closes the part from a sent report after confirmation', async () => {
    const sent = { ...ready, state: 'sent' as const, canSend: false };
    jest.mocked(auctioneerDeliveryService.closeContractPart).mockResolvedValue({
      contractId: 'contract-a', closedAt: '2026-12-17T20:00:00.000Z', taskCompleted: true, userStatus: 'completed',
    });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      void buttons?.find((button) => button.text === 'Close my part')?.onPress?.();
    });
    const { onUpdated } = await mount(sent);
    await fireEvent.press(screen.getByRole('button', { name: 'Close my part of contract 93530' }));
    await act(async () => {});
    expect(alert).toHaveBeenCalledWith('Close your part?', expect.stringContaining('contract 93530'), expect.any(Array));
    expect(auctioneerDeliveryService.closeContractPart).toHaveBeenCalledWith(sent);
    expect(onUpdated).toHaveBeenCalledWith(expect.objectContaining({
      contractClosedAt: '2026-12-17T20:00:00.000Z', contractTaskCompleted: true, contractCloseUserStatus: 'completed',
    }));
    alert.mockRestore();
  });

  // owner 2026-12-19 ("let the report go through"): the lots went, the part
  // stayed open; the card says so, shows why, and still offers Close my part.
  it('shows a sent report\'s notes and that the part is still open', async () => {
    const notes = [
      "Lot number 82 is already used by another lot in Auctioneer, so this lot went in under Auctioneer's own number. Ask the office if it should be renumbered.",
      "Your part of the contract is still open. Your other delivery for this contract (lot 12) failed or needs attention. Use Close my part when you're ready.",
    ];
    await mount({ ...ready, state: 'sent', canSend: false, partLeftOpen: true, notes });
    expect(screen.getByText('Sent to Auctioneer. Your part of this contract is still open.')).toBeTruthy();
    for (const note of notes) expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close my part of contract 93530' })).toBeTruthy();
  });

  it('offers no Close my part on a sent report while another report is unsent or once closed', async () => {
    const view = await mount({ ...ready, state: 'sent', canSend: false, canCompleteContract: false, closeAfterOtherReports: { count: 1, lotNumbers: [] } });
    expect(screen.queryByRole('button', { name: /Close my part/ })).toBeNull();
    await view.rerender(
      <ThemeProvider>
        <AuctioneerDeliveryAction delivery={{ ...ready, state: 'sent', canSend: false, contractClosedAt: '2026-12-17T20:00:00.000Z' }} onUpdated={jest.fn()} />
      </ThemeProvider>
    );
    expect(screen.queryByRole('button', { name: /Close my part/ })).toBeNull();
  });
});

// Owner 2026-12-26: the office deleted the lot in Auctioneer, or pushed it again.
it('says a lot was removed in Auctioneer, with nothing to press', async () => {
  const error = 'This lot was removed in Auctioneer. Ask the office to push it again.';
  await mount({ ...ready, state: 'failed', canSend: false, lotRemoved: true, error });
  expect(screen.getAllByText(error)).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /Auctioneer/ })).toBeNull();
});

it('sends to a lot the office pushed again with the saved choices, called Send', async () => {
  const again: AuctioneerDeliverySummary = {
    ...ready, state: 'failed', lotPushedAgain: true, destination: 'LottingBoard', completeContract: false,
    error: 'The office pushed this lot again. Press Send to finish.',
  };
  jest.mocked(auctioneerDeliveryService.getDelivery).mockResolvedValue(again);
  await mount(again);
  expect(screen.getAllByText('The office pushed this lot again. Press Send to finish.')).toHaveLength(1);
  expect(screen.queryByText(/retry/i)).toBeNull();
  await open();
  expect(screen.getByText('It goes to the new lot with the choices you made before.')).toBeTruthy();
  expect(screen.queryByText(/retry/i)).toBeNull();
  await confirm();
  expect(auctioneerDeliveryService.sendDelivery).toHaveBeenCalledWith(again, { destination: 'LottingBoard', completeContract: false });
});
