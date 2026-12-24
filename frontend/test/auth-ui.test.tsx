// @vitest-environment happy-dom
import React, { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, loadExternalScript } = vi.hoisted(() => ({
  auth: {
    login: vi.fn(),
    loginTwoFactor: vi.fn(),
    resendLoginCode: vi.fn(),
    register: vi.fn(),
    loginWithGoogle: vi.fn(),
    registerWithGoogle: vi.fn(),
    verifyEmail: vi.fn(),
  },
  loadExternalScript: vi.fn(() => Promise.resolve()),
}));
vi.mock('@/services/api/auth.service', () => ({ authService: auth }));
vi.mock('@/lib/external-script', () => ({ loadExternalScript }));

import { AuthView } from '@/components/common/AuthView';
import { VerifyEmailView, readVerifyToken } from '@/components/auth/VerifyEmailView';

const apiError = (status: number, message: string) => ({ response: { status, data: { message } } });
const challenge = {
  message: 'Cần mã xác thực 2 bước',
  twoFactorRequired: true as const,
  challengeToken: 'c'.repeat(64),
  email: 'a***@example.test',
  resendAfter: 60,
};

// Turnstile / Google Identity Services stand-ins: they hand back their callbacks
const turnstile = {
  render: vi.fn<(el: HTMLElement, options: Record<string, unknown>) => string>(() => 'w1'),
  reset: vi.fn(),
  remove: vi.fn(),
};
const turnstileCallback = () =>
  (turnstile.render.mock.calls.at(-1)![1] as { callback: (t: string) => void }).callback;
const gis = { initialize: vi.fn(), renderButton: vi.fn() };
const googleCallback = () =>
  (gis.initialize.mock.calls.at(-1)![0] as { callback: (r: { credential: string }) => void }).callback;

