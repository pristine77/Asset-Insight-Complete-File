import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import * as ImagePicker from 'expo-image-picker';
import * as Localization from 'expo-localization';
import SalvageFormSheet from './SalvageFormSheet';
import salvageService from '../../services/salvageService';
import { removeSalvageDraft, saveSalvageDraft, type OpenedSalvageDraft } from '../../services/salvageDraftStore';
import { Alert, Platform } from 'react-native';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: require('react-native').View }));
jest.mock('../../context/AuthContext', () => {
  const value = { user: { username: 'Inspector', email: 'inspector@example.test' } };
  return { useAuth: () => value };
});
jest.mock('../../services/salvageService', () => ({
  __esModule: true, SALVAGE_NOT_INSPECTED: 'not_inspected_stolen', default: { create: jest.fn(), getProgress: jest.fn() },
}));
jest.mock('expo-localization', () => ({ getLocales: jest.fn(() => [{ languageTag: 'en-US', regionCode: 'US' }]) }));
jest.mock('expo-image-picker', () => ({ MediaTypeOptions: { Images: 'Images' }, launchImageLibraryAsync: jest.fn() }));
let mockOwner: string | null = null; // Signed in only where a test keeps the form.
let mockCamera: any;
jest.mock('../../services/offlineCaptureStore', () => ({ __esModule: true, default: { getOwnerId: () => mockOwner } }));
jest.mock('./CameraCapture', () => ({ __esModule: true, default: (props: any) => { mockCamera = props; return null; } }));
jest.mock('../../services/salvageDraftStore', () => ({
  canSaveSalvageDrafts: () => Boolean(mockOwner), newSalvageDraftId: () => `draft-${Math.random()}`,
  saveSalvageDraft: jest.fn(async (draft: any) => draft), removeSalvageDraft: jest.fn(async () => undefined),
  keepSalvagePhotos: jest.fn(async (_id: string, photos: any[]) => photos),
}));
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

beforeEach(() => { mockOwner = null; mockCamera = undefined; jest.clearAllMocks(); jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });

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
  expect(salvageService.create).toHaveBeenCalledWith(expect.objectContaining({ client_submission_id: expect.stringMatching(/^salvage-mobile-/) }), expect.arrayContaining([expect.objectContaining({ uri: 'file:///test.jpg' })]), expect.any(Function), expect.any(AbortSignal), []);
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
  }) }), expect.any(Array), expect.any(Function), expect.any(AbortSignal), []);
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
  expect(screen.getByText(/Each unit has its own place for photos below/)).toBeTruthy();

  const fields = { 'Enter claim number': 'CLAIM42', 'Enter policy number': 'POLICY42', 'Enter insured name': 'Insured person', 'Enter adjuster name': 'Adjuster', Phone: '555-0100', 'Enter detailed comments about the salvage...': 'Inspect front damage.' };
  for (const [placeholder, value] of Object.entries(fields)) await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
  jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValue({ canceled: false, assets: [{ uri: 'file:///loader.jpg', width: 100, height: 100 }] });
  await fireEvent.press(screen.getByText('Add Unit 1 photos (0)'));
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
  expect(alert).toHaveBeenCalledWith('Save this report for later?', expect.any(String), expect.any(Array));
  const discard = (alert.mock.calls[0][2] as { text: string; onPress?: () => void }[]).find((button) => button.text === 'Discard');
  discard?.onPress?.();
  expect(close).toHaveBeenCalledTimes(2);
  alert.mockRestore();
});

