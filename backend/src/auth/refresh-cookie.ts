import type { Response } from 'express';

// The refresh token cookie (security.md §1): HttpOnly, SameSite=Lax, Secure in production, 7 days
export const refreshCookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  maxAge: 7 * 24 * 60 * 60 * 1000,
  path: '/',
});

export const setRefreshCookie = (res: Response, token: string) => {
  res.cookie('refreshToken', token, refreshCookieOptions());
};
