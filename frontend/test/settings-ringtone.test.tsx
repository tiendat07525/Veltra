// @vitest-environment happy-dom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, RINGTONE_LABELS, UserSettings } from '@/types/settings';

const { previewRingtone } = vi.hoisted(() => ({ previewRingtone: vi.fn() }));
vi.mock('@/lib/call-tones', () => ({ previewRingtone }));
vi.mock('@/services/api/auth.service', () => ({ authService: {} }));

import { SettingsView } from '@/components/common/SettingsView';

afterEach(cleanup);

const renderSettings = (settings: UserSettings, update = vi.fn().mockResolvedValue(undefined), loaded = true) => {
  render(
    <SettingsView
      theme="system"
      onThemeChange={vi.fn()}
      settingsHook={{ settings, loaded, update, setMuted: vi.fn() }}
      browserPermission="granted"
      onRequestBrowserPermission={vi.fn()}
      onLogout={vi.fn()}
      currentUser={null}
      onProfileChanged={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole('tab', { name: /Thông báo/ }));
  return { update, select: screen.getByLabelText(/Nhạc chuông cuộc gọi đến/) as HTMLSelectElement };
};

describe('Settings: ringtone', () => {
  it('shows the saved ringtone; choosing one plays it and saves it', () => {
    const { update, select } = renderSettings({
      ...DEFAULT_SETTINGS,
      notifications: { ...DEFAULT_SETTINGS.notifications, ringtone: 'soft' },
    });
    expect(select.value).toBe('soft');
    expect([...select.options].map((o) => o.text)).toEqual(Object.values(RINGTONE_LABELS));

    fireEvent.change(select, { target: { value: 'pulse' } });
    expect(previewRingtone).toHaveBeenCalledWith('pulse');
    expect(update).toHaveBeenCalledWith({ notifications: { ringtone: 'pulse' } });

    fireEvent.click(screen.getAllByRole('button', { name: /Nghe thử/ })[1]);
    expect(previewRingtone).toHaveBeenLastCalledWith('soft');
  });

  it('a failed save shows an error; disabled until the settings are loaded', async () => {
    const { select } = renderSettings(DEFAULT_SETTINGS, vi.fn().mockRejectedValue(new Error('x')));
    fireEvent.change(select, { target: { value: 'chime' } });
    expect(await screen.findByText('Không thể lưu cài đặt. Thử lại sau.')).toBeTruthy();
    cleanup();
    expect(renderSettings(DEFAULT_SETTINGS, undefined, false).select.disabled).toBe(true);
  });
});
