import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Localization from 'expo-localization';
import SalvageFormSheet from './SalvageFormSheet';
import salvageService from '../../services/salvageService';
import { Alert, Platform } from 'react-native';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('../../context/AuthContext', () => {
  const value = { user: { username: 'Inspector', email: 'inspector@example.test' } };
  return { useAuth: () => value };
});
jest.mock('../../services/salvageService', () => ({ __esModule: true, default: { create: jest.fn(), getProgress: jest.fn() } }));
jest.mock('expo-localization', () => ({ getLocales: jest.fn(() => [{ languageTag: 'en-US', regionCode: 'US' }]) }));
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images' }, launchImageLibraryAsync: jest.fn() }));
// A press on an open picker chooses Oct 20, 2099.
jest.mock('@react-native-community/datetimepicker', () => {
  const { createElement } = jest.requireActual('react');
  const { Text } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ onChange }: any) =>
      createElement(Text, { testID: 'date-picker', onPress: () => onChange({ type: 'set' }, new Date(2099, 9, 20)) }, 'date picker'),
  };
});

beforeEach(() => { jest.clearAllMocks(); jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });

const fillForm = async () => {
  const fields = { 'Enter file number': 'FILE42', 'Enter claim number': 'CLAIM42', 'Enter policy number': 'POLICY42', 'Enter insured name': 'Insured person', 'Enter adjuster name': 'Adjuster', Phone: '555-0100', 'Enter company name': 'Appraisal', 'Enter company address': 'Test address', 'Enter detailed comments about the salvage...': 'Inspect front damage.' };
  for (const [placeholder, value] of Object.entries(fields)) await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///test.jpg', width: 100, height: 100 }] });
  await fireEvent.press(screen.getByText('Add Images (0/500)'));
};

it('retains all 500 selected photos and does not reopen an unlimited picker when full', async () => {
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: Array.from({ length: 500 }, (_, index) => ({ uri: `file:///photo-${index}.jpg`, fileName: `photo-${index}.jpg`, mimeType: 'image/jpeg', width: 100, height: 100 })) });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fireEvent.press(screen.getByText('Add Images (0/500)'));
  expect(screen.getByText('Add Images (500/500)')).toBeTruthy();
  expect(screen.getByLabelText('Remove photo 1')).toBeTruthy();
  expect(screen.queryByLabelText('Remove photo 500')).toBeNull(); // Virtualized thumbnails
  await fireEvent.press(screen.getByText('Add Images (500/500)'));
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledTimes(1);
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenCalledWith(expect.objectContaining({ orderedSelection: true, selectionLimit: Platform.OS === 'android' ? 0 : 500, quality: 1 }));
});

it('hands off the accepted report to its processing preview instead of claiming files are generated', async () => {
  const success = jest.fn();
  const close = jest.fn();
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'canonical-42', jobId: 'job-42', phase: 'processing' });
  await render(<SalvageFormSheet visible onClose={close} onSuccess={success} />);
  await fillForm();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(success).toHaveBeenCalledWith('canonical-42');
  expect(close).toHaveBeenCalledTimes(1);
  expect(salvageService.getProgress).not.toHaveBeenCalled();
  expect(salvageService.create).toHaveBeenCalledWith(expect.objectContaining({ client_submission_id: expect.stringMatching(/^salvage-mobile-/) }), expect.arrayContaining([expect.objectContaining({ uri: 'file:///test.jpg' })]), expect.any(Function), expect.any(AbortSignal));
});

it('retains inputs and retries with the same logical submission id after an unconfirmed upload', async () => {
  jest.mocked(salvageService.create).mockRejectedValue(new Error('Network connection interrupted'));
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(screen.getByDisplayValue('FILE42')).toBeTruthy();
  expect(screen.getByText('Add Images (1/500)')).toBeTruthy();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(salvageService.create).toHaveBeenCalledTimes(2);
  const calls = jest.mocked(salvageService.create).mock.calls;
  expect(calls[0][0].client_submission_id).toBe(calls[1][0].client_submission_id);
  expect(Alert.alert).toHaveBeenCalledWith('Upload not confirmed', expect.stringContaining('Check Previews before starting another report'));
});

