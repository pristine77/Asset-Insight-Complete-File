import { Platform } from 'react-native';
import api from './api';
import { loadNativeAuctionCamera } from '../components/camera/nativeAuctionCameraModule';
import realEstateService, { type RealEstateDetails } from './realEstateService';
import salvageService, { type SalvageDetails } from './salvageService';
import { remainingImageSlots } from './reportUploadPolicy';

jest.mock('./api', () => ({ __esModule: true, default: { post: jest.fn(), get: jest.fn() } }));

jest.mock('./connectivityService', () => ({ isRetryableRequestError: (error: any) => !!error.retryable }));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(), createUploadTask: jest.fn(), FileSystemUploadType: { BINARY_CONTENT: 0 },
}));
jest.mock('../components/camera/nativeAuctionCameraModule', () => ({ loadNativeAuctionCamera: jest.fn() }));
jest.mock('expo-crypto', () => ({ randomUUID: () => 'test-transfer-id' }));
const fs = require('expo-file-system/legacy');
const photos = (count: number) => Array.from({ length: count }, (_, index) => ({ uri: `file:///photo-${index}.jpg`, name: `photo-${index}.jpg`, type: 'image/jpeg' }));
const getParts = () => (jest.mocked(api.post).mock.calls[0][1] as unknown as { getParts(): { fieldName: string; uri?: string; string?: string }[] }).getParts();
const originalFormData = global.FormData;
beforeAll(() => {
  // Native FormData preserves {uri,name,type}; Node's web FormData stringifies it.
  global.FormData = class {
    private parts: object[] = [];
    append(fieldName: string, value: string | object) {
      this.parts.push({ fieldName, ...(typeof value === 'string' ? { string: value } : value) });
    }
    getParts() { return this.parts; }
  } as unknown as typeof FormData;
});
afterAll(() => { global.FormData = originalFormData; });

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(api.post).mockResolvedValue({ data: { jobId: 'accepted', phase: 'processing' } });
});

it('sends all 50 Real Estate main photos and 100 report-only photos, including a map', async () => {
  const map = { uri: 'file:///map.jpg', name: 'map.jpg', type: 'image/jpeg' };
  const details = { property_type: 'agricultural', farmland_details: { use_income_approach: true, market_rent_per_acre: 0, vacancy_loss_percent: 0, cap_rate: 4.5 } } as RealEstateDetails;
  await realEstateService.create(details, photos(50), map, undefined, photos(99));
  const parts = getParts();
  expect(parts.filter((part) => part.fieldName === 'images')).toHaveLength(50);
  expect(parts.filter((part) => part.fieldName === 'extraImages')).toHaveLength(100);
  expect(parts.find((part) => part.uri === map.uri)?.fieldName).toBe('extraImages');
  expect(parts.some((part) => part.fieldName === 'mapImage')).toBe(false);
  expect(parts[0].string).toBe(JSON.stringify(details));
  expect(api.post).toHaveBeenCalledWith('/real-estate', expect.anything(), expect.objectContaining({ timeout: 300_000 }));
});

it('rejects excess Real Estate photos before network submission rather than silently dropping any', async () => {
  await expect(realEstateService.create({} as RealEstateDetails, photos(51))).rejects.toThrow('up to 50');
  await expect(realEstateService.create({} as RealEstateDetails, photos(1), photos(1)[0], undefined, photos(100))).rejects.toThrow('up to 100');
  expect(api.post).not.toHaveBeenCalled();
});

it('keeps the legacy details-only request free of images', async () => {
  await salvageService.create({} as SalvageDetails, []);
  expect(getParts()).toEqual([{ fieldName: 'details', string: '{}' }]);
  expect(api.post).toHaveBeenCalledWith('/salvage', expect.anything(), expect.objectContaining({ timeout: 300_000 }));
});

