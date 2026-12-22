// A code was mailed (2FA login, settings): masked address + seconds before "Gửi lại mã"
export interface CodeSent {
  message: string;
  email: string; // "d***@gmail.com"
  resendAfter: number;
}

// POST /auth/login/2fa/resend gives a fresh CodeSent
export interface TwoFactorChallenge {
  twoFactorRequired: true;
  challengeToken: string;
  email: string;
  resendAfter: number;
}

// POST /auth/google with an email that has no account yet: pick a username
export interface GoogleSignup {
  googleSignupRequired: true;
  signupToken: string;
  email: string;
  suggestedUsername: string;
}

// POST /auth/login, /auth/google, /auth/google/register: a session or the next step
export type LoginResult =
  | { message: string; accessToken: string; twoFactorRequired?: undefined; googleSignupRequired?: undefined }
  | ({ message: string; googleSignupRequired?: undefined } & TwoFactorChallenge)
  | ({ message: string; twoFactorRequired?: undefined } & GoogleSignup);

// GET /auth/2fa
export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: string | null; // UTC ISO 8601
  email: string; // masked, where the codes go
}

// What a mailed settings code is for
export type SettingsCodePurpose = 'enable' | 'disable' | 'password';

// POST /auth/register
export interface RegisterResult {
  message: string;
  emailVerificationSent: boolean;
}
