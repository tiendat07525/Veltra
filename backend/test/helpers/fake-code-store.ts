import { SessionService } from '../../src/auth/session.service';

/**
 * In-memory stand-in for SessionService's one-time code / token helpers (the real ones are
 * Redis commands and Lua, tested against Redis in auth-codes.e2e-spec.ts). `now` (ms) moves
 * time for the TTLs.
 */
export class FakeCodeStore {
  now = 0;
  readonly hashes = new Map<
    string,
    { fields: Record<string, string>; expiresAt: number }
  >();
  readonly values = new Map<string, { value: string; expiresAt: number }>();

  private live<T extends { expiresAt: number }>(
    map: Map<string, T>,
    key: string,
  ) {
    const entry = map.get(key);
    if (entry && entry.expiresAt <= this.now) map.delete(key);
    return map.get(key);
  }

  putHash(key: string, fields: Record<string, string>, ttlSeconds: number) {
    this.hashes.set(key, {
      fields: { ...fields },
      expiresAt: this.now + ttlSeconds * 1000,
    });
    return Promise.resolve();
  }

  getHash(key: string) {
    const entry = this.live(this.hashes, key);
    return Promise.resolve(entry ? { ...entry.fields } : null);
  }

  updateHash(key: string, fields: Record<string, string>) {
    const entry = this.live(this.hashes, key);
    if (!entry) return Promise.resolve(false);
    Object.assign(entry.fields, fields);
    return Promise.resolve(true);
  }

  incrementHashField(key: string, field: string) {
    const entry = this.live(this.hashes, key);
    if (!entry) return Promise.resolve(0);
    const next = Number(entry.fields[field] ?? '0') + 1;
    entry.fields[field] = String(next);
    return Promise.resolve(next);
  }

  deleteKey(key: string) {
    const existed =
      !!this.live(this.hashes, key) || !!this.live(this.values, key);
    this.hashes.delete(key);
    this.values.delete(key);
    return Promise.resolve(existed);
  }

  claimCooldown(key: string, ttlSeconds: number) {
    const entry = this.live(this.values, key);
    if (entry)
      return Promise.resolve(
        Math.max(1, Math.ceil((entry.expiresAt - this.now) / 1000)),
      );
    this.values.set(key, {
      value: '1',
      expiresAt: this.now + ttlSeconds * 1000,
    });
    return Promise.resolve(0);
  }

  releaseCooldown(key: string) {
    this.values.delete(key);
    return Promise.resolve();
  }

  putJson(key: string, value: unknown, ttlSeconds: number) {
    this.values.set(key, {
      value: JSON.stringify(value),
      expiresAt: this.now + ttlSeconds * 1000,
    });
    return Promise.resolve();
  }

  getJson<T>(key: string) {
    const entry = this.live(this.values, key);
    return Promise.resolve(entry ? (JSON.parse(entry.value) as T) : null);
  }

  takeJson<T>(key: string) {
    const entry = this.live(this.values, key);
    this.values.delete(key);
    return Promise.resolve(entry ? (JSON.parse(entry.value) as T) : null);
  }

  // Everything stored, to check that no secret is kept in clear
  dump(): string {
    return JSON.stringify({
      hashes: [...this.hashes.entries()],
      values: [...this.values.entries()],
    });
  }
}

export const asSessionService = (store: FakeCodeStore) =>
  store as unknown as SessionService;

// MailService stand-in: keeps every mail; `fail` makes the next sends throw
export class FakeMail {
  readonly sent: { to: string; subject: string; text: string; html: string }[] =
    [];
  fail: Error | null = null;

  send(message: { to: string; subject: string; text: string; html: string }) {
    if (this.fail) return Promise.reject(this.fail);
    this.sent.push(message);
    return Promise.resolve();
  }

  // The 6-digit code of the last mail
  lastCode(): string {
    const match = /\b(\d{6})\b/.exec(
      this.sent[this.sent.length - 1]?.text ?? '',
    );
    if (!match) throw new Error('no code mailed');
    return match[1];
  }
}