it('collects only Canadian assessment context and leaves vehicle identity to the photos', async () => {
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'canonical-vehicle' });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  for (const label of ['Vehicle year', 'Vehicle make', 'Vehicle model', 'Trim / edition', 'Engine / powertrain', 'VIN (if readable)', 'Odometer reading', 'Odometer unit km']) {
    expect(screen.queryByLabelText(label)).toBeNull();
  }
  expect(screen.getByText(/Vehicle details are read from your uploaded photos/)).toBeTruthy();
  for (const [label, value] of [
    ['Market province / territory', 'on'], ['City / local market', 'Ottawa'],
    ['Type / cause of loss', 'Collision'], ['Documented vehicle brand', 'Salvage'], ['Brand document province / territory', 'ON'],
    ['Observed damage', 'Front bumper damaged'],
  ]) await fireEvent.changeText(screen.getByLabelText(label), value);
  // The valuation date is chosen from the calendar now.
  await fireEvent.press(screen.getByLabelText(/^Effective valuation date, /));
  await fireEvent.press(screen.getByTestId('date-picker'));
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(salvageService.create).toHaveBeenCalledWith(expect.objectContaining({ currency: 'CAD', assessment_inputs: expect.objectContaining({
    province: 'ON', market: 'Ottawa', effectiveDate: '2099-10-20', lossType: 'Collision',
    documentedBrand: 'Salvage', brandProvince: 'ON', condition: null, damageDescription: 'Front bumper damaged', currency: 'CAD',
  }) }), expect.any(Array), expect.any(Function), expect.any(AbortSignal));
  const sentInputs = jest.mocked(salvageService.create).mock.calls[0][0].assessment_inputs;
  for (const key of ['year', 'make', 'model', 'trim', 'powertrain', 'vin', 'odometer', 'odometerUnit']) {
    expect(sentInputs).not.toHaveProperty(key);
  }
  expect(Localization.getLocales).not.toHaveBeenCalled();
});

it('does not submit an invalid Canadian province code or erase the captured photos', async () => {
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  await fireEvent.changeText(screen.getByLabelText('Market province / territory'), 'XX');
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(salvageService.create).not.toHaveBeenCalled();
  expect(screen.getByText('Use a valid Canadian province / territory code, or leave it blank.')).toBeTruthy();
  expect(screen.getByText('Add Images (1/500)')).toBeTruthy();
});

it('picks every date from the calendar and sends it as YYYY-MM-DD', async () => {
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'dates' });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  for (const label of ['Report date', 'Date received', 'Next report due']) {
    await fireEvent.press(screen.getByLabelText(new RegExp(`^${label}, `)));
    await fireEvent.press(screen.getByTestId('date-picker'));
    // iOS keeps its calendar open until Done; Android closes on its own.
    const done = screen.queryByText('Done');
    if (done) await fireEvent.press(done);
    expect(screen.getByLabelText(`${label}, Oct 20, 2099`)).toBeTruthy();
  }
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  const [details] = jest.mocked(salvageService.create).mock.calls[0];
  expect(details).toMatchObject({ report_date: '2099-10-20', date_received: '2099-10-20', next_report_due: '2099-10-20' });
});

it("starts each date on the device's own calendar day, not UTC's", async () => {
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12)
    .toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  expect(screen.getByLabelText(`Report date, ${today}`)).toBeTruthy();
});

it('says under each empty required field what is missing instead of only outlining it', async () => {
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(salvageService.create).not.toHaveBeenCalled();
  // File, claim and policy number, insured, adjuster, appraiser, email, company,
  // address and comments (phone is pre-filled only when the profile has one).
  expect(screen.getAllByText('Required').length).toBeGreaterThanOrEqual(9);
  await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
  expect(screen.getAllByText('Required').length).toBeGreaterThanOrEqual(8);
});

