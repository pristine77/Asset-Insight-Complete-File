import { serverReason, withServerReason } from './serverReason';
import { downloadRefusal } from './downloadRefusal';
import * as FileSystem from 'expo-file-system/legacy';

jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
  deleteAsync: jest.fn(async () => undefined),
}));

const refused = (data: unknown, status = 409) => ({ message: `Request failed with status code ${status}`, response: { status, data } });

// Owner 2026-12-18, "can all error speak clear reason?"
describe("the server's own reason", () => {
  it.each([
    [{ message: 'Lot number 40 is already assigned within this event.' }, 'Lot number 40 is already assigned within this event.'],
    [{ error: 'This report is already being processed.' }, 'This report is already being processed.'],
    [{ error: { message: 'Your part of this contract is already closed.' } }, 'Your part of this contract is already closed.'],
  ])('is read from %j', (data, expected) => {
    expect(serverReason(refused(data))).toBe(expected);
  });

  it.each([
    { error: 'conflict' },
    { message: 'E11000 duplicate key error collection: drafts' },
    { message: "TypeError: Cannot read properties of undefined (reading 'lots')" },
    { message: 'Upload to https://bucket.example.test failed' },
    '<html><body>413 Request Entity Too Large</body></html>',
  ])('is not taken from %j', (data) => {
    expect(serverReason(refused(data))).toBeUndefined();
  });

  it('leaves a network failure as it is', async () => {
    const error: any = { message: 'Network Error' };
    await withServerReason(error);
    expect(error.message).toBe('Network Error');
  });
});

describe('a refused download', () => {
  beforeEach(() => jest.clearAllMocks());

  it("says the server's reason and removes the reply it saved", async () => {
    jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({ exists: true, size: 80 } as any);
    jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue(JSON.stringify({ message: "This report's files are not ready yet." }));
    const error = await downloadRefusal({ status: 409, uri: 'file:///cache/report.pdf' });
    expect(error.message).toBe("This report's files are not ready yet.");
    expect(FileSystem.deleteAsync).toHaveBeenCalledWith('file:///cache/report.pdf', { idempotent: true });
  });

  it('says the status when the reply is not a reason', async () => {
    jest.mocked(FileSystem.getInfoAsync).mockResolvedValue({ exists: true, size: 40 } as any);
    jest.mocked(FileSystem.readAsStringAsync).mockResolvedValue('<html>Bad gateway</html>');
    const error = await downloadRefusal({ status: 502, uri: 'file:///cache/report.zip' });
    expect(error.message).toBe('The file could not be downloaded (server status 502). Try again in a moment.');
  });
});
