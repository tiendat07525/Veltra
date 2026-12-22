import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { ConfigService } from '@nestjs/config';
import { Connection, Model } from 'mongoose';
import { AttemptLimitService } from '../src/auth/attempt-limit.service';
import { EmailVerificationService } from '../src/auth/email-verification.service';
import { SessionService } from '../src/auth/session.service';
import { TwoFactorService } from '../src/auth/two-factor/two-factor.service';
import { MailService } from '../src/mail/mail.service';
import { RealtimeService } from '../src/realtime/realtime.service';
import {
  User,
  UserDocument,
  UserSchema,
} from '../src/users/schemas/user.schema';
import { FakeMail } from './helpers/fake-code-store';
import { connectTestDatabase } from './helpers/mongo-e2e';

const PASSWORD = 'pass-1234';

/**
 * Email codes, verification links and Google accounts against a real Redis (the Lua helpers,
 * SET NX cooldowns, GETDEL) and a real replica set (the googleId partial unique index, the
 * legacy `twoFactor.enabled` query, an account without a password).
 */
describe('Auth codes (Real Redis + MongoDB replica set)', () => {
  const REDIS_URL = process.env.REDIS_URL || 'redis://127.0.0.1:6379';
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let session: SessionService;
  let twoFactor: TwoFactorService;
  let verification: EmailVerificationService;
  let mail: FakeMail;
  let passwordHash: string;
  const prefix = `e2e-auth-${crypto.randomUUID()}`;

  beforeAll(async () => {
    connection = await connectTestDatabase('test_veltra_auth_codes');
    userModel = connection.model<UserDocument>(User.name, UserSchema);
    await userModel.init();
    session = new SessionService({
      get: (key: string) => (key === 'REDIS_URL' ? REDIS_URL : undefined),
    } as unknown as ConfigService);
    await session.onModuleInit();
    passwordHash = await bcrypt.hash(PASSWORD, 4);
  }, 30000);

  afterAll(async () => {
    await session?.onModuleDestroy();
    if (!connection) return;
    await connection.dropDatabase();
    await connection.close();
  }, 30000);

  beforeEach(() => {
    mail = new FakeMail();
    twoFactor = new TwoFactorService(
      userModel,
      session,
      new AttemptLimitService(session),
      mail as unknown as MailService,
    );
    verification = new EmailVerificationService(
      userModel,
      session,
      mail as unknown as MailService,
      { get: () => undefined } as unknown as ConfigService,
      { emitToUser: jest.fn() } as unknown as RealtimeService,
    );
  });

  const newUser = async (fields: Record<string, unknown> = {}) => {
    const n = crypto.randomInt(1e9);
    const user = await userModel.create({
      username: `u${n}`,
      email: `u${n}@example.test`,
      password: passwordHash,
      ...fields,
    });
    return {
      _id: user._id,
      id: user._id.toString(),
      username: user.username,
      email: user.email,
    };
  };

  describe('SessionService helpers', () => {
    const key = (name: string) => `${prefix}:${name}`;

    it('updateHash / incrementHashField never re-create a missing key and keep the TTL', async () => {
      expect(await session.updateHash(key('none'), { a: '1' })).toBe(false);
      expect(await session.incrementHashField(key('none'), 'n')).toBe(0);
      expect(await session.getHash(key('none'))).toBeNull();

      await session.putHash(key('h'), { a: '1', n: '0' }, 60);
      expect(await session.updateHash(key('h'), { a: '2', b: '3' })).toBe(true);
      expect(await session.incrementHashField(key('h'), 'n')).toBe(1);
      expect(await session.getHash(key('h'))).toEqual({
        a: '2',
        b: '3',
        n: '1',
      });
      expect(await session.deleteKey(key('h'))).toBe(true);
      expect(await session.deleteKey(key('h'))).toBe(false);
    });

    it('putHash replaces the previous fields', async () => {
      await session.putHash(key('r'), { a: '1', old: 'x' }, 60);
      await session.putHash(key('r'), { a: '2' }, 60);
      expect(await session.getHash(key('r'))).toEqual({ a: '2' });
      await session.deleteKey(key('r'));
    });

    it('claimCooldown: one winner among concurrent claims, the rest get the wait', async () => {
      const results = await Promise.all(
        Array.from({ length: 10 }, () => session.claimCooldown(key('cd'), 60)),
      );
      expect(results.filter((r) => r === 0)).toHaveLength(1);
      expect(results.filter((r) => r > 0 && r <= 60)).toHaveLength(9);
      await session.releaseCooldown(key('cd'));
      expect(await session.claimCooldown(key('cd'), 60)).toBe(0);
      await session.releaseCooldown(key('cd'));
    });

    it('takeJson: only one of concurrent readers gets the value', async () => {
      await session.putJson(key('j'), { v: 1 }, 60);
      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          session.takeJson<{ v: number }>(key('j')),
        ),
      );
      expect(results.filter((r) => r?.v === 1)).toHaveLength(1);
      expect(await session.getJson(key('j'))).toBeNull();
    });
  });

  describe('two-step login by email', () => {
    it('turn on, sign in with the mailed code, single use', async () => {
      const user = await newUser();
      await twoFactor.sendSettingsCode(user.id, 'enable', PASSWORD);
      await twoFactor.enable(user.id, mail.lastCode());
      expect(await twoFactor.isEnabled(user._id)).toBe(true);
      const stored = await userModel
        .findById(user._id)
        .select('+twoFactorEnabledAt')
        .lean();
      expect(stored?.twoFactorEnabledAt).toBeInstanceOf(Date);

      const { challengeToken } = await twoFactor.createLoginChallenge(user);
      const code = mail.lastCode();
      // Concurrent submits of the right code: exactly one signs in
      const results = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          twoFactor.completeLoginChallenge(challengeToken, code),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        (
          results.find(
            (r) => r.status === 'fulfilled',
          ) as PromiseFulfilledResult<string>
        ).value,
      ).toBe(user.id);
    });

    it('a resend replaces the code; the old one stops working', async () => {
      const user = await newUser({ twoFactorEnabledAt: new Date() });
      const { challengeToken } = await twoFactor.createLoginChallenge(user);
      const first = mail.lastCode();
      // Skip the 60 s wait: drop the cooldown key of this challenge
      const tokenHash = crypto
        .createHash('sha256')
        .update(challengeToken)
        .digest('hex');
      await session.releaseCooldown(`2fa:challenge-cooldown:${tokenHash}`);
      await twoFactor.resendLoginCode(challengeToken);
      const second = mail.lastCode();
      if (first !== second) {
        await expect(
          twoFactor.completeLoginChallenge(challengeToken, first),
        ).rejects.toThrow();
      }
      await expect(
        twoFactor.completeLoginChallenge(challengeToken, second),
      ).resolves.toBe(user.id);
    });

    it('an account with the legacy TOTP flag counts as on (until the runbook converts it)', async () => {
      const user = await newUser();
      await userModel.collection.updateOne(
        { _id: user._id },
        { $set: { twoFactor: { enabled: true, secret: 'old' } } },
      );
      expect(await twoFactor.isEnabled(user._id)).toBe(true);
      await twoFactor.sendSettingsCode(user.id, 'disable', PASSWORD);
      await twoFactor.disable(user.id, mail.lastCode());
      const raw = await userModel.collection.findOne({ _id: user._id });
      expect(raw?.twoFactor).toBeUndefined();
      expect(await twoFactor.isEnabled(user._id)).toBe(false);
    });
  });

  describe('email verification link', () => {
    it('verifies once, through Redis and the database', async () => {
      const user = await newUser();
      await verification.send(user.id);
      const token = /#token=([0-9a-f]{64})/.exec(mail.sent[0].text)![1];
      await verification.verify(token);
      const stored = await userModel.findById(user._id).lean();
      expect(stored?.emailVerifiedAt).toBeInstanceOf(Date);
      await expect(verification.verify(token)).rejects.toThrow();
    });
  });

  describe('Google accounts in MongoDB', () => {
    it('an account without a password can be stored', async () => {
      const user = await newUser({
        password: undefined,
        googleId: `g-${crypto.randomUUID()}`,
      });
      const stored = await userModel
        .findById(user._id)
        .select('+password +googleId')
        .lean();
      expect(stored?.password).toBeUndefined();
      expect(stored?.googleId).toMatch(/^g-/);
    });

    it('googleId is unique, and many accounts may have none', async () => {
      const googleId = `g-${crypto.randomUUID()}`;
      await newUser({ googleId });
      await expect(newUser({ googleId })).rejects.toMatchObject({
        code: 11000,
      });
      await newUser();
      await newUser();
      const indexes = await userModel.collection.indexes();
      expect(indexes.find((i) => i.key.googleId)).toMatchObject({
        unique: true,
        partialFilterExpression: { googleId: { $type: 'string' } },
      });
    });
  });
});