const fill = (label: RegExp | string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const submitLogin = async () => {
  fill('Tên đăng nhập', 'alice');
  fill('Mật khẩu', 'pass-1234');
  await act(async () => {
    fireEvent.click(screen.getAllByRole('button', { name: /^Đăng nhập$/ }).at(-1)!);
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  window.turnstile = turnstile;
  window.google = { accounts: { id: gis } };
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  delete window.turnstile;
  delete window.google;
});

describe('AuthView: two-step login by email', () => {
  it('shows where the code went, counts down "Gửi lại mã", signs in with the code', async () => {
    auth.login.mockResolvedValue(challenge);
    auth.loginTwoFactor.mockResolvedValue({ message: 'ok' });
    const onLoginSuccess = vi.fn();
    render(<AuthView onLoginSuccess={onLoginSuccess} />);
    await submitLogin();

    expect(auth.login).toHaveBeenCalledWith({ username: 'alice', password: 'pass-1234', captchaToken: undefined });
    expect(screen.getByText('a***@example.test')).toBeTruthy();
    const resend = screen.getByRole('button', { name: /Gửi lại mã \(60 giây\)/ }) as HTMLButtonElement;
    expect(resend.disabled).toBe(true);

    fill('Mã xác thực', '12 34 56');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    });
    expect(auth.loginTwoFactor).toHaveBeenCalledWith(challenge.challengeToken, '123456');
    expect(onLoginSuccess).toHaveBeenCalled();
  });

  it('a wrong code stays on the step; an expired challenge goes back with the reason', async () => {
    auth.login.mockResolvedValue(challenge);
    render(<AuthView onLoginSuccess={vi.fn()} />);
    await submitLogin();

    auth.loginTwoFactor.mockRejectedValueOnce(apiError(401, 'Mã xác thực không đúng'));
    fill('Mã xác thực', '000000');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Mã xác thực không đúng');
    expect(screen.getByLabelText('Mã xác thực')).toBeTruthy();

    auth.loginTwoFactor.mockRejectedValueOnce(apiError(401, 'Phiên xác thực đã hết hạn, hãy đăng nhập lại'));
    fill('Mã xác thực', '111111');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    });
    expect(screen.queryByLabelText('Mã xác thực')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain('Phiên xác thực đã hết hạn');
  });

  it('rejects a code that is not 6 digits without calling the server', async () => {
    auth.login.mockResolvedValue(challenge);
    render(<AuthView onLoginSuccess={vi.fn()} />);
    await submitLogin();
    fill('Mã xác thực', 'abcd-efgh');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Xác nhận' }));
    });
    expect(auth.loginTwoFactor).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('Nhập mã 6 số');
  });

  it('"Gửi lại mã" after the wait asks for a new code and restarts the countdown', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      auth.login.mockResolvedValue({ ...challenge, resendAfter: 2 });
      auth.resendLoginCode.mockResolvedValue({
        message: 'Đã gửi lại mã tới a***@example.test',
        email: 'a***@example.test',
        resendAfter: 60,
      });
      render(<AuthView onLoginSuccess={vi.fn()} />);
      await submitLogin();
      await act(async () => {
        vi.advanceTimersByTime(3000);
      });
      const resend = screen.getByRole('button', { name: 'Gửi lại mã' }) as HTMLButtonElement;
      expect(resend.disabled).toBe(false);
      await act(async () => {
        fireEvent.click(resend);
      });
      expect(auth.resendLoginCode).toHaveBeenCalledWith(challenge.challengeToken);
      expect(screen.getByText('Đã gửi lại mã tới a***@example.test')).toBeTruthy();
      expect(screen.getByRole('button', { name: /Gửi lại mã \(60 giây\)/ })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('AuthView: captcha (Turnstile)', () => {
  it('no site key: no widget, nothing loaded', async () => {
    auth.login.mockResolvedValue({ message: 'ok', accessToken: 't' });
    render(<AuthView onLoginSuccess={vi.fn()} />);
    await submitLogin();
    expect(loadExternalScript).not.toHaveBeenCalled();
    expect(auth.login).toHaveBeenCalled();
  });

  it('with a site key: waits for the token, sends it once, then resets the widget', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'site-1');
    auth.login.mockRejectedValue(apiError(401, 'Username hoặc mật khẩu không chính xác'));
    render(<AuthView onLoginSuccess={vi.fn()} />);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    expect(turnstile.render.mock.calls[0][1]).toMatchObject({ sitekey: 'site-1', action: 'login' });

    await submitLogin();
    expect(auth.login).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('không phải người máy');

    act(() => turnstileCallback()('tok-1'));
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Đăng nhập$/ }).at(-1)!);
    });
    expect(auth.login).toHaveBeenCalledWith(expect.objectContaining({ captchaToken: 'tok-1' }));
    expect(turnstile.reset).toHaveBeenCalledWith('w1');

    // Used up: the next submit waits for a new token
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Đăng nhập$/ }).at(-1)!);
    });
    expect(auth.login).toHaveBeenCalledTimes(1);
  });

  it('the register form has its own widget (action "register")', async () => {
    vi.stubEnv('NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'site-1');
    render(<AuthView initialMode="register" onLoginSuccess={vi.fn()} />);
    await waitFor(() => expect(turnstile.render).toHaveBeenCalled());
    expect(turnstile.render.mock.calls.at(-1)![1]).toMatchObject({ action: 'register' });
  });
});

describe('AuthView: register', () => {
  it('says the verification mail was sent', async () => {
    auth.register.mockResolvedValue({ message: 'ok', emailVerificationSent: true });
    render(<AuthView initialMode="register" onLoginSuccess={vi.fn()} />);
    fill('Tên đăng nhập', 'alice');
    fill('Email', 'alice@example.test');
    fill('Mật khẩu', 'Abc12!xyz');
    fill('Xác nhận mật khẩu', 'Abc12!xyz');
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /^Đăng ký$/ }).at(-1)!);
    });
    expect(screen.getByRole('status').textContent).toContain('Đã gửi email xác thực tới alice@example.test');
  });
});