/*
  Owner 2026-12-23: contract 826311 has two stolen units. Each unit gets its own
  photos on the phone, and "Not inspected (stolen)" is chosen per unit.
*/
describe('two stolen units from one contract', () => {
  const auctioneer = {
    workItemId: 'work-2', cycleKey: 'cycle-2', kind: 'salvageAppraisal' as const, reportType: 'salvage' as const,
    clientSubmissionId: 'appraisal:salvage:2', status: 'claimed' as const, reportId: null,
    contract: { id: 'contract-2', contractNo: '900001', customerName: 'Prairie Mutual', location: '' },
    salvageAppraisal: {
      contractNumber: '900001', sentAt: '2026-12-20', currency: 'CAD' as const,
      customer: { name: 'Pat Adjuster', company: 'Prairie Mutual', address: '1 Main St, Regina, SK' },
      items: [
        { id: 'i1', itemNumber: 1, year: '2021', make: 'Kubota', model: 'L3560', serialNumber: '61234', description: 'Tractor' },
        { id: 'i2', itemNumber: 2, year: '2022', make: 'Kubota', model: 'RTV-X1140', description: 'Side-by-side' },
      ],
    },
  };
  const pick = async (button: string, ...uris: string[]) => {
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({ canceled: false, assets: uris.map((uri) => ({ uri, width: 100, height: 100 })) });
    await fireEvent.press(screen.getByText(button));
  };
  const fillRest = async () => {
    const fields = { 'Enter claim number': 'CLAIM42', 'Enter policy number': 'POLICY42', 'Enter insured name': 'Insured person', 'Enter adjuster name': 'Adjuster', Phone: '555-0100', 'Enter detailed comments about the salvage...': 'Stolen' };
    for (const [placeholder, value] of Object.entries(fields)) await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
  };

  it("sends each unit's own photos and its inspection choice", async () => {
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'two-units' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} />);
    await fillRest();
    await pick('Add Unit 1 photos (0)', 'file:///tractor.jpg');
    await pick('Add Unit 2 photos (0)', 'file:///rtv-1.jpg', 'file:///rtv-2.jpg');
    expect(screen.getByText('Add Unit 1 photos (1)')).toBeTruthy();
    expect(screen.getByText('Add Unit 2 photos (2)')).toBeTruthy();
    expect(screen.getByText('3/500 photos across all units')).toBeTruthy();
    // Removing one of unit 2's photos leaves unit 1's alone.
    await fireEvent.press(screen.getByLabelText('Remove Unit 2 photo 1'));
    await fireEvent.press(screen.getByLabelText('Unit 1: Not inspected (stolen)'));
    await fireEvent.press(screen.getByLabelText('Unit 2: Not inspected (stolen)'));
    await fireEvent.press(screen.getByText('Upload & prepare preview'));

    const [details, images, , , unitImages] = jest.mocked(salvageService.create).mock.calls[0];
    expect(details).toMatchObject({ item_model: 'L3560', inspection_status: 'not_inspected_stolen',
      additional_units: [{ item_model: 'RTV-X1140', inspection_status: 'not_inspected_stolen' }] });
    expect(images.map((image) => image.uri)).toEqual(['file:///tractor.jpg']);
    expect(unitImages?.map((list) => list.map((image) => image.uri))).toEqual([['file:///rtv-2.jpg']]);
  });

  it('needs a photo of Unit 1, and leaves an inspected unit unmarked', async () => {
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'two-units' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} />);
    await fillRest();
    await pick('Add Unit 2 photos (0)', 'file:///rtv-1.jpg');
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    expect(screen.getByText('Add at least one photo of Unit 1')).toBeTruthy();
    expect(salvageService.create).not.toHaveBeenCalled();
    await pick('Add Unit 1 photos (0)', 'file:///tractor.jpg');
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [details] = jest.mocked(salvageService.create).mock.calls[0];
    expect(details).not.toHaveProperty('inspection_status');
    expect(details.additional_units?.[0]).not.toHaveProperty('inspection_status');
  });

  it('shares the 500-photo limit across the units', async () => {
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} />);
    await pick('Add Unit 1 photos (0)', ...Array.from({ length: 499 }, (_, i) => `file:///t-${i}.jpg`));
    await pick('Add Unit 2 photos (0)', 'file:///a.jpg', 'file:///b.jpg');
    expect(Alert.alert).toHaveBeenCalledWith('Photo limit', expect.stringContaining('1 more'));
    expect(screen.getByText('Add Unit 2 photos (0)')).toBeTruthy();
  });
});

