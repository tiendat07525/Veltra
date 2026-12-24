import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import { errorMessage } from '../../common/error-message';

export const GOOGLE_CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
export const GOOGLE_ISSUERS = [
  'accounts.google.com',
  'https://accounts.google.com',
];
export const GOOGLE_TIMEOUT_MS = 10_000;
// Clock difference allowed on exp / iat
export const GOOGLE_CLOCK_SKEW_SECONDS = 60;
// Keys are cached for Cache-Control max-age (Google: hours); an unknown kid refetches at most this often
const MIN_REFETCH_MS = 60_000;
const DEFAULT_CACHE_MS = 60 * 60 * 1000;

export const GOOGLE_NOT_CONFIGURED = 'Chưa cấu hình đăng nhập Google';
export const GOOGLE_INVALID = 'Đăng nhập Google không hợp lệ, hãy thử lại';
export const GOOGLE_UNAVAILABLE = 'Không kết nối được Google, hãy thử lại';
export const GOOGLE_EMAIL_UNVERIFIED =
  'Email của tài khoản Google này chưa được Google xác minh';

export interface GoogleIdentity {
  sub: string;
  email: string;
  name?: string;
  // Google Workspace domain of the account (absent for consumer accounts)
  hd?: string;
}

interface Jwk {
  kid?: string;
  kty?: string;
  n?: string;
  e?: string;
}

const b64urlJson = (part: string): Record<string, unknown> | null => {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    );
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * Verifies the ID token ("credential") that Google Identity Services gives the browser:
 * RS256 signature against Google's published keys, issuer, audience = GOOGLE_CLIENT_ID,
 * expiry, and a Google-verified email. Done with node:crypto: @nestjs/jwt always prefers
 * JWT_SECRET over a public key passed in, so it cannot check these tokens.
 */
@Injectable()
export class GoogleIdTokenService {
  private readonly logger = new Logger(GoogleIdTokenService.name);
  private keys = new Map<string, crypto.KeyObject>();
  private keysExpireAt = 0;
  private lastFetchAt = 0;
  private inflight: Promise<void> | null = null;

  constructor(private readonly configService: ConfigService) {
    if (!this.clientId()) {
      this.logger.warn(
        'GOOGLE_CLIENT_ID chưa được cấu hình: tắt đăng nhập Google',
      );
    }
  }

  isConfigured(): boolean {
    return !!this.clientId();
  }

  async verify(credential: string): Promise<GoogleIdentity> {
    const clientId = this.clientId();
    if (!clientId) throw new ServiceUnavailableException(GOOGLE_NOT_CONFIGURED);

    const parts = typeof credential === 'string' ? credential.split('.') : [];
    if (parts.length !== 3) throw new UnauthorizedException(GOOGLE_INVALID);
    const header = b64urlJson(parts[0]);
    const payload = b64urlJson(parts[1]);
    if (
      !header ||
      !payload ||
      header.alg !== 'RS256' ||
      typeof header.kid !== 'string'
    ) {
      throw new UnauthorizedException(GOOGLE_INVALID);
    }

    const key = await this.key(header.kid);
    if (!key) throw new UnauthorizedException(GOOGLE_INVALID);
    const valid = crypto.verify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2], 'base64url'),
    );
    if (!valid) throw new UnauthorizedException(GOOGLE_INVALID);

    const now = Math.floor(Date.now() / 1000);
    const aud = payload.aud;
    const audOk = Array.isArray(aud)
      ? aud.includes(clientId)
      : aud === clientId;
    if (
      !audOk ||
      typeof payload.iss !== 'string' ||
      !GOOGLE_ISSUERS.includes(payload.iss) ||
      typeof payload.exp !== 'number' ||
      payload.exp + GOOGLE_CLOCK_SKEW_SECONDS < now ||
      (typeof payload.iat === 'number' &&
        payload.iat - GOOGLE_CLOCK_SKEW_SECONDS > now) ||
      typeof payload.sub !== 'string' ||
      !payload.sub ||
      typeof payload.email !== 'string'
    ) {
      throw new UnauthorizedException(GOOGLE_INVALID);
    }
    // Google sends a boolean (older tokens: the string "true")
    if (payload.email_verified !== true && payload.email_verified !== 'true') {
      throw new BadRequestException(GOOGLE_EMAIL_UNVERIFIED);
    }
    return {
      sub: payload.sub,
      email: payload.email.trim().toLowerCase(),
      name: typeof payload.name === 'string' ? payload.name : undefined,
      ...(typeof payload.hd === 'string' && payload.hd
        ? { hd: payload.hd.trim().toLowerCase() }
        : {}),
    };
  }

  private async key(kid: string): Promise<crypto.KeyObject | undefined> {
    const now = Date.now();
    if (now >= this.keysExpireAt) {
      await this.refresh();
    } else if (
      !this.keys.has(kid) &&
      now - this.lastFetchAt >= MIN_REFETCH_MS
    ) {
      // Google rotated its keys before our cache expired
      await this.refresh();
    }
    return this.keys.get(kid);
  }

  // One fetch at a time; a failure with no cached keys is a 503 (not the user's fault)
  private async refresh(): Promise<void> {
    if (!this.inflight) {
      this.inflight = this.fetchKeys().finally(() => {
        this.inflight = null;
      });
    }
    await this.inflight;
  }

  private async fetchKeys(): Promise<void> {
    this.lastFetchAt = Date.now();
    let body: { keys?: Jwk[] };
    let maxAgeMs = DEFAULT_CACHE_MS;
    try {
      const res = await fetch(GOOGLE_CERTS_URL, {
        signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const maxAge = /max-age=(\d+)/.exec(
        res.headers.get('cache-control') ?? '',
      );
      if (maxAge) maxAgeMs = Number(maxAge[1]) * 1000;
      body = (await res.json()) as { keys?: Jwk[] };
    } catch (err: unknown) {
      this.logger.warn(`[GOOGLE] Không tải được khóa: ${errorMessage(err)}`);
      if (this.keys.size === 0) {
        throw new ServiceUnavailableException(GOOGLE_UNAVAILABLE);
      }
      // Keep the old keys and try again in a minute, not on every sign-in
      this.keysExpireAt = Date.now() + MIN_REFETCH_MS;
      return;
    }
    const keys = new Map<string, crypto.KeyObject>();
    for (const jwk of body?.keys ?? []) {
      if (!jwk?.kid || jwk.kty !== 'RSA' || !jwk.n || !jwk.e) continue;
      try {
        keys.set(
          jwk.kid,
          crypto.createPublicKey({
            key: { kty: 'RSA', n: jwk.n, e: jwk.e },
            format: 'jwk',
          }),
        );
      } catch {
        // skip a malformed key
      }
    }
    if (keys.size > 0) {
      this.keys = keys;
      this.keysExpireAt = Date.now() + maxAgeMs;
    } else if (this.keys.size === 0) {
      throw new ServiceUnavailableException(GOOGLE_UNAVAILABLE);
    }
  }

  private clientId() {
    return (
      this.configService.get<string>('GOOGLE_CLIENT_ID')?.trim() || undefined
    );
  }
}
