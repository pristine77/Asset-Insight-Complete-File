import React from 'react';
import { Alert, StyleSheet } from 'react-native';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react-native';
import AuctioneerFormHeader from './AuctioneerFormHeader';
import { confirmCloseLotting } from './confirmCloseLotting';
import type { AuctioneerWorkItemSetup } from '../../services/auctioneerService';

jest.mock('../../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: {
  surface: '#fff', border: '#ddd', text: '#111',
} }) }));

const setup: AuctioneerWorkItemSetup = {
  workItemId: 'work', cycleKey: 'cycle', clientSubmissionId: 'submission', kind: 'scheduleA', reportType: 'lotListing',
  status: 'claimed', reportId: null, contract: { id: 'contract', contractNo: '03434', customerName: '', eventTitle: '', location: '' }, lots: [],
};

async function mount(overrides: Partial<React.ComponentProps<typeof AuctioneerFormHeader>> = {}) {
  const onPress = jest.fn();
  const onSubmit = jest.fn();
  const view = await render(<AuctioneerFormHeader setup={setup} disabled={false} closeDisabled={false}
    submitting={false} paused={false} onPress={onPress} onSubmit={onSubmit} {...overrides} />);
  return { ...view, onPress, onSubmit };
}

afterEach(cleanup);
beforeEach(() => {
  const alert = jest.spyOn(Alert, 'alert');
  alert.mockClear();
  alert.mockImplementation(() => undefined);
});

describe('Create Lot & Close asks first (owner, 2026-11-27)', () => {
  it('names the contract and accepts one confirmation per question', () => {
    const onSubmit = jest.fn();
    confirmCloseLotting(setup.contract.contractNo, onSubmit);
    expect(Alert.alert).toHaveBeenCalledWith(
      'Finished lotting this contract?',
      'Are you sure you have completed lotting Contract 03434? Create Lot & Close sends this lot and closes the form.',
      expect.any(Array),
      expect.objectContaining({ cancelable: true }),
    );
    expect(onSubmit).not.toHaveBeenCalled();
    const answer = jest.mocked(Alert.alert).mock.calls[0][2];
    expect(answer?.map((button) => button.text)).toEqual(['No, keep lotting', 'Yes, Create Lot & Close']);
    answer?.[0].onPress?.();
    answer?.[1].onPress?.();
    expect(onSubmit).not.toHaveBeenCalled();
    confirmCloseLotting(setup.contract.contractNo, onSubmit);
    const confirm = jest.mocked(Alert.alert).mock.calls[1][2]?.[1].onPress;
    confirm?.();
    confirm?.();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Create Lot & Continue does not ask', async () => {
    const { onPress } = await mount();
    await fireEvent.press(screen.getByRole('button', { name: 'Create Lot & Continue' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('Resume upload does not ask', async () => {
    const { onSubmit } = await mount({ paused: true });
    await fireEvent.press(screen.getByRole('button', { name: 'Resume upload' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});

it('places the green Continue and red Close actions in one equal-width row', async () => {
  await mount();
  const row = screen.getByTestId('auctioneer-create-actions');
  const buttons = within(row).getAllByRole('button');
  expect(buttons.map(button => button.props.accessibilityLabel)).toEqual(['Create Lot & Continue', 'Create Lot & Close']);
  expect(StyleSheet.flatten(row.props.style)).toMatchObject({ flexDirection: 'row', gap: 8 });
  expect(StyleSheet.flatten(buttons[0].props.style)).toMatchObject({ flex: 1, minWidth: 0, minHeight: 48, backgroundColor: '#15803D' });
  expect(StyleSheet.flatten(buttons[1].props.style)).toMatchObject({ flex: 1, minWidth: 0, minHeight: 48, backgroundColor: '#B91C1C' });
  expect(screen.getByText('Contract 03434 · Schedule A lots are locked')).toBeTruthy();
  expect(screen.queryByText(/Submit this report, then open a new form/)).toBeNull();
});

it('does not call the lots of a contract with an unknown number of them locked', async () => {
  await mount({ setup: { ...setup, unknownNumberOfLots: true } });
  expect(screen.getByText('Contract 03434 · Unknown number of lots')).toBeTruthy();
});

it('keeps Continue and Close connected to their separate existing actions', async () => {
  const { onPress, onSubmit } = await mount();
  await fireEvent.press(screen.getByRole('button', { name: 'Create Lot & Continue' }));
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(onSubmit).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Create Lot & Close' }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onPress).toHaveBeenCalledTimes(1);
});

it('preserves independent eligibility for both actions', async () => {
  const { onPress, onSubmit } = await mount({ disabled: true });
  const next = screen.getByRole('button', { name: 'Create Lot & Continue' });
  const close = screen.getByRole('button', { name: 'Create Lot & Close' });
  expect(next.props.accessibilityState.disabled).toBe(true);
  expect(close.props.accessibilityState.disabled).toBe(false);
  await fireEvent.press(next);
  await fireEvent.press(close);
  expect(onPress).not.toHaveBeenCalled();
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('blocks both actions during a submission and exposes its busy state', async () => {
  const { onPress, onSubmit } = await mount({ disabled: true, closeDisabled: true, submitting: true });
  const close = screen.getByRole('button', { name: 'Create Lot & Close' });
  expect(close.props.accessibilityState).toMatchObject({ disabled: true, busy: true });
  expect(within(close).getByLabelText('Submitting report')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Create Lot & Continue' }));
  await fireEvent.press(close);
  expect(onPress).not.toHaveBeenCalled();
  expect(onSubmit).not.toHaveBeenCalled();
});

it('retains the Resume upload action after a paused upload', async () => {
  const { onSubmit } = await mount({ paused: true });
  expect(screen.queryByRole('button', { name: 'Create Lot & Close' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Resume upload' }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
});

it('allows labels to wrap and grow for narrow screens and larger text', async () => {
  await mount();
  for (const button of within(screen.getByTestId('auctioneer-create-actions')).getAllByRole('button')) {
    const style = StyleSheet.flatten(button.props.style);
    expect(style.height).toBeUndefined();
    expect(style.width).toBeUndefined();
    const label = within(button).getByText(/Create Lot/);
    expect(label.props.numberOfLines).toBeUndefined();
    expect(label.props.allowFontScaling).not.toBe(false);
    expect(StyleSheet.flatten(label.props.style)).toMatchObject({ color: '#fff', textAlign: 'center' });
  }
});

// An Appraisal is one report per person (owner 2026-12-04); the server refuses a next lot for it.
describe('an Appraisal form (2026-12-07)', () => {
  it('names the Appraisal and offers only Create Lot & Close', async () => {
    const { onSubmit } = await mount({ setup: { ...setup, kind: 'salvageAppraisal', reportType: 'asset' } });
    expect(screen.getByText('Contract 03434 · Appraisal')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create Lot & Continue' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Create Lot & Close' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});
