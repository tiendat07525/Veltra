import type { Request, Response } from 'express';
import { GoogleController } from '../src/auth/google/google.controller';
import { GoogleAuthService } from '../src/auth/google/google-auth.service';
import type { AuthenticatedRequest } from '../src/auth/authenticated-request';

describe('GoogleController', () => {
  const googleAuth = {
    login: jest.fn(),
    register: jest.fn(),
    link: jest.fn(),
    unlink: jest.fn(),
  };
  const controller = new GoogleController(
    googleAuth as unknown as GoogleAuthService,
  );
  const req = {
    headers: { 'user-agent': 'ua' },
    ip: '1.2.3.4',
  } as unknown as Request;
  let res: { cookie: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    res = { cookie: jest.fn() };
  });

  const session = {
    message: 'Đăng nhập thành công',
    accessToken: 'access',
    refreshTokenString: 'refresh',
  };

  it.each(['login', 'register'] as const)(
    '%s: a session sets the HttpOnly cookie and never returns the refresh token',
    async (action) => {
      googleAuth[action].mockResolvedValue(session);
      const result =
        action === 'login'
          ? await controller.login(
              { credential: 'c' },
              req,
              res as unknown as Response,
            )
          : await controller.register(
              { signupToken: 't', username: 'alice' },
              req,
              res as unknown as Response,
            );
      expect(result).toEqual({
        message: 'Đăng nhập thành công',
        accessToken: 'access',
      });
      expect(res.cookie).toHaveBeenCalledWith(
        'refreshToken',
        'refresh',
        expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' }),
      );
    },
  );

  it('passes the user agent and IP', async () => {
    googleAuth.login.mockResolvedValue(session);
    await controller.login(
      { credential: 'c' },
      req,
      res as unknown as Response,
    );
    expect(googleAuth.login).toHaveBeenCalledWith('c', 'ua', '1.2.3.4');
  });

  it.each([
    [
      'a two-step challenge',
      {
        twoFactorRequired: true,
        challengeToken: 'x',
        email: 'a***@b.c',
        resendAfter: 60,
      },
    ],
    [
      'pick a username',
      {
        googleSignupRequired: true,
        signupToken: 's',
        email: 'a@b.c',
        suggestedUsername: 'a',
      },
    ],
  ])('%s: returned as is, no cookie', async (_name, answer) => {
    googleAuth.login.mockResolvedValue(answer);
    await expect(
      controller.login({ credential: 'c' }, req, res as unknown as Response),
    ).resolves.toEqual(answer);
    expect(res.cookie).not.toHaveBeenCalled();
  });

  it('link / unlink act on req.user only', async () => {
    const authed = { user: { id: 'u1' } } as unknown as AuthenticatedRequest;
    await controller.link({ credential: 'c', currentPassword: 'p' }, authed);
    await controller.unlink({ currentPassword: 'p' }, authed);
    expect(googleAuth.link).toHaveBeenCalledWith('u1', 'c', 'p');
    expect(googleAuth.unlink).toHaveBeenCalledWith('u1', 'p');
  });
});
