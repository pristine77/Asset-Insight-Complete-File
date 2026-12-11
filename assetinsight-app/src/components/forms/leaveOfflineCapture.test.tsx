/*
 * Owner, 2026-12-10: switching a draft back to Online starts its cloud backup.
 * The switch asks first when there are files to upload, and needs a contract
 * number because an Online draft is filed under one.
 */
import React from 'react';
import { Alert } from 'react-native';
import { cleanup, render, screen } from '@testing-library/react-native';
import { confirmLeaveOffline } from './leaveOfflineCapture';
import OfflineCapturePanel from './OfflineCapturePanel';

jest.mock('@expo/vector-icons', () => ({ Feather: () => null }));
jest.mock('../../context/ThemeContext', () => ({ useAppTheme: () => ({ colors: { text: '#111', textSecondary: '#555', textMuted: '#777', border: '#ccc', accent: '#900', danger: '#b00' } }) }));

type Button = { text?: string; style?: string; onPress?: () => void };
beforeEach(() => { jest.spyOn(Alert, 'alert').mockImplementation(() => {}); });
afterEach(async () => { jest.restoreAllMocks(); await cleanup(); });

describe('confirmLeaveOffline', () => {
  it.each([true, false])('keeps captured work Offline until it has a contract number (saved Offline: %s)', (savedOffline) => {
    const onConfirm = jest.fn();
    confirmLeaveOffline({ contractNo: '  ', photos: 12, videos: 0, savedOffline, onConfirm });
    expect(Alert.alert).toHaveBeenCalledWith('Contract Number Required', expect.stringContaining('stays Offline'));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('keeps a saved Offline draft without a contract number Offline even with no files', () => {
    const onConfirm = jest.fn();
    confirmLeaveOffline({ contractNo: '', photos: 0, videos: 0, savedOffline: true, onConfirm });
    expect(Alert.alert).toHaveBeenCalledWith('Contract Number Required', expect.any(String));
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('switches blank new work at once, with or without a contract number', () => {
    const onConfirm = jest.fn();
    confirmLeaveOffline({ contractNo: '', photos: 0, videos: 0, savedOffline: false, onConfirm });
    confirmLeaveOffline({ contractNo: '826105', photos: 0, videos: 0, savedOffline: true, onConfirm });
    expect(onConfirm).toHaveBeenCalledTimes(2);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('switches new work toggled back in the same form without asking', () => {
    const onConfirm = jest.fn();
    confirmLeaveOffline({ contractNo: '826105', photos: 40, videos: 0, savedOffline: false, onConfirm });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it('says what will upload from a saved Offline draft, and switches only on Go Online', () => {
    const onConfirm = jest.fn();
    confirmLeaveOffline({ contractNo: '826105', photos: 960, videos: 1, savedOffline: true, onConfirm });
    const [title, message, buttons, options] = jest.mocked(Alert.alert).mock.calls[0] as [string, string, Button[], object];
    expect(title).toBe('Back up this draft?');
    expect(message).toContain('Its 960 photos and 1 video will upload to the cloud');
    expect(message).toContain('This does not submit the report.');
    expect(options).toEqual({ cancelable: true });
    expect(buttons.map((button) => button.text)).toEqual(['Stay Offline', 'Go Online']);
    expect(buttons[0].style).toBe('cancel');
    expect(onConfirm).not.toHaveBeenCalled();
    buttons[1].onPress?.();
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('counts a single photo in the singular', () => {
    confirmLeaveOffline({ contractNo: '826105', photos: 1, videos: 0, savedOffline: true, onConfirm: jest.fn() });
    expect(jest.mocked(Alert.alert).mock.calls[0][1]).toContain('Its 1 photo will upload');
  });
});

describe('Capture mode panel', () => {
  const props = { onChange: jest.fn(), lots: [], onSave: jest.fn() };

  it('tells an Offline capture that switching to Online backs up its photos', async () => {
    await render(<OfflineCapturePanel {...props} mode="offline" />);
    expect(screen.getByText(/Photos are not backed up to the cloud until you switch to Online\./)).toBeTruthy();
  });

  it('tells a draft still marked Offline under Online to tap Online to start the backup', async () => {
    await render(<OfflineCapturePanel {...props} mode="online" manualSubmissionRequired />);
    expect(screen.getByText(/its photos are not backed up to the cloud yet\. Tap Online to start the backup\./)).toBeTruthy();
  });
});
