import {
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient } from 'redis';

type RedisClient = ReturnType<typeof createClient>;

export interface SessionData {
  userId: string;
  sessionId: string;
  refreshTokenHash: string;
  createdAt: string;
  expiresAt: string;
  userAgent?: string;
  ipAddress?: string;
  previousRefreshTokenHash?: string;
  rotatedAt?: string;
}

export type RotationResult = 'rotated' | 'already_rotated' | 'failed';

@Injectable()
export class SessionService implements OnModuleInit, OnModuleDestroy {
  private client!: RedisClient;
  private readonly logger = new Logger(SessionService.name);

  constructor(private configService: ConfigService) {}

  async onModuleInit() {
    const url =
      this.configService.get<string>('REDIS_URL') || 'redis://localhost:6379';
    this.client = createClient({ url });

    this.client.on('error', (err: unknown) =>
      this.logger.error('Redis Client Error', err),
    );

    await this.client.connect();
    this.logger.log('Connected to Redis');
  }

  async onModuleDestroy() {
    //close redis when finished using a connection
    if (this.client) {
      await this.client.quit();
    }
  }

  // ── One-time codes and tokens (two-step codes, email verification, Google sign-up) ──
  // Keys hold hashes of the secrets only; the caller names them (see each service).

  async putHash(
    key: string,
    fields: Record<string, string>,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client
      .multi()
      .del(key)
      .hSet(key, fields)
      .expire(key, ttlSeconds)
      .exec();
  }

  // null when the key does not exist (expired or used)
  async getHash(key: string): Promise<Record<string, string> | null> {
    const fields = await this.client.hGetAll(key);
    return Object.keys(fields).length > 0 ? fields : null;
  }

  // Sets fields only while the key exists (never re-creates an expired one, TTL kept)
  async updateHash(
    key: string,
    fields: Record<string, string>,
  ): Promise<boolean> {
    const updated = (await this.client.eval(
      "if redis.call('EXISTS', KEYS[1]) == 0 then return 0 end redis.call('HSET', KEYS[1], unpack(ARGV)) return 1",
      { keys: [key], arguments: Object.entries(fields).flat() },
    )) as number;
    return updated === 1;
  }

  // +1 on a field while the key exists; 0 when it does not (HINCRBY alone would re-create it)
  async incrementHashField(key: string, field: string): Promise<number> {
    return (await this.client.eval(
      "if redis.call('EXISTS', KEYS[1]) == 1 then return redis.call('HINCRBY', KEYS[1], ARGV[1], 1) else return 0 end",
      { keys: [key], arguments: [field] },
    )) as number;
  }

  // true only for the caller that actually removed it (single use)
  async deleteKey(key: string): Promise<boolean> {
    return (await this.client.del(key)) === 1;
  }

  // 0 = claimed now (nothing sent recently); otherwise the seconds left to wait
  async claimCooldown(key: string, ttlSeconds: number): Promise<number> {
    const set = await this.client.set(key, '1', { NX: true, EX: ttlSeconds });
    if (set === 'OK') return 0;
    return Math.max(1, await this.client.ttl(key));
  }

  async releaseCooldown(key: string): Promise<void> {
    await this.client.del(key);
  }

  async putJson(
    key: string,
    value: unknown,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client.set(key, JSON.stringify(value), { EX: ttlSeconds });
  }

  async getJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.get(key);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  // Read and delete in one step: only one caller gets the value
  async takeJson<T>(key: string): Promise<T | null> {
    const raw = await this.client.getDel(key);
    return raw ? (JSON.parse(raw) as T) : null;
  }

  // ── Wrong attempts per account (AttemptLimitService): counter with a fixed window ──