describe('Salvage direct photo sessions', () => {
  const init = '/salvage/upload-session';
  const complete = init + '/batch-1/complete';
  const details = { client_submission_id: 'salvage-mobile-one', file_number: 'FILE42' } as SalvageDetails;
  const accepted = { reportId: 'report', jobId: 'job', accepted: true, phase: 'processing', message: 'Accepted' };
  const signedHeaders = { 'If-None-Match': '*', 'Content-Type': 'image/jpeg' };
  const session = (body: any, uploaded = 0) => ({ data: { data: {
    sessionId: 'batch-1', resumed: uploaded > 0, files: body.files.map((file: any, index: number) => ({
      fileId: file.fileId, contentType: file.type, uploaded: index < uploaded, headers: signedHeaders,
      uploadUrl: index < uploaded ? undefined : 'https://storage.invalid/' + file.fileId,
    })).reverse(),
  } } });
  const serve = (url: string, body: any) => {
    if (url === init) return session(body);
    if (url === complete) return { data: accepted };
    throw new Error(`Unexpected API call: ${url}`);
  };
  beforeEach(() => {
    fs.getInfoAsync.mockResolvedValue({ exists: true, size: 5 * 1024 * 1024 });
    fs.createUploadTask.mockImplementation(() => ({
      uploadAsync: async () => ({ status: 200 }), cancelAsync: jest.fn(),
    }));
    jest.mocked(api.post).mockImplementation(async (url, body) => serve(url, body));
  });

  it.each([1, 30, 31, 49, 50, 51, 500])('streams %i images directly in bounded batches with an ordered manifest', async count => {
    let active = 0;
    let peak = 0;
    const onProgress = jest.fn();
    fs.createUploadTask.mockImplementation((_url: string, _uri: string, _opts: any, tick: any) => ({
      uploadAsync: async () => {
        peak = Math.max(++active, peak);
        await Promise.resolve();
        tick({ totalBytesSent: 4096 });
        active--;
        return { status: 200 };
      },
    }));
    const result = await salvageService.create(details, photos(count), onProgress);
    expect(result).toMatchObject({ reportId: 'report', phase: 'processing' });
    expect(peak).toBe(Math.min(count, 4));
    const requests = jest.mocked(api.post).mock.calls;
    expect(requests.map(([url]) => url)).toEqual([init, complete]);
    const payload = requests[0][1] as any;
    expect(payload.details).toEqual(details);
    expect(JSON.stringify(payload)).not.toMatch(/file:|base64|content:/);
    expect(payload.files.map((item: any) => item.name)).toEqual(photos(count).map(item => item.name));
    expect(payload.files[count - 1]).toMatchObject({ fileId: 'images-' + (count - 1), fieldname: 'images', size: 5 * 1024 * 1024 });
    expect(requests[1][1]).toEqual({});
    expect(fs.createUploadTask).toHaveBeenCalledTimes(count);
    expect(fs.createUploadTask).toHaveBeenCalledWith(
      'https://storage.invalid/images-' + (count - 1), 'file:///photo-' + (count - 1) + '.jpg',
      { httpMethod: 'PUT', uploadType: 0, headers: signedHeaders }, expect.any(Function)
    );
    const percents = onProgress.mock.calls.map(([percent]) => percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(percents.at(-1)).toBe(100);
  });

  // Owner 2026-12-23: each unit of a contract has its own photos on the phone.
  it("uploads each unit's photos after unit 1's, with each unit's photo count", async () => {
    const units = { ...details, additional_units: [{ unit_label: 'RTV' }, { unit_label: 'Trailer' }] } as SalvageDetails;
    const own = (name: string) => ({ uri: `file:///${name}.jpg`, name: `${name}.jpg`, type: 'image/jpeg' });
    await salvageService.create(units, [own('tractor')], undefined, undefined, [[own('rtv-1'), own('rtv-2')], []]);
    const payload = jest.mocked(api.post).mock.calls[0][1] as any;
    expect(payload.details.additional_units).toEqual([{ unit_label: 'RTV', photo_count: 2 }, { unit_label: 'Trailer', photo_count: 0 }]);
    expect(payload.files.map((file: any) => [file.fieldname, file.name])).toEqual([
      ['images', 'tractor.jpg'], ['unit_images', 'rtv-1.jpg'], ['unit_images', 'rtv-2.jpg'],
    ]);
    // The units' photos count toward the report's one limit, and each belongs to a unit.
    await expect(salvageService.create(units, photos(499), undefined, undefined, [photos(2)])).rejects.toThrow('up to 500');
    await expect(salvageService.create(details, photos(1), undefined, undefined, [photos(1)])).rejects.toThrow('belong to a unit');
  });

  it('blocks 501 photos, an unreadable original or a photo over 25 MiB before admission', async () => {
    await expect(salvageService.create(details, photos(501))).rejects.toThrow('up to 500');
    fs.getInfoAsync.mockResolvedValueOnce({ exists: false });
    await expect(salvageService.create(details, photos(1))).rejects.toThrow('size');
    fs.getInfoAsync.mockResolvedValueOnce({ exists: true, size: 25 * 1024 * 1024 + 1 });
    await expect(salvageService.create(details, photos(1))).rejects.toThrow('25 MiB');
    expect(api.post).not.toHaveBeenCalled();
    expect(fs.createUploadTask).not.toHaveBeenCalled();
  });

  it('keeps a HEIC photo with a generic file type and reads the stored byte length', async () => {
    fs.getInfoAsync.mockResolvedValueOnce({ exists: true, size: 25 * 1024 * 1024 });
    await salvageService.create(details, [{ uri: 'file:///cache/one.HEIC', name: '', type: 'application/octet-stream' }]);
    expect((jest.mocked(api.post).mock.calls[0][1] as any).files[0]).toMatchObject({
      name: 'image_0.heic', type: 'image/heic', size: 25 * 1024 * 1024,
    });
  });

  it('replays only completion after a lost response, never uploading the photos again', async () => {
    jest.useFakeTimers();
    try {
      jest.mocked(api.post)
        .mockImplementationOnce(async (_, body) => session(body))
        .mockRejectedValueOnce(Object.assign(new Error('Timed out'), { retryable: true }));
      const result = salvageService.create(details, photos(3));
      await jest.runAllTimersAsync();
      await expect(result).resolves.toMatchObject({ reportId: 'report' });
      expect(jest.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([init, complete, complete]);
      expect(fs.createUploadTask).toHaveBeenCalledTimes(3);
      expect(api.get).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('skips verified photos on resume and requires acceptance after a conditional PUT conflict', async () => {
    jest.mocked(api.post).mockImplementationOnce(async (_, body) => session(body, 499));
    fs.createUploadTask.mockReturnValueOnce({ uploadAsync: async () => ({ status: 412 }) });
    await expect(salvageService.create(details, photos(500))).resolves.toMatchObject({ reportId: 'report' });
    expect(fs.createUploadTask).toHaveBeenCalledTimes(1);
    expect(fs.createUploadTask.mock.calls[0][1]).toBe('file:///photo-499.jpg');
    expect(jest.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([init, complete]);
    jest.mocked(api.post).mockImplementation(async (url, body) => url === init ? session(body) : { data: { accepted: false } });
    fs.createUploadTask.mockReturnValueOnce({ uploadAsync: async () => ({ status: 412 }) });
    await expect(salvageService.create(details, photos(1))).rejects.toThrow('did not confirm');
  });

  it('refreshes the same session after expiry and completes every unverified photo exactly once', async () => {
    fs.createUploadTask.mockReturnValueOnce({ uploadAsync: async () => ({ status: 403 }) });
    await salvageService.create(details, photos(25));
    const calls = jest.mocked(api.post).mock.calls;
    expect(calls.map(([url]) => url)).toEqual([init, init, complete]);
    expect(calls[1][1]).toEqual(calls[0][1]);
    const uris = fs.createUploadTask.mock.calls.map((request: any) => request[1]);
    expect(uris).toHaveLength(26);
    expect(new Set(uris).size).toBe(25);
  });

  it('does not send bytes to the API when storage refuses a direct transfer', async () => {
    fs.createUploadTask.mockReturnValue({ uploadAsync: async () => ({ status: 403 }) });
    await expect(salvageService.create(details, photos(500))).rejects.toThrow('could not reach storage');
    expect(jest.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([init, init]);
    expect(fs.createUploadTask.mock.calls.length).toBeLessThanOrEqual(8);
    expect(api.get).not.toHaveBeenCalled();
  });

  it('requires a complete receipt and does not upload again if an earlier attempt succeeded', async () => {
    jest.mocked(api.post).mockResolvedValueOnce({ data: { data: { alreadyQueued: true, ...accepted } } });
    await expect(salvageService.create(details, photos(1))).resolves.toMatchObject({ reportId: 'report', jobId: 'job' });
    jest.mocked(api.post).mockResolvedValueOnce({ data: { data: { alreadyQueued: true, reportId: 'report' } } });
    await expect(salvageService.create(details, photos(1))).rejects.toThrow('did not confirm');
    expect(fs.createUploadTask).not.toHaveBeenCalled();
  });

  it('cancels active PUTs and never queues an interrupted report', async () => {
    const controller = new AbortController();
    const cancelAsync = jest.fn();
    fs.createUploadTask.mockImplementation(() => ({ uploadAsync: () => new Promise(() => {}), cancelAsync }));
    const result = salvageService.create(details, photos(12), undefined, controller.signal);
    await new Promise(resolve => setImmediate(resolve));
    controller.abort();
    await expect(result).rejects.toThrow('Upload interrupted');
    expect(cancelAsync).toHaveBeenCalledTimes(4);
    expect(jest.mocked(api.post).mock.calls.map(([url]) => url)).toEqual([init]);
  });

  it('streams an Android content URI through the native module with the real byte length', async () => {
    const os = Platform.OS;
    const stream = jest.fn(async () => ({ status: 200, body: '', headers: {} }));
    Object.defineProperty(Platform, 'OS', { value: 'android', configurable: true });
    try {
      jest.mocked(loadNativeAuctionCamera).mockResolvedValue({
        openAuctionCamera: jest.fn(), getContentUriInfo: async () => ({ exists: true, size: 12345 }),
        streamContentUriUpload: stream,
      });
      await salvageService.create(details, [{ uri: 'content://media/external/images/media/1', name: 'unit.jpg', type: 'image/jpeg' }]);
      expect(stream).toHaveBeenCalledWith(expect.objectContaining({ uri: 'content://media/external/images/media/1', size: 12345, headers: signedHeaders }));
      expect(fs.createUploadTask).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
    }
  });
});

it('does not treat a full picker as unlimited', () => {
  expect(remainingImageSlots(30, 30)).toBe(0);
  expect(remainingImageSlots(100, 100)).toBe(0);
  expect(remainingImageSlots(49, 50)).toBe(1);
});