it('preserves order across groups and sends all 500 photos to one submission', async () => {
  jest.mocked(salvageService.create).mockResolvedValue({ reportId: 'full', message: 'Ready' });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  const picks = Array.from({ length: 499 }, (_, i) => ({ uri: `file:///item-${i}.jpg`, width: 100, height: 100 }));
  jest.mocked(ImagePicker.launchImageLibraryAsync)
    .mockResolvedValueOnce({ canceled: false, assets: picks.slice(0, 498) })
    .mockResolvedValueOnce({ canceled: false, assets: picks.slice(498) });
  await fireEvent.press(screen.getByText('Add Images (1/500)'));
  await fireEvent.press(screen.getByText('Add Images (499/500)'));
  expect(ImagePicker.launchImageLibraryAsync).toHaveBeenLastCalledWith(expect.objectContaining({ selectionLimit: 1 }));
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  const images = jest.mocked(salvageService.create).mock.calls[0][1];
  expect(images.map(img => img.uri)).toEqual(['file:///test.jpg', ...picks.map(img => img.uri)]);
});

it('rejects an oversized selection without dropping photos silently', async () => {
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false, assets: Array.from({ length: 500 }, (_, i) => ({ uri: `file:///extra-${i}.jpg`, width: 100, height: 100 })),
  });
  await fireEvent.press(screen.getByText('Add Images (1/500)'));
  expect(Alert.alert).toHaveBeenCalledWith('Photo limit', expect.stringContaining('499'));
  expect(screen.getByText('Add Images (1/500)')).toBeTruthy();
});

it('starts a fresh submission when a failed upload has a different photo selection', async () => {
  jest.mocked(salvageService.create).mockRejectedValue(new Error('Upload interrupted'));
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  await fillForm();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  await fireEvent.press(screen.getByLabelText('Remove photo 1'));
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({
    canceled: false, assets: [{ uri: 'file:///changed.jpg', width: 100, height: 100 }],
  });
  await fireEvent.press(screen.getByText('Add Images (0/500)'));
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  const calls = jest.mocked(salvageService.create).mock.calls;
  expect(calls[1][0].client_submission_id).not.toEqual(calls[0][0].client_submission_id);
  expect(calls[1][1][0].uri).toBe('file:///changed.jpg');
});

/*
  Owner 2026-12-19: an Appraisal from Auctioneer 2.0, pushed to one person, can
  be done as a Salvage report on the phone. The form starts with the contract's
  details and the report is made for that work item.
*/
it('starts an Appraisal with its contract details and makes the report for its work item', async () => {
  const success = jest.fn();
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'appraisal-report', phase: 'processing' });
  const auctioneer = {
    workItemId: 'work-826278', cycleKey: 'cycle-826278', kind: 'salvageAppraisal' as const, reportType: 'salvage' as const,
    clientSubmissionId: 'appraisal:salvage:826278', status: 'claimed' as const, reportId: null,
    contract: { id: 'contract-826278', contractNo: '826278', customerName: 'Prairie Mutual', location: '' },
    salvageAppraisal: {
      contractNumber: '826278', sentAt: '2026-12-18', currency: 'USD' as const,
      customer: { name: 'Pat Adjuster', company: 'Prairie Mutual', address: '1 Main St, Regina, SK' },
      items: [
        { id: 'i1', itemNumber: 1, year: '2019', make: 'CAT', model: '950M', serialNumber: 'CAT0950MXYZ', description: 'Wheel loader', hoursShowing: '4210' },
        { id: 'i2', itemNumber: 2, year: '2015', make: 'Ford', model: 'F-150', odometerShowing: '182000 km' },
      ],
    },
  };
  await render(<SalvageFormSheet visible onClose={jest.fn()} onSuccess={success} auctioneer={auctioneer} />);
  expect(screen.getByText('Appraisal · Contract 826278 · Prairie Mutual')).toBeTruthy();
  expect(screen.getByText('Unit 1: 2019 CAT 950M – Wheel loader (S/N CAT0950MXYZ)')).toBeTruthy();
  expect(screen.getByPlaceholderText('Enter file number').props.value).toBe('826278');
  expect(screen.getByPlaceholderText('Enter company name').props.value).toBe('Prairie Mutual');
  expect(screen.getByPlaceholderText('Enter company address').props.value).toBe('1 Main St, Regina, SK');
  // The assessment is in Canadian dollars whatever the contract's currency, and the note says so (2026-12-19).
  expect(screen.getByText(/lists this contract in US dollars; the Salvage assessment is in Canadian dollars/)).toBeTruthy();
  expect(screen.getByText(/All the photos you add here go with Unit 1/)).toBeTruthy();

  const fields = { 'Enter claim number': 'CLAIM42', 'Enter policy number': 'POLICY42', 'Enter insured name': 'Insured person', 'Enter adjuster name': 'Adjuster', Phone: '555-0100', 'Enter detailed comments about the salvage...': 'Inspect front damage.' };
  for (const [placeholder, value] of Object.entries(fields)) await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///loader.jpg', width: 100, height: 100 }] });
  await fireEvent.press(screen.getByText('Add Images (0/500)'));
  await fireEvent.press(screen.getByText('Upload & prepare preview'));

  const [details] = jest.mocked(salvageService.create).mock.calls[0];
  expect(details).toMatchObject({
    auctioneer_work_item_id: 'work-826278',
    client_submission_id: 'appraisal:salvage:826278',
    file_number: '826278',
    date_received: '2026-12-18',
    company_name: 'Prairie Mutual',
    currency: 'CAD',
    unit_label: 'Wheel loader', year: '2019', make: 'CAT', item_model: '950M', vin: 'CAT0950MXYZ', hours: 'Hours: 4210',
    additional_units: [{ unit_label: '2015 Ford F-150', year: '2015', make: 'Ford', item_model: 'F-150', hours: 'Odometer: 182000 km' }],
  });
  expect(success).toHaveBeenCalledWith('appraisal-report');
});