/*
  Owner 2026-12-23: "we need the ability to add photos via camera as well in the
  app. It won't let us save the info without pictures."
*/
describe('camera and saving for later', () => {
  const auctioneer = {
    workItemId: 'work-3', cycleKey: 'cycle-3', kind: 'salvageAppraisal' as const, reportType: 'salvage' as const,
    clientSubmissionId: 'appraisal:salvage:3', status: 'claimed' as const, reportId: null,
    contract: { id: 'contract-3', contractNo: '900003', customerName: 'Prairie Mutual', location: '' },
    salvageAppraisal: {
      contractNumber: '900003', currency: 'CAD' as const, customer: { name: 'Pat Adjuster' },
      items: [
        { id: 'i1', itemNumber: 1, year: '2021', make: 'Kubota', model: 'L3560' },
        { id: 'i2', itemNumber: 2, year: '2022', make: 'Kubota', model: 'RTV-X1140' },
      ],
    },
  };
  const shot = (name: string) => ({ uri: `content://media/external/images/media/${name}`, name: `${name}.jpg`, type: 'image/jpeg' });
  /** What the camera does on return: hand over its lots, wait for the save, then close. */
  const takePhotos = async (...taken: ReturnType<typeof shot>[][]) => {
    expect(mockCamera.visible).toBe(true);
    await act(async () => {
      const lots = mockCamera.lots.map((lot: any, index: number) => ({ ...lot, files: [...lot.files, ...(taken[index] || [])] }));
      mockCamera.setLots(lots);
      await mockCamera.onAutoSave(lots, 0);
      mockCamera.onClose();
    });
    expect(mockCamera.visible).toBe(false);
  };
  const lastSave = () => jest.mocked(saveSalvageDraft).mock.calls.at(-1)![0];
  const savedDraft = (extra: Partial<OpenedSalvageDraft> = {}): OpenedSalvageDraft => ({
    id: 'saved-1', savedAt: '2026-12-22T17:00:00Z', photos: [[]], stolen: [false], submissionId: null, missingPhotos: 0,
    form: { reportDate: '2026-12-22', fileNumber: 'FILE42', dateReceived: '2026-12-21', claimNumber: 'CLAIM42', policyNumber: 'POLICY42', appraiserName: 'Someone else',
      appraiserPhone: '555-0100', appraiserEmail: 'someone@example.test', adjusterName: 'Adjuster', insuredName: 'Insured person', companyName: 'Appraisal',
      companyAddress: 'Test address', appraiserComments: 'Seen on site.', nextReportDue: '2027-01-05', language: 'fr', assessmentInputs: { province: 'SK' } },
    ...extra,
  });

  it('adds camera photos after the ones already there, for each unit, and uploads them', async () => {
    mockOwner = 'owner-1';
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'camera' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} />);
    const fields = { 'Enter claim number': 'C', 'Enter policy number': 'P', 'Enter insured name': 'I', 'Enter adjuster name': 'A', Phone: '5', 'Enter company address': 'Street', 'Enter detailed comments about the salvage...': 'Text' };
    for (const [placeholder, value] of Object.entries(fields)) await fireEvent.changeText(screen.getByPlaceholderText(placeholder), value);
    jest.mocked(ImagePicker.launchImageLibraryAsync).mockResolvedValueOnce({ canceled: false, assets: [{ uri: 'file:///picked.jpg', width: 1, height: 1 }] });
    await fireEvent.press(screen.getByText('Add Unit 2 photos (0)'));

    await fireEvent.press(screen.getByText('Take Unit 2 photos'));
    // One place per unit a report can hold, no video, and it starts empty at the unit that was tapped.
    expect(mockCamera).toMatchObject({ lockedStructure: true, allowVideo: false, activeLotIdx: 1 });
    expect(mockCamera.lots.map((lot: any) => [lot.id, lot.files.length])).toEqual(Array.from({ length: 10 }, (_, index) => [`unit-${index + 1}`, 0]));
    expect(mockCamera.sourceLabels).toEqual(Array.from({ length: 10 }, (_, index) => `Unit ${index + 1}`));
    expect(mockCamera.captureContext).toMatchObject({ ownerId: 'owner-1', draftId: lastSave().id });
    await takePhotos([shot('1')], [shot('2'), shot('3')]);
    expect(screen.getByText('Add Unit 1 photos (1)')).toBeTruthy();
    expect(screen.getByText('Add Unit 2 photos (3)')).toBeTruthy();
    // The camera waits until its photos are saved with the form.
    expect(lastSave().photos.map((list) => list.length)).toEqual([1, 3]);

    // A second session starts empty again and never repeats a photo.
    await fireEvent.press(screen.getByText('Take Unit 1 photos'));
    expect(mockCamera.lots.every((lot: any) => lot.files.length === 0)).toBe(true);
    await takePhotos([shot('1'), shot('4')]);
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [, images, , , unitImages] = jest.mocked(salvageService.create).mock.calls[0];
    expect(images.map((image) => image.name)).toEqual(['1.jpg', '4.jpg']);
    expect(unitImages?.[0].map((image) => image.uri)).toEqual(['file:///picked.jpg', shot('2').uri, shot('3').uri]);
    // The report is on the server, so nothing stays saved on the phone.
    expect(removeSalvageDraft).toHaveBeenCalledWith(lastSave().id);
  });

  it('adds photos recovered from a camera session Android interrupted', async () => {
    mockOwner = 'owner-1';
    await render(<SalvageFormSheet visible onClose={jest.fn()} savedDraft={savedDraft({ photos: [[shot('1')]] })} />);
    await act(async () => {
      const lots = [{ ...mockCamera.lots[0], files: [shot('1'), shot('2')] }];
      mockCamera.setLots(lots);
      await mockCamera.onAutoSave(lots, 0);
    });
    expect(screen.getByText('Add Images (2/500)')).toBeTruthy();
    expect(lastSave()).toMatchObject({ id: 'saved-1', photos: [[shot('1'), shot('2')]] });
  });

  it('returns with the same photos when the camera is closed without taking any', async () => {
    await render(<SalvageFormSheet visible onClose={jest.fn()} />);
    await fillForm();
    await fireEvent.press(screen.getByText('Take photos'));
    await act(async () => { mockCamera.onClose(); });
    expect(screen.getByText('Add Images (1/500)')).toBeTruthy();
    expect(mockCamera.visible).toBe(false);
  });

  it('leaves nothing in Drafts when the camera is opened on an untouched form and backed out of', async () => {
    mockOwner = 'owner-1';
    const close = jest.fn();
    await render(<SalvageFormSheet visible onClose={close} />);
    await fireEvent.press(screen.getByText('Take photos'));
    const id = lastSave().id;
    await act(async () => { mockCamera.onClose(); });
    await fireEvent.press(screen.getByLabelText('Close salvage form'));
    expect(Alert.alert).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
    expect(removeSalvageDraft).toHaveBeenCalledWith(id);
    // The same mounted form can still be saved next time.
    await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
    await fireEvent.press(screen.getByText('Save for later'));
    expect(lastSave().form.claimNumber).toBe('CLAIM42');
    expect(lastSave().id).not.toBe(id);
  });

  it('saves what was typed without any photo, then starts the next form blank', async () => {
    mockOwner = 'owner-1';
    const close = jest.fn();
    await render(<SalvageFormSheet visible onClose={close} />);
    await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
    await fireEvent.press(screen.getByText('Save for later'));
    expect(lastSave()).toMatchObject({ form: { claimNumber: 'CLAIM42' }, photos: [[]] });
    expect(lastSave()).not.toHaveProperty('auctioneer');
    expect(close).toHaveBeenCalledTimes(1);
    expect(removeSalvageDraft).not.toHaveBeenCalled();
    expect(salvageService.create).not.toHaveBeenCalled();
    expect(Alert.alert).toHaveBeenCalledWith('Saved on this phone', expect.stringContaining('from Drafts'));
    // The dashboard keeps the form mounted: the next report has its own saved copy.
    const first = lastSave().id;
    expect(screen.getByLabelText('Claim number').props.value).toBe('');
    await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM43');
    await fireEvent.press(screen.getByText('Save for later'));
    expect(lastSave().form.claimNumber).toBe('CLAIM43');
    expect(lastSave().id).not.toBe(first);
  });

  it('keeps the form open when the phone could not save it', async () => {
    mockOwner = 'owner-1';
    const close = jest.fn();
    await render(<SalvageFormSheet visible onClose={close} />);
    await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
    jest.mocked(saveSalvageDraft).mockRejectedValueOnce(new Error('No space left on device.'));
    await fireEvent.press(screen.getByText('Save for later'));
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByDisplayValue('CLAIM42')).toBeTruthy();
    expect(Alert.alert).toHaveBeenCalledWith('Not saved', expect.stringContaining('No space left on device.'));
  });

  it('opens a saved form as it was left, not refilled from the profile, and says what is missing', async () => {
    mockOwner = 'owner-1';
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'restored' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} savedDraft={savedDraft({ photos: [[shot('1')]], stolen: [true], submissionId: 'salvage-mobile-earlier', missingPhotos: 2 })} />);
    expect(screen.getByTestId('salvage-restored-note')).toBeTruthy();
    expect(screen.getByText('2 saved photos are no longer on this phone. Add them again.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [details, images] = jest.mocked(salvageService.create).mock.calls[0];
    // The unconfirmed upload's id is used again, so no second report is made.
    expect(details).toMatchObject({ claim_number: 'CLAIM42', appraiser_name: 'Someone else', report_date: '2026-12-22', next_report_due: '2027-01-05', language: 'fr',
      assessment_inputs: { province: 'SK' }, inspection_status: 'not_inspected_stolen', client_submission_id: 'salvage-mobile-earlier' });
    expect(images).toEqual([shot('1')]);
    expect(removeSalvageDraft).toHaveBeenCalledWith('saved-1');
  });

  it("keeps an Appraisal's setup with the form and warns when its items changed", async () => {
    mockOwner = 'owner-1';
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} />);
    await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
    await fireEvent.press(screen.getByText('Save for later'));
    expect(lastSave().auctioneer).toEqual(auctioneer);
    expect(Alert.alert).toHaveBeenCalledWith('Saved on this phone', expect.stringContaining('from Incoming'));

    const oneItem = { ...auctioneer, salvageAppraisal: { ...auctioneer.salvageAppraisal, items: auctioneer.salvageAppraisal.items.slice(0, 1) } };
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={oneItem} savedDraft={savedDraft({ auctioneer, photos: [[shot('1')], [shot('2')]], stolen: [false, false] })} />);
    // Unit 2's photo is kept, not dropped with the unit.
    expect(screen.getByText('Add Images (2/500)')).toBeTruthy();
    expect(screen.getByText(/items changed since you saved/)).toBeTruthy();
  });

  /*
    Owner 2026-12-23: "Add another Salvage unit which should be triggered by the
    Next button just like lotting", "and previous", "if i need to go back to
    previous lot to add more images".
  */
  it('adds a unit for each one photographed after Next, and more photos to one gone back to', async () => {
    mockOwner = 'owner-1';
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'added' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} />);
    await fillForm();
    expect(screen.getByText(/Tap Next in the camera/)).toBeTruthy();
    const { sourceLabels } = mockCamera;
    await fireEvent.press(screen.getByText('Take photos'));
    await takePhotos([shot('1')], [shot('2'), shot('3')]);
    // Names that change under an open camera would make it drop its result.
    expect(mockCamera.sourceLabels).toBe(sourceLabels);
    expect(screen.getByText('Unit 2')).toBeTruthy();
    expect(screen.getByText('Add Unit 1 photos (2)')).toBeTruthy();
    expect(screen.getByText('Add Unit 2 photos (2)')).toBeTruthy();
    expect(lastSave()).toMatchObject({ photos: [[{ uri: 'file:///test.jpg' }, shot('1')], [shot('2'), shot('3')]], stolen: [false, false] });

    // Back to Unit 1 for one more photo, then on to a third unit.
    await fireEvent.press(screen.getByText('Take Unit 1 photos'));
    await takePhotos([shot('4')], [], [shot('5')]);
    await fireEvent.press(screen.getByLabelText('Unit 3: Not inspected (stolen)'));
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [details, images, , , unitImages] = jest.mocked(salvageService.create).mock.calls[0];
    expect(details.additional_units).toEqual([{}, { inspection_status: 'not_inspected_stolen' }]);
    expect(details).not.toHaveProperty('inspection_status');
    expect(images.map((image) => image.uri)).toEqual(['file:///test.jpg', shot('1').uri, shot('4').uri]);
    expect(unitImages).toEqual([[shot('2'), shot('3')], [shot('5')]]);
    // The dashboard keeps the form mounted: the next report starts with one unit.
    expect(screen.getByText('Add Images (0/500)')).toBeTruthy();
  });

  it('keeps the number the camera showed, and leaves an added unit without photos out of the report', async () => {
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'skipped' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} />);
    await fillForm();
    await fireEvent.press(screen.getByText('Take photos'));
    await takePhotos([], [], [shot('3')]);
    expect(screen.getByText('Add Unit 2 photos (0)')).toBeTruthy();
    expect(screen.getByText('Add Unit 3 photos (1)')).toBeTruthy();
    expect(screen.getAllByText('No photos yet, so this unit is left out of the report.')).toHaveLength(1);
    await fireEvent.press(screen.getByLabelText('Unit 3: Not inspected (stolen)'));
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [details, , , , unitImages] = jest.mocked(salvageService.create).mock.calls[0];
    expect(details.additional_units).toEqual([{ inspection_status: 'not_inspected_stolen' }]);
    expect(unitImages).toEqual([[shot('3')]]);
  });

  it("adds units after a contract's own, which stay in the report without photos", async () => {
    mockOwner = 'owner-1';
    jest.mocked(salvageService.create).mockResolvedValue({ message: 'Accepted', reportId: 'contract-and-added' });
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={auctioneer} savedDraft={savedDraft({ auctioneer, photos: [[shot('1')], []], stolen: [false, false] })} />);
    await fireEvent.press(screen.getByText('Take Unit 1 photos'));
    await takePhotos([], [], [shot('3')]);
    expect(screen.queryByText(/left out of the report/)).toBeNull();
    await fireEvent.press(screen.getByText('Upload & prepare preview'));
    const [details, , , , unitImages] = jest.mocked(salvageService.create).mock.calls[0];
    expect(details.additional_units).toEqual([expect.objectContaining({ item_model: 'RTV-X1140' }), {}]);
    expect(unitImages).toEqual([[], [shot('3')]]);
  });

  it('opens a saved form with its added units, also when the contract lists fewer or more now', async () => {
    mockOwner = 'owner-1';
    const three = [[shot('1')], [shot('2')], [shot('3')]];
    const counts = () => screen.getAllByText(/^Add Unit \d+ photos/).map((node) => node.props.children);
    const first = await render(<SalvageFormSheet visible onClose={jest.fn()} savedDraft={savedDraft({ photos: three, stolen: [false, false, true] })} />);
    expect(counts()).toEqual(['Add Unit 1 photos (1)', 'Add Unit 2 photos (1)', 'Add Unit 3 photos (1)']);
    expect(screen.getByLabelText('Unit 3: Not inspected (stolen)').props.accessibilityState.checked).toBe(true);
    await first.unmount();

    // Two contract units and one added; the contract lists one now. The added unit stays its own.
    const items = auctioneer.salvageAppraisal.items;
    const withItems = (list: typeof items) => ({ ...auctioneer, salvageAppraisal: { ...auctioneer.salvageAppraisal, items: list } });
    const second = await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={withItems(items.slice(0, 1))} savedDraft={savedDraft({ auctioneer, photos: three, stolen: [false, false, true] })} />);
    expect(counts()).toEqual(['Add Unit 1 photos (2)', 'Add Unit 2 photos (1)']);
    expect(screen.getByLabelText('Unit 2: Not inspected (stolen)').props.accessibilityState.checked).toBe(true);
    await second.unmount();

    // Ten contract units leave no room: the added unit's photo goes to the last one instead of being lost.
    const ten = Array.from({ length: 10 }, (_, index) => ({ ...items[0], id: `t${index}`, itemNumber: index + 1 }));
    await render(<SalvageFormSheet visible onClose={jest.fn()} auctioneer={withItems(ten)} savedDraft={savedDraft({ auctioneer, photos: three, stolen: [false, false, false] })} />);
    expect(counts()).toHaveLength(10);
    expect(counts()[9]).toBe('Add Unit 10 photos (1)');
    expect(screen.queryByText(/Tap Next in the camera/)).toBeNull();
  });

  it('saves by itself a moment after a change, and removes the copy when the form is discarded', async () => {
    mockOwner = 'owner-1';
    jest.useFakeTimers();
    try {
      await render(<SalvageFormSheet visible onClose={jest.fn()} />);
      await act(async () => { jest.advanceTimersByTime(5000); });
      expect(saveSalvageDraft).not.toHaveBeenCalled(); // An untouched form is not kept.
      await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM42');
      await act(async () => { jest.advanceTimersByTime(1000); });
      expect(saveSalvageDraft).toHaveBeenCalledTimes(1);
      const id = lastSave().id;
      await fireEvent.changeText(screen.getByLabelText('Claim number'), 'CLAIM421');
      await fireEvent.press(screen.getByLabelText('Close salvage form'));
      const discard = (jest.mocked(Alert.alert).mock.calls.at(-1)![2] as { text: string; onPress?: () => void }[]).find((button) => button.text === 'Discard');
      await act(async () => { discard?.onPress?.(); });
      await act(async () => { jest.advanceTimersByTime(5000); });
      expect(removeSalvageDraft).toHaveBeenCalledWith(id);
      expect(saveSalvageDraft).toHaveBeenCalledTimes(1); // The late save did not bring it back.
    } finally { jest.useRealTimers(); }
  });
});
