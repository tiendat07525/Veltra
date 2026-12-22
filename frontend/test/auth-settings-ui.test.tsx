// @vitest-environment happy-dom
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CurrentUserProfile } from '@/types/user';

const { auth, loadExternalScript } = vi.hoisted(() => ({
  auth: {
    sendSettingsCode: vi.fn(),
    enableTwoFactor: vi.fn(),
    disableTwoFactor: vi.fn(),
    changePassword: vi.fn(),
    linkGoogle: vi.fn(),
    unlinkGoogle: vi.fn(),
    resendVerificationEmail: vi.fn(),
  },
  loadExternalScript: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/services/api/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/external-script', () => ({ loadExternalScript }));

import { TwoFactorSection } from '@/components/common/TwoFactorSection';
import { ChangePasswordForm } from '@/components/common/ChangePasswordForm';
import { GoogleLinkSection } from '@/components/common/GoogleLinkSection';
import { EmailVerifyBanner } from '@/components/layout/EmailVerifyBanner';

const apiError = (status: number, message: string) => ({ response: { status, data: { message } } });
const codeSent = (resendAfter = 60) => ({
  message: 'Đã gửi mã tới a***@example.test',
  email: 'a***@example.test',
  resendAfter,
});
const off = { enabled: false, enabledAt: null, email: 'a***@example.test' };
const on = { enabled: true, enabledAt: '2026-12-01T00:00:00.000Z', email: 'a***@example.test' };
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const click = async (name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};

const gis = { initialize: vi.fn(), renderButton: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  window.google = { accounts: { id: gis } };
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  delete window.google;
});

describe('TwoFactorSection (email)', () => {
  it('turn on: password → mailed code → on', async () => {
    auth.sendSettingsCode.mockResolvedValue(codeSent());
    auth.enableTwoFactor.mockResolvedValue(on);
    const onChanged = vi.fn();
    render(<TwoFactorSection status={off} loadFailed={false} hasPassword onChanged={onChanged} />);
    expect(screen.getByText(/gửi tới a\*\*\*@example.test/)).toBeTruthy();

    await click('Bật xác thực 2 bước');
    await click('Gửi mã');
    expect(auth.sendSettingsCode).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Nhập mật khẩu hiện tại');

    fill('Mật khẩu hiện tại', 'pass-1234');
    await click('Gửi mã');
    expect(auth.sendSettingsCode).toHaveBeenCalledWith('enable', 'pass-1234');
    expect(screen.getByRole('button', { name: /Gửi lại mã \(60 giây\)/ })).toBeTruthy();

    fill('Mã xác thực', '123456');
    await click('Bật');
    expect(auth.enableTwoFactor).toHaveBeenCalledWith('123456');
    expect(onChanged).toHaveBeenCalled();
    // Back to the closed state
    expect(screen.queryByLabelText('Mã xác thực')).toBeNull();
  });

  it('a wrong code shows the server message and keeps the form', async () => {
    auth.sendSettingsCode.mockResolvedValue(codeSent());
    auth.disableTwoFactor.mockRejectedValue(apiError(400, 'Mã xác thực không đúng hoặc đã hết hạn'));
    render(<TwoFactorSection status={on} loadFailed={false} hasPassword onChanged={vi.fn()} />);
    await click('Tắt xác thực 2 bước');
    fill('Mật khẩu hiện tại', 'pass-1234');
    await click('Gửi mã');
    expect(auth.sendSettingsCode).toHaveBeenCalledWith('disable', 'pass-1234');
    fill('Mã xác thực', '000000');
    await click('Tắt');
    expect(screen.getByRole('alert').textContent).toContain('Mã xác thực không đúng hoặc đã hết hạn');
    expect(screen.getByLabelText('Mã xác thực')).toBeTruthy();
  });

  it('an account without a password: no password field, the code alone', async () => {
    auth.sendSettingsCode.mockResolvedValue(codeSent());
    render(<TwoFactorSection status={off} loadFailed={false} hasPassword={false} onChanged={vi.fn()} />);
    await click('Bật xác thực 2 bước');
    expect(screen.queryByLabelText('Mật khẩu hiện tại')).toBeNull();
    await click('Gửi mã');
    expect(auth.sendSettingsCode).toHaveBeenCalledWith('enable', undefined);
  });

  it('a send error (cooldown) is shown', async () => {
    auth.sendSettingsCode.mockRejectedValue(apiError(429, 'Vui lòng đợi 42 giây rồi gửi lại mã'));
    render(<TwoFactorSection status={off} loadFailed={false} hasPassword={false} onChanged={vi.fn()} />);
    await click('Bật xác thực 2 bước');
    await click('Gửi mã');
    expect(screen.getByRole('alert').textContent).toContain('Vui lòng đợi 42 giây');
  });
});

describe('ChangePasswordForm', () => {
  const NEW = 'Brand-new-1';
  const fillNew = () => {
    fill('Mật khẩu mới', NEW);
    fill('Nhập lại mật khẩu mới', NEW);
  };

  it('2FA off: no code needed', async () => {
    auth.changePassword.mockResolvedValue({ message: 'Đổi mật khẩu thành công' });
    render(<ChangePasswordForm onSuccess={vi.fn()} twoFactorEnabled={false} hasPassword />);
    expect(screen.queryByLabelText('Mã xác thực')).toBeNull();
    fill('Mật khẩu hiện tại', 'old-pass-1');
    fillNew();
    await click('Đổi mật khẩu');
    expect(auth.changePassword).toHaveBeenCalledWith('old-pass-1', NEW, undefined);
  });

  it('2FA on: "Gửi mã" needs the current password, then the code is sent along', async () => {
    auth.sendSettingsCode.mockResolvedValue(codeSent());
    auth.changePassword.mockResolvedValue({ message: 'Đổi mật khẩu thành công' });
    const onSuccess = vi.fn();
    render(<ChangePasswordForm onSuccess={onSuccess} twoFactorEnabled hasPassword />);
    fillNew();
    await click('Gửi mã');
    expect(auth.sendSettingsCode).not.toHaveBeenCalled();
    fill('Mật khẩu hiện tại', 'old-pass-1');
    await click('Đổi mật khẩu');
    expect(auth.changePassword).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Gửi mã');

    await click('Gửi mã');
    expect(auth.sendSettingsCode).toHaveBeenCalledWith('password', 'old-pass-1');
    fill('Mã xác thực', '654321');
    await click('Đổi mật khẩu');
    expect(auth.changePassword).toHaveBeenCalledWith('old-pass-1', NEW, '654321');
    expect(onSuccess).toHaveBeenCalled();
  });

  it('Google-only account: "Đặt mật khẩu" with the mailed code, no current password', async () => {
    auth.sendSettingsCode.mockResolvedValue(codeSent());
    auth.changePassword.mockResolvedValue({ message: 'Đặt mật khẩu thành công' });
    render(<ChangePasswordForm onSuccess={vi.fn()} twoFactorEnabled={false} hasPassword={false} />);
    expect(screen.getByRole('heading', { name: 'Đặt mật khẩu' })).toBeTruthy();
    expect(screen.queryByLabelText('Mật khẩu hiện tại')).toBeNull();
    fillNew();
    await click('Gửi mã');
    expect(auth.sendSettingsCode).toHaveBeenCalledWith('password', undefined);
    fill('Mã xác thực', '111222');
    await click('Đặt mật khẩu');
    expect(auth.changePassword).toHaveBeenCalledWith(undefined, NEW, '111222');
  });
});

describe('GoogleLinkSection', () => {
  it('hidden when Google is not configured and nothing is linked', () => {
    const { container } = render(<GoogleLinkSection googleLinked={false} hasPassword onChanged={vi.fn()} />);
    expect(container.textContent).toBe('');
  });

  it('shown when linked even without the client id (to unlink)', () => {
    render(<GoogleLinkSection googleLinked hasPassword onChanged={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Hủy liên kết' })).toBeTruthy();
  });

  it('link: password first, then the Google credential', async () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_CLIENT_ID', 'client-1');
    auth.linkGoogle.mockResolvedValue({ message: 'Đã liên kết Google' });
    const onChanged = vi.fn();
    render(<GoogleLinkSection googleLinked={false} hasPassword onChanged={onChanged} />);
    await click('Liên kết Google');
    await waitFor(() => expect(gis.initialize).toHaveBeenCalled());
    const callback = (gis.initialize.mock.calls.at(-1)![0] as { callback: (r: { credential: string }) => void })
      .callback;

    await act(async () => callback({ credential: 'id-token' }));
    expect(auth.linkGoogle).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Nhập mật khẩu hiện tại trước');

    fill('Mật khẩu hiện tại', 'pass-1234');
    await act(async () => callback({ credential: 'id-token' }));
    expect(auth.linkGoogle).toHaveBeenCalledWith('id-token', 'pass-1234');
    expect(onChanged).toHaveBeenCalled();
  });

  it('unlink needs the password', async () => {
    auth.unlinkGoogle.mockResolvedValue({ message: 'Đã hủy liên kết Google' });
    render(<GoogleLinkSection googleLinked hasPassword onChanged={vi.fn()} />);
    await click('Hủy liên kết');
    fill('Mật khẩu hiện tại', 'pass-1234');
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Hủy liên kết' }).at(-1)!);
    });
    expect(auth.unlinkGoogle).toHaveBeenCalledWith('pass-1234');
  });

  it('Google-only account: no unlink until a password is set', () => {
    render(<GoogleLinkSection googleLinked hasPassword={false} onChanged={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Hủy liên kết' })).toBeNull();
    expect(screen.getByText(/đặt mật khẩu bên dưới/)).toBeTruthy();
  });
});

describe('EmailVerifyBanner', () => {
  const user = (emailVerified?: boolean) =>
    ({ _id: 'u1', username: 'alice', email: 'alice@example.test', emailVerified }) as CurrentUserProfile;

  it.each([[true], [undefined]])('hidden when emailVerified is %p', (value) => {
    const { container } = render(<EmailVerifyBanner currentUser={user(value)} />);
    expect(container.textContent).toBe('');
  });

  it('resends the mail and counts down; "Để sau" hides it', async () => {
    auth.resendVerificationEmail.mockResolvedValue({
      message: 'Đã gửi email xác thực tới a***@example.test',
      email: 'a***@example.test',
      resendAfter: 60,
    });
    render(<EmailVerifyBanner currentUser={user(false)} />);
    expect(screen.getByText('alice@example.test')).toBeTruthy();
    await click('Gửi lại email');
    expect(auth.resendVerificationEmail).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status').textContent).toContain('Đã gửi email xác thực tới a***@example.test');
    expect((screen.getByRole('button', { name: /Gửi lại \(60 giây\)/ }) as HTMLButtonElement).disabled).toBe(true);

    await click('Để sau');
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows a send error', async () => {
    auth.resendVerificationEmail.mockRejectedValue(apiError(429, 'Vui lòng đợi 30 giây rồi gửi lại email'));
    render(<EmailVerifyBanner currentUser={user(false)} />);
    await click('Gửi lại email');
    expect(screen.getByRole('alert').textContent).toContain('Vui lòng đợi 30 giây');
  });
});
