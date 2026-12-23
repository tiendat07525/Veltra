import * as crypto from 'crypto';
import { createClient } from 'redis';
import { ConfigService } from '@nestjs/config';
import { CallStateService } from '../src/call/call-state.service';

/**
 * The shared limit in front of the emotion inference API (30 requests per sliding 60 s) against
 * a real Redis: the Lua script in CallStateService.takeEmotionSlot.
 */
describe('Emotion inference slots (Real Redis E2E)', () => {
  const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  let isRedisAvailable = false;
  let state: CallStateService;
  let probe: ReturnType<typeof createClient>;
  // A throwaway key per test, never the real call:emotion:slots
  let key: string;

  beforeAll(async () => {
    probe = createClient({
      url: REDIS_URL,
      socket: { connectTimeout: 1000, reconnectStrategy: false },
    });
    probe.on('error', () => {});
    try {
      await probe.connect();
      isRedisAvailable = (await probe.ping()) === 'PONG';
    } catch {
      isRedisAvailable = false;
    }
    // Skipped when Redis is missing on a developer machine, never on CI
    if (!isRedisAvailable && process.env.CI) {
      throw new Error(`Redis is not available at ${REDIS_URL}`);
    }
    if (!isRedisAvailable) return;
    state = new CallStateService({
      get: (k: string) => (k === 'REDIS_URL' ? REDIS_URL : undefined),
    } as unknown as ConfigService);
    await state.onModuleInit();
  }, 10000);

  beforeEach(() => {
    key = `e2e:emotion:slots:${crypto.randomUUID()}`;
  });

  afterEach(async () => {
    if (isRedisAvailable) await probe.del(key);
  });

  afterAll(async () => {
    if (!isRedisAvailable) return;
    await state.onModuleDestroy();
    await probe.quit();
  });

  it('takes up to the limit in a window, then refuses', async () => {
    if (!isRedisAvailable) return;
    const now = 1_000_000;
    const taken: boolean[] = [];
    for (let i = 0; i < 4; i++) {
      taken.push(await state.takeEmotionSlot(3, 60_000, now + i, key));
    }
    expect(taken).toEqual([true, true, true, false]);
    expect(await probe.zCard(key)).toBe(3);
  });

  it('the window slides: a slot frees once its request is older than the window', async () => {
    if (!isRedisAvailable) return;
    const t0 = 2_000_000;
    expect(await state.takeEmotionSlot(2, 60_000, t0, key)).toBe(true);
    expect(await state.takeEmotionSlot(2, 60_000, t0 + 30_000, key)).toBe(true);
    expect(await state.takeEmotionSlot(2, 60_000, t0 + 59_999, key)).toBe(
      false,
    );
    // The first one is now exactly a window old
    expect(await state.takeEmotionSlot(2, 60_000, t0 + 60_000, key)).toBe(true);
    expect(await state.takeEmotionSlot(2, 60_000, t0 + 60_001, key)).toBe(
      false,
    );
  });

  it('concurrent takers never exceed the limit', async () => {
    if (!isRedisAvailable) return;
    const now = 3_000_000;
    const results = await Promise.all(
      Array.from({ length: 50 }, () =>
        state.takeEmotionSlot(30, 60_000, now, key),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(30);
  });

  it('the key expires with the window', async () => {
    if (!isRedisAvailable) return;
    await state.takeEmotionSlot(30, 60_000, Date.now(), key);
    const ttl = await probe.pTTL(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });
});
