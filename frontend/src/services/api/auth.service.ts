import { api, setToken, refreshToken } from './api';
import { isSessionRejected } from '@/lib/token-refresh';
import { CurrentUserProfile } from '@/types/user';
import { CurrentSession } from '@/types/settings';
import {
  CodeSent,
  LoginResult,
  RegisterResult,
  SettingsCodePurpose,
  TwoFactorStatus,
} from '@/types/auth';
import { outboxStore } from '@/lib/outbox-store';

export const authService = {
 
  async getCurrentUser(): Promise<CurrentUserProfile> {
    const res = await api.get('/users/profile');
    return res.data;
  },

  // 2FA on: no token yet, the result carries a challenge for loginTwoFactor (a code was mailed)
  // captchaToken: the Turnstile widget's token, when the widget is shown
  async login(credentials: { username: string; password: string; captchaToken?: string }): Promise<LoginResult> {
    const res = await api.post('/auth/login', credentials);
    if (res.data.accessToken) {
      setToken(res.data.accessToken);
    }
    return res.data;
  },

  // Mails a new code for the same challenge (60 s apart, a few times at most)
  async resendLoginCode(challengeToken: string): Promise<CodeSent> {
    const res = await api.post('/auth/login/2fa/resend', { challengeToken });
    return res.data;
  },

  // Google Identity Services credential (ID token): a session, a 2FA challenge, or "pick a username"
  async loginWithGoogle(credential: string): Promise<LoginResult> {
    const res = await api.post('/auth/google', { credential });
    if (res.data.accessToken) {
      setToken(res.data.accessToken);
    }
    return res.data;
  },

  // New account from a Google sign-in (signupToken from loginWithGoogle, 10 minutes)
  async registerWithGoogle(signupToken: string, username: string): Promise<LoginResult> {
    const res = await api.post('/auth/google/register', { signupToken, username });
    if (res.data.accessToken) {
      setToken(res.data.accessToken);
    }
    return res.data;
  },

  // Settings: the account's password confirms it
  async linkGoogle(credential: string, currentPassword: string): Promise<{ message: string }> {
    const res = await api.post('/auth/google/link', { credential, currentPassword });
    return res.data;
  },

  async unlinkGoogle(currentPassword: string): Promise<{ message: string }> {
    const res = await api.post('/auth/google/unlink', { currentPassword });
    return res.data;
  },

  // The token from the link's #token=… (public: the link may be opened while signed out)
  async verifyEmail(token: string): Promise<{ message: string; email: string }> {
    const res = await api.post('/auth/email/verify', { token });
    return res.data;
  },

  async resendVerificationEmail(): Promise<CodeSent> {
    const res = await api.post('/auth/email/resend');
    return res.data;
  },

  // Second login step: the 6-digit code mailed to the account
  async loginTwoFactor(challengeToken: string, code: string): Promise<{ message: string }> {
    const res = await api.post('/auth/login/2fa', { challengeToken, code });
    if (res.data.accessToken) {
      setToken(res.data.accessToken);
    }
    return { message: res.data.message };
  },

  async register(data: {
    username: string;
    email: string;
    password: string;
    captchaToken?: string;
  }): Promise<RegisterResult> {
    const res = await api.post('/auth/register', data);
    return res.data;
  },

  async logout(): Promise<void> {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignore errors on logout
    } finally {
      setToken(null);
      // Unsent messages stay on this device only until sign-out
      await outboxStore.clear();
      if (typeof window !== 'undefined') {
        window.location.replace('/auth/login');
      }
    }
  },

  // Signs out every other session; this client gets a new access token (and refresh cookie).
  // currentPassword: required when the account has one (not for a Google-only account setting one).
  // code: the mailed code (sendSettingsCode 'password'), required with 2FA on or without a password.
  async changePassword(
    currentPassword: string | undefined,
    newPassword: string,
    code?: string
  ): Promise<{ message: string }> {
    const res = await api.post('/auth/change-password', {
      ...(currentPassword ? { currentPassword } : {}),
      newPassword,
      ...(code ? { code } : {}),
    });
    if (res.data.accessToken) {
      setToken(res.data.accessToken);
    }
    return { message: res.data.message };
  },

  async getSession(): Promise<CurrentSession> {
    const res = await api.get('/auth/session');
    return res.data;
  },

  async getTwoFactorStatus(): Promise<TwoFactorStatus> {
    const res = await api.get('/auth/2fa');
    return res.data;
  },

  // Mails a code for turning 2FA on / off or changing the password
  async sendSettingsCode(purpose: SettingsCodePurpose, currentPassword?: string): Promise<CodeSent> {
    const res = await api.post('/auth/2fa/code', {
      purpose,
      ...(currentPassword ? { currentPassword } : {}),
    });
    return res.data;
  },

  async enableTwoFactor(code: string): Promise<TwoFactorStatus> {
    const res = await api.post('/auth/2fa/enable', { code });
    return res.data;
  },

  async disableTwoFactor(code: string): Promise<{ message: string }> {
    const res = await api.post('/auth/2fa/disable', { code });
    return res.data;
  },

  // 'unavailable': could not reach the server, the session may still be valid
  async refreshSilent(): Promise<'ok' | 'rejected' | 'unavailable'> {
    try {
      await refreshToken();
      return 'ok';
    } catch (err) {
      return isSessionRejected(err) ? 'rejected' : 'unavailable';
    }
  }
};