  // 0 = attempt counted on every limit; otherwise nothing is counted and the result is the
  // time (ms) until the last reached limit reopens
  async takeAttempt(
    limits: { key: string; max: number; windowSeconds: number }[],
  ): Promise<number> {
    const luaScript = `
      local wait = 0
      for i = 1, #KEYS do
        local count = tonumber(redis.call('GET', KEYS[i]) or '0')
        if count >= tonumber(ARGV[2 * i - 1]) then
          local pttl = redis.call('PTTL', KEYS[i])
          if pttl < 0 then
            pttl = tonumber(ARGV[2 * i])
            redis.call('PEXPIRE', KEYS[i], pttl)
          end
          wait = math.max(wait, pttl, 1)
        end
      end
      if wait > 0 then return wait end
      for i = 1, #KEYS do
        if redis.call('INCR', KEYS[i]) == 1 then
          redis.call('PEXPIRE', KEYS[i], tonumber(ARGV[2 * i]))
        end
      end
      return 0
    `;
    const wait = await this.client.eval(luaScript, {
      keys: limits.map((l) => l.key),
      arguments: limits.flatMap((l) => [
        l.max.toString(),
        (l.windowSeconds * 1000).toString(),
      ]),
    });
    return Number(wait);
  }

  // The attempt was not a wrong one. Never below 0, never re-creates an expired counter
  async giveBackAttempt(limits: { key: string }[]): Promise<void> {
    const luaScript = `
      for i = 1, #KEYS do
        local count = tonumber(redis.call('GET', KEYS[i]) or '0')
        if count > 0 then redis.call('DECR', KEYS[i]) end
      end
      return 0
    `;
    await this.client.eval(luaScript, { keys: limits.map((l) => l.key) });
  }

  async clearAttempts(key: string): Promise<void> {
    await this.client.del(key);
  }

  // Health check: throws when Redis does not answer (the caller applies a timeout)
  async ping(): Promise<void> {
    if (!this.client?.isOpen) throw new Error('Redis client is not open');
    await this.client.ping();
  }

  async createSession(
    userId: string,
    sessionId: string,
    data: SessionData,
    ttlSeconds: number,
  ): Promise<void> {
    const key = `session:${userId}:${sessionId}`;
    await this.client.set(key, JSON.stringify(data), { EX: ttlSeconds });
  }

  async getSession(
    userId: string,
    sessionId: string,
  ): Promise<SessionData | null> {
    const key = `session:${userId}:${sessionId}`;
    const data = await this.client.get(key);
    if (!data) return null;
    return JSON.parse(data) as SessionData;
  }

  async revokeSession(userId: string, sessionId: string): Promise<void> {
    const key = `session:${userId}:${sessionId}`;
    await this.client.del(key);
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    // SCAN walks the keyspace in batches; KEYS blocks Redis while it scans everything
    const keys: string[] = [];
    for await (const batch of this.client.scanIterator({
      MATCH: `session:${userId}:*`,
      COUNT: 100,
    })) {
      keys.push(...batch);
    }
    if (keys.length > 0) {
      await this.client.del(keys);
    }
  }

  async rotateSessionToken(
    userId: string,
    sessionId: string,
    oldHash: string,
    newHash: string,
    ttlSeconds: number,
    rotatedAt: string,
  ): Promise<RotationResult> {
    const key = `session:${userId}:${sessionId}`;

    // Lua script for atomic rotation (1 = rotated, 2 = already rotated, 0 = no match)
    const luaScript = `
      local data = redis.call('GET', KEYS[1])
      if not data then
        return 0
      end
      local session = cjson.decode(data)
      if session.refreshTokenHash == ARGV[1] then
        session.previousRefreshTokenHash = session.refreshTokenHash
        session.rotatedAt = ARGV[4]
        session.refreshTokenHash = ARGV[2]
        redis.call('SETEX', KEYS[1], tonumber(ARGV[3]), cjson.encode(session))
        return 1
      elseif session.previousRefreshTokenHash == ARGV[1] then
        -- A concurrent request already rotated this token: do not rotate again
        return 2
      else
        return 0
      end
    `;

    try {
      const result = await this.client.eval(luaScript, {
        keys: [key],
        arguments: [oldHash, newHash, ttlSeconds.toString(), rotatedAt],
      });
      if (result === 1) return 'rotated';
      if (result === 2) return 'already_rotated';
      return 'failed';
    } catch (err) {
      this.logger.error('Error executing lua script for rotation', err);
      return 'failed';
    }
  }
}