it('sends no Appraisal link from the dashboard form', async () => {
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'plain' });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  expect(screen.queryByTestId('salvage-appraisal-note')).toBeNull();
  await fillForm();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  const [details] = jest.mocked(salvageService.create).mock.calls[0];
  expect(details).not.toHaveProperty('auctioneer_work_item_id');
  expect(details).not.toHaveProperty('additional_units');
  expect(details.currency).toBe('CAD');
});

// Owner 2026-12-19: "mark the textbox that is needed to produce a good report ... Dont make it a blocker if not filler".
it('marks the boxes a good report needs while empty, and uploads without them', async () => {
  jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'recommended' });
  await render(<SalvageFormSheet visible onClose={jest.fn()} />);
  expect(screen.getAllByTestId('salvage-recommended-empty')).toHaveLength(4);
  await fireEvent.changeText(screen.getByLabelText('City / local market'), 'Regina');
  // Filled, the box keeps a grey Recommended mark (owner 2026-12-19: "mark every box").
  expect(screen.getAllByTestId('salvage-recommended-empty')).toHaveLength(3);
  expect(screen.getAllByText(' · Recommended')).toHaveLength(4);
  await fillForm();
  await fireEvent.press(screen.getByText('Upload & prepare preview'));
  expect(salvageService.create).toHaveBeenCalledTimes(1);
});

// 2026-12-19: closing loses what was typed and the photos, so it asks first; an untouched form just closes.
it('asks before closing a form with entries, and closes an untouched one at once', async () => {
  const close = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<SalvageFormSheet visible onClose={close} />);
  await fireEvent.press(screen.getByLabelText('Close salvage form'));
  expect(close).toHaveBeenCalledTimes(1);
  expect(alert).not.toHaveBeenCalled();
  await view.unmount();

  await render(<SalvageFormSheet visible onClose={close} />);
  await fireEvent.changeText(screen.getByPlaceholderText('Enter claim number'), 'CLAIM42');
  await fireEvent.press(screen.getByLabelText('Close salvage form'));
  expect(close).toHaveBeenCalledTimes(1);
  expect(alert).toHaveBeenCalledWith('Discard this report?', expect.any(String), expect.any(Array));
  const discard = (alert.mock.calls[0][2] as { text: string; onPress?: () => void }[]).find((button) => button.text === 'Discard');
  discard?.onPress?.();
  expect(close).toHaveBeenCalledTimes(2);
  alert.mockRestore();
});
