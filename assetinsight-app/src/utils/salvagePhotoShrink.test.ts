import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import { shrinkSalvagePhoto, shrinkSalvagePhotos } from './salvagePhotoShrink';

jest.mock('expo-image-manipulator', () => ({ SaveFormat: { JPEG: 'jpeg' }, manipulateAsync: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({ getInfoAsync: jest.fn() }));

const manipulate = jest.mocked(ImageManipulator.manipulateAsync);
const info = jest.mocked(FileSystem.getInfoAsync);
const photo = (uri: string, width?: number, height?: number) => ({ uri, name: 'IMG_1001.HEIC', type: 'image/heic', width, height });

beforeEach(() => {
  jest.clearAllMocks();
  manipulate.mockImplementation(async (uri: string, actions?: unknown[]) => ({ uri: `${uri}#${(actions || []).length ? 'resized' : 'same'}-${manipulate.mock.calls.length}`, width: 1, height: 1 }));
});

// Owner, 2026-12-16: Salvage takes 200 photos, each sent at about the camera's 200 KB.
it('shrinks a full-size gallery photo to 2400 px on its longest side as a JPEG', async () => {
  info.mockResolvedValue({ exists: true, size: 220 * 1024 } as any);
  const result = await shrinkSalvagePhoto(photo('file:///landscape.heic', 4000, 3000));
  expect(manipulate).toHaveBeenCalledTimes(1);
  expect(manipulate).toHaveBeenCalledWith('file:///landscape.heic', [{ resize: { width: 2400 } }], { compress: 0.7, format: 'jpeg' });
  expect(result).toEqual({ uri: 'file:///landscape.heic#resized-1', name: 'IMG_1001.jpg', type: 'image/jpeg' });
  await shrinkSalvagePhoto(photo('file:///portrait.jpg', 3000, 4000));
  expect(manipulate).toHaveBeenLastCalledWith('file:///portrait.jpg', [{ resize: { height: 2400 } }], { compress: 0.7, format: 'jpeg' });
});

it('shrinks again from the original when the first copy is still over 300 KB', async () => {
  info.mockResolvedValueOnce({ exists: true, size: 900 * 1024 } as any).mockResolvedValueOnce({ exists: true, size: 250 * 1024 } as any);
  const result = await shrinkSalvagePhoto(photo('file:///busy.jpg', 4000, 3000));
  expect(manipulate.mock.calls.map(([uri, actions, options]) => [uri, actions, options])).toEqual([
    ['file:///busy.jpg', [{ resize: { width: 2400 } }], { compress: 0.7, format: 'jpeg' }],
    ['file:///busy.jpg', [{ resize: { width: 1800 } }], { compress: 0.6, format: 'jpeg' }],
  ]);
  expect(result.uri).toBe('file:///busy.jpg#resized-2');
});

it('never enlarges a small photo and keeps the original when it cannot be read', async () => {
  info.mockResolvedValue({ exists: true, size: 80 * 1024 } as any);
  await shrinkSalvagePhoto(photo('file:///small.jpg', 1200, 900));
  expect(manipulate).toHaveBeenCalledWith('file:///small.jpg', [], { compress: 0.7, format: 'jpeg' });
  manipulate.mockRejectedValueOnce(new Error('Unsupported image'));
  expect(await shrinkSalvagePhoto(photo('file:///broken.jpg', 4000, 3000))).toEqual(photo('file:///broken.jpg', 4000, 3000) && { uri: 'file:///broken.jpg', name: 'IMG_1001.HEIC', type: 'image/heic' });
});

it('keeps the order of the photos while shrinking a few at a time', async () => {
  info.mockResolvedValue({ exists: true, size: 100 * 1024 } as any);
  manipulate.mockImplementation(async (uri: string) => {
    await new Promise((resolve) => setTimeout(resolve, uri.endsWith('1') ? 5 : 1));
    return { uri: `${uri}.small`, width: 1, height: 1 };
  });
  const progress: number[] = [];
  const result = await shrinkSalvagePhotos(Array.from({ length: 7 }, (_, index) => photo(`file:///p${index}`, 4000, 3000)), (done) => progress.push(done));
  expect(result.map((item) => item.uri)).toEqual(Array.from({ length: 7 }, (_, index) => `file:///p${index}.small`));
  expect(progress).toEqual([1, 2, 3, 4, 5, 6, 7]);
});
