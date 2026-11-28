/*
 * Video counts beside lot and image counts (owner, 2026-11-27: "anywhere there
 * is a count of Lot, Images, you add Video"). Each shape is counted the way the
 * screen that already counted it does.
 */
import {
  countDraftMediaVideos,
  countFormLotVideos,
  countPreviewLotVideos,
  countSavedLotVideos,
  isDraftVideoMedia,
  videoCountLabel,
} from './videoCounts';

describe('countFormLotVideos', () => {
  it('counts the lots holding a clip, one per lot at most', () => {
    expect(countFormLotVideos([
      { videoFile: { uri: 'file:///a.mp4' } },
      { videoFile: undefined },
      { videoFile: { uri: '' } },
      { videoFile: null },
      { videoFile: { uri: 'file:///b.mp4' } },
    ])).toBe(2);
  });

  it('is 0 for no lots', () => {
    expect(countFormLotVideos([])).toBe(0);
    expect(countFormLotVideos(undefined)).toBe(0);
    expect(countFormLotVideos([null, undefined])).toBe(0);
  });
});

describe('countPreviewLotVideos', () => {
  it('counts distinct non-empty video URLs across the lots', () => {
    expect(countPreviewLotVideos([
      { video_urls: ['https://x/camera.mp4', 'https://x/added.mp4', '  '] },
      { video_urls: [' https://x/camera.mp4 ', 7, null] },
      { video_urls: 'not-a-list' },
      {},
      null,
    ])).toBe(2);
  });

  it('is 0 for no lots or no videos', () => {
    expect(countPreviewLotVideos(undefined)).toBe(0);
    expect(countPreviewLotVideos([{ video_urls: [] }])).toBe(0);
  });
});

describe('cloud draft media', () => {
  it('treats the video slot or a video/ type as a video', () => {
    expect(isDraftVideoMedia({ slot: 'video' })).toBe(true);
    expect(isDraftVideoMedia({ slot: 'main', mimeType: 'VIDEO/MP4' })).toBe(true);
    expect(isDraftVideoMedia({ type: 'video/quicktime' })).toBe(true);
    expect(isDraftVideoMedia({ slot: 'main', mimeType: 'image/jpeg' })).toBe(false);
    expect(isDraftVideoMedia(null)).toBe(false);
  });

  it('counts the videos in a media list', () => {
    expect(countDraftMediaVideos([
      { slot: 'main', mimeType: 'image/jpeg' },
      { slot: 'extra', mimeType: 'image/jpeg' },
      { slot: 'video', mimeType: 'video/mp4' },
    ])).toBe(1);
    expect(countDraftMediaVideos(undefined)).toBe(0);
  });
});

describe('countSavedLotVideos', () => {
  it('adds up each saved lot’s videoFiles', () => {
    expect(countSavedLotVideos([
      { videoFiles: ['file:///a.mp4'] },
      { videoFiles: [] },
      { videoFiles: [{ uri: 'file:///b.mp4' }, { uri: 'file:///c.mp4' }] },
      {},
    ])).toBe(3);
    expect(countSavedLotVideos(null)).toBe(0);
  });
});

describe('videoCountLabel', () => {
  it('reads as a sentence, even at 0', () => {
    expect(videoCountLabel(0)).toBe('0 videos');
    expect(videoCountLabel(1)).toBe('1 video');
    expect(videoCountLabel(3)).toBe('3 videos');
    expect(videoCountLabel(Number.NaN)).toBe('0 videos');
  });
});
