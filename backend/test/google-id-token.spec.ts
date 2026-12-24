import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  GOOGLE_CERTS_URL,
  GOOGLE_EMAIL_UNVERIFIED,
  GOOGLE_INVALID,
  GoogleIdTokenService,
} from '../src/auth/google/google-id-token.service';

const CLIENT_ID = 'client-1.apps.googleusercontent.com';
const config = (clientId?: string) =>
  ({
    get: (key: string) => (key === 'GOOGLE_CLIENT_ID' ? clientId : undefined),
  }) as unknown as ConfigService;

const pair = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyA = pair();
const keyB = pair();
const jwk = (kid: string, k: crypto.KeyPairKeyObjectResult) => ({
  kid,
  kty: 'RSA',
  alg: 'RS256',
  use: 'sig',
  ...(k.publicKey.export({ format: 'jwk' }) as object),
});

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
const now = () => Math.floor(Date.now() / 1000);
const claims = (over: Record<string, unknown> = {}) => ({
  iss: 'https://accounts.google.com',
  aud: CLIENT_ID,
  sub: '1234567890',
  email: 'Alice@Gmail.com',
  email_verified: true,
  name: 'Alice',
  iat: now() - 10,
  exp: now() + 3600,
  ...over,
});
const sign = (
  payload: Record<string, unknown>,
  {
    kid = 'a',
    key = keyA,
    alg = 'RS256',
  }: { kid?: string; key?: crypto.KeyPairKeyObjectResult; alg?: string } = {},
) => {
  const head = `${b64({ alg, kid, typ: 'JWT' })}.${b64(payload)}`;
  const sig = crypto.sign('RSA-SHA256', Buffer.from(head), key.privateKey);
  return `${head}.${sig.toString('base64url')}`;
};

const certs = (keys: object[], maxAge = 3600) =>
  new Response(JSON.stringify({ keys }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${maxAge}`,
    },
  });

describe('GoogleIdTokenService', () => {
  let fetchMock: jest.SpyInstance;
  let service: GoogleIdTokenService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() => Promise.resolve(certs([jwk('a', keyA)])));
    service = new GoogleIdTokenService(config(CLIENT_ID));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it('accepts a valid token: lowercased email, name', async () => {
    await expect(service.verify(sign(claims()))).resolves.toEqual({
      sub: '1234567890',
      email: 'alice@gmail.com',
      name: 'Alice',
    });
    expect(fetchMock).toHaveBeenCalledWith(GOOGLE_CERTS_URL, expect.anything());
  });

  it('keeps the Workspace domain (hd), lowercased; absent for consumer accounts', async () => {
    await expect(
      service.verify(
        sign(claims({ email: 'a@school.edu.vn', hd: 'School.edu.vn' })),
      ),
    ).resolves.toMatchObject({ email: 'a@school.edu.vn', hd: 'school.edu.vn' });
    const consumer = await service.verify(sign(claims()));
    expect(consumer).not.toHaveProperty('hd');
  });

  it('accepts the issuer without https and the string "true" for email_verified', async () => {
    await expect(
      service.verify(
        sign(claims({ iss: 'accounts.google.com', email_verified: 'true' })),
      ),
    ).resolves.toMatchObject({ sub: '1234567890' });
  });

  it('without GOOGLE_CLIENT_ID → 503, nothing fetched', async () => {
    const off = new GoogleIdTokenService(config(undefined));
    expect(off.isConfigured()).toBe(false);
    await expect(off.verify(sign(claims()))).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['another audience', claims({ aud: 'other.apps.googleusercontent.com' })],
    ['another issuer', claims({ iss: 'https://evil.example' })],
    ['expired', claims({ exp: now() - 120 })],
    ['issued in the future', claims({ iat: now() + 600 })],
    ['no exp', claims({ exp: undefined })],
    ['no sub', claims({ sub: '' })],
    ['no email', claims({ email: undefined })],
  ])('%s → 401', async (_name, payload) => {
    await expect(service.verify(sign(payload))).rejects.toThrow(
      new UnauthorizedException(GOOGLE_INVALID),
    );
  });

  it('allows 60 s of clock difference on exp', async () => {
    await expect(
      service.verify(sign(claims({ exp: now() - 30 }))),
    ).resolves.toBeDefined();
  });

  it('an email Google has not verified → 400', async () => {
    await expect(
      service.verify(sign(claims({ email_verified: false }))),
    ).rejects.toThrow(new BadRequestException(GOOGLE_EMAIL_UNVERIFIED));
  });

  it.each([
    ['signed with another key', () => sign(claims(), { key: keyB })],
    ['alg none', () => sign(claims(), { alg: 'none' })],
    ['HS256', () => sign(claims(), { alg: 'HS256' })],
    [
      'a tampered payload',
      () => {
        const [h, , s] = sign(claims()).split('.');
        return `${h}.${b64(claims({ sub: 'someone-else' }))}.${s}`;
      },
    ],
    ['not a JWT', () => 'abc'],
    ['bad base64 JSON', () => 'e30.!!!.e30'],
  ])('%s → 401', async (_name, token) => {
    await expect(service.verify(token())).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('caches the keys for max-age', async () => {
    await service.verify(sign(claims()));
    await service.verify(sign(claims()));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('an unknown kid refetches (key rotation), at most once a minute', async () => {
    jest.useFakeTimers({
      now: Date.now(),
      doNotFake: ['nextTick', 'setImmediate'],
    });
    await service.verify(sign(claims()));
    jest.setSystemTime(Date.now() + 61_000);
    fetchMock.mockImplementation(() =>
      Promise.resolve(certs([jwk('a', keyA), jwk('b', keyB)])),
    );
    await expect(
      service.verify(sign(claims(), { kid: 'b', key: keyB })),
    ).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await expect(
      service.verify(sign(claims(), { kid: 'zzz' })),
    ).rejects.toThrow(UnauthorizedException);
    expect(fetchMock).toHaveBeenCalledTimes(2); // refetched less than a minute ago
  });

  it('Google unreachable with no keys yet → 503', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new Error('ENOTFOUND')));
    await expect(service.verify(sign(claims()))).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('Google unreachable after the cache expired: old keys kept, retried after a minute', async () => {
    jest.useFakeTimers({
      now: Date.now(),
      doNotFake: ['nextTick', 'setImmediate'],
    });
    fetchMock.mockImplementation(() =>
      Promise.resolve(certs([jwk('a', keyA)], 10)),
    );
    await service.verify(sign(claims()));
    jest.setSystemTime(Date.now() + 11_000);
    fetchMock.mockImplementation(() => Promise.reject(new Error('timeout')));
    await expect(service.verify(sign(claims()))).resolves.toBeDefined();
    await expect(service.verify(sign(claims()))).resolves.toBeDefined();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('concurrent first sign-ins share one fetch', async () => {
    await Promise.all([1, 2, 3].map(() => service.verify(sign(claims()))));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