describe('AuthView: Google', () => {
  it('no client id: no button', () => {
    render(<AuthView onLoginSuccess={vi.fn()} />);
    expect(screen.queryByTestId('google-button')).toBeNull();
  });

  it('a linked account, or an existing verified email the server links, signs in', async () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_CLIENT_ID', 'client-1');
    auth.loginWithGoogle.mockResolvedValue({ message: 'ok', accessToken: 't' });
    const onLoginSuccess = vi.fn();
    render(<AuthView onLoginSuccess={onLoginSuccess} />);
    await waitFor(() => expect(gis.renderButton).toHaveBeenCalled());
    expect(gis.initialize.mock.calls[0][0]).toMatchObject({ client_id: 'client-1', ux_mode: 'popup' });
    await act(async () => googleCallback()({ credential: 'id-token' }));
    expect(auth.loginWithGoogle).toHaveBeenCalledWith('id-token');
    expect(onLoginSuccess).toHaveBeenCalled();
  });

  it('a new email picks a username, then the account is created', async () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_CLIENT_ID', 'client-1');
    auth.loginWithGoogle.mockResolvedValue({
      message: 'Chọn tên đăng nhập',
      googleSignupRequired: true,
      signupToken: 's'.repeat(64),
      email: 'alice@gmail.com',
      suggestedUsername: 'alice',
    });
    auth.registerWithGoogle
      .mockRejectedValueOnce(apiError(409, 'Tên đăng nhập đã được sử dụng'))
      .mockResolvedValueOnce({ message: 'ok', accessToken: 't' });
    const onLoginSuccess = vi.fn();
    render(<AuthView onLoginSuccess={onLoginSuccess} />);
    await waitFor(() => expect(gis.renderButton).toHaveBeenCalled());
    await act(async () => googleCallback()({ credential: 'id-token' }));

    expect(screen.getByText('alice@gmail.com')).toBeTruthy();
    expect((screen.getByLabelText('Tên đăng nhập') as HTMLInputElement).value).toBe('alice');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tạo tài khoản/ }));
    });
    expect(screen.getByRole('alert').textContent).toContain('Tên đăng nhập đã được sử dụng');
    fill('Tên đăng nhập', 'alice2');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /Tạo tài khoản/ }));
    });
    expect(auth.registerWithGoogle).toHaveBeenLastCalledWith('s'.repeat(64), 'alice2');
    expect(onLoginSuccess).toHaveBeenCalled();
  });

  it('an existing email the server will not link (unverified, not Gmail…): the 409 message is shown, no sign-in', async () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_CLIENT_ID', 'client-1');
    const message = 'Email này đã có tài khoản Veltra nhưng chưa được xác thực.';
    auth.loginWithGoogle.mockRejectedValue(apiError(409, message));
    const onLoginSuccess = vi.fn();
    render(<AuthView onLoginSuccess={onLoginSuccess} />);
    await waitFor(() => expect(gis.renderButton).toHaveBeenCalled());
    await act(async () => googleCallback()({ credential: 'id-token' }));
    expect(screen.getByRole('alert').textContent).toContain(message);
    expect(onLoginSuccess).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Tên đăng nhập')).toBeTruthy();
  });

  it('2FA on: Google sign-in goes to the code step', async () => {
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_CLIENT_ID', 'client-1');
    auth.loginWithGoogle.mockResolvedValue(challenge);
    render(<AuthView onLoginSuccess={vi.fn()} />);
    await waitFor(() => expect(gis.renderButton).toHaveBeenCalled());
    await act(async () => googleCallback()({ credential: 'id-token' }));
    expect(screen.getByLabelText('Mã xác thực')).toBeTruthy();
  });
});

describe('VerifyEmailView', () => {
  const token = 'a'.repeat(64);

  it('reads the token from the fragment, clears it, posts it once (StrictMode)', async () => {
    window.history.replaceState(null, '', `/auth/verify-email#token=${token}`);
    auth.verifyEmail.mockResolvedValue({ message: 'Đã xác thực email', email: 'a***@example.test' });
    render(
      <StrictMode>
        <VerifyEmailView />
      </StrictMode>
    );
    await waitFor(() => expect(screen.getByText('a***@example.test')).toBeTruthy());
    expect(auth.verifyEmail).toHaveBeenCalledTimes(1);
    expect(auth.verifyEmail).toHaveBeenCalledWith(token);
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('link', { name: 'Mở Veltra' }).getAttribute('href')).toBe('/chat');
  });

  it('a used / expired link shows the server message', async () => {
    window.history.replaceState(null, '', `/auth/verify-email#token=${token}`);
    auth.verifyEmail.mockRejectedValue(apiError(400, 'Liên kết xác thực không hợp lệ hoặc đã hết hạn'));
    render(<VerifyEmailView />);
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('không hợp lệ hoặc đã hết hạn'));
  });

  it('no token: nothing posted', async () => {
    window.history.replaceState(null, '', '/auth/verify-email');
    render(<VerifyEmailView />);
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(auth.verifyEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['#token=' + 'a'.repeat(64), 'a'.repeat(64)],
    ['#token=abc', null],
    ['#token=' + 'G'.repeat(64), null],
    ['', null],
  ])('readVerifyToken(%p)', (hash, expected) => {
    expect(readVerifyToken(hash)).toBe(expected);
  });
});
