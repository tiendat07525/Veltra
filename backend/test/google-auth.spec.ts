import {
  BadRequestException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { AuthService } from '../src/auth/auth.service';
import {
  GOOGLE_ACCOUNT_TAKEN,
  GOOGLE_EMAIL_LINKED_ELSEWHERE,
  GOOGLE_EMAIL_TAKEN,
  GOOGLE_EMAIL_UNVERIFIED_ACCOUNT,
  GOOGLE_SIGNUP_TTL_SECONDS,
  GoogleAuthService,
} from '../src/auth/google/google-auth.service';
import {
  GoogleIdTokenService,
  GoogleIdentity,
} from '../src/auth/google/google-id-token.service';
import { GoogleRegisterDto } from '../src/auth/google/dto/google.dto';
import { UserDocument } from '../src/users/schemas/user.schema';
import { RealtimeService } from '../src/realtime/realtime.service';
import { FakeUserModel } from './helpers/fake-user-model';
import { fakeAttemptLimit } from './helpers/attempt-limit';
import { FakeCodeStore, asSessionService } from './helpers/fake-code-store';

const PASSWORD = 'pass-1234';
const GOOGLE: GoogleIdentity = {
  sub: 'g-1',
  email: 'alice@gmail.com',
  name: 'Alice Nguyễn',
};

describe('GoogleAuthService', () => {
  let model: FakeUserModel;
  let store: FakeCodeStore;
  let identity: GoogleIdentity;
  let service: GoogleAuthService;
  let passwordHash: string;
  const finishLogin = jest.fn();
  const realtime = { emitToUser: jest.fn() };

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(PASSWORD, 4);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    model = new FakeUserModel();
    store = new FakeCodeStore();
    identity = { ...GOOGLE };
    finishLogin.mockImplementation((user: { _id: unknown }) =>
      Promise.resolve({
        accessToken: 'access',
        refreshTokenString: 'r',
        user: String(user._id),
      }),
    );
    service = new GoogleAuthService(
      model as unknown as Model<UserDocument>,
      {
        verify: jest.fn(() => Promise.resolve(identity)),
      } as unknown as GoogleIdTokenService,
      { finishLogin } as unknown as AuthService,
      asSessionService(store),
      fakeAttemptLimit(),
      realtime as unknown as RealtimeService,
    );
  });

  const addUser = (fields: Record<string, unknown>) => {
    const _id = new Types.ObjectId();
    model.add({ _id, username: 'bob', email: 'bob@example.test', ...fields });
    return _id;
  };

  describe('login', () => {
    it('a linked account signs in through finishLogin (2FA applies there)', async () => {
      const _id = addUser({ googleId: 'g-1', email: 'other@example.test' });
      const result = await service.login('cred', 'ua', '1.2.3.4');
      expect(finishLogin).toHaveBeenCalledWith(
        expect.objectContaining({ _id }),
        'ua',
        '1.2.3.4',
      );
      expect(result).toMatchObject({ accessToken: 'access' });
    });

    describe('an email that already has an account', () => {
      const VERIFIED = new Date('2026-12-01T00:00:00Z');
      const expectNothingLinked = () => {
        expect(finishLogin).not.toHaveBeenCalled();
        expect(store.values.size).toBe(0);
        expect(model.docs[0].googleId).toBeUndefined();
        expect(realtime.emitToUser).not.toHaveBeenCalled();
      };

      it('verified + Gmail → linked, then signs in through finishLogin (2FA applies there)', async () => {
        const _id = addUser({
          email: 'alice@gmail.com',
          password: passwordHash,
          emailVerifiedAt: VERIFIED,
          phone: '0901',
        });
        const result = await service.login('cred', 'ua', '1.2.3.4');
        expect(model.get(_id)?.googleId).toBe('g-1');
        expect(model.get(_id)?.password).toBe(passwordHash);
        expect(finishLogin).toHaveBeenCalledWith(
          {
            _id,
            username: 'bob',
            email: 'alice@gmail.com',
            phone: '0901',
          },
          'ua',
          '1.2.3.4',
        );
        expect(result).toMatchObject({ accessToken: 'access' });
        expect(store.values.size).toBe(0);
        // The user's own tabs re-read googleLinked
        expect(realtime.emitToUser).toHaveBeenCalledWith(
          String(_id),
          'user:updated',
          expect.anything(),
        );
      });

      it('the next sign-in finds the link by googleId', async () => {
        const _id = addUser({
          email: 'alice@gmail.com',
          emailVerifiedAt: VERIFIED,
        });
        await service.login('cred');
        identity = { ...GOOGLE, email: 'renamed@gmail.com' };
        await service.login('cred');
        expect(finishLogin).toHaveBeenLastCalledWith(
          expect.objectContaining({ _id }),
          undefined,
          undefined,
        );
      });

      it.each([
        ['googlemail.com', 'alice@googlemail.com', undefined],
        ['a Workspace domain (hd)', 'alice@school.edu.vn', 'school.edu.vn'],
      ])('%s is also authoritative', async (_label, email, hd) => {
        identity = { ...GOOGLE, email, hd };
        const _id = addUser({ email, emailVerifiedAt: VERIFIED });
        await service.login('cred');
        expect(model.get(_id)?.googleId).toBe('g-1');
        expect(finishLogin).toHaveBeenCalled();
      });

      it.each([
        ['an outside address without hd', 'alice@yahoo.com', undefined],
        ['hd of another domain', 'alice@yahoo.com', 'school.edu.vn'],
      ])(
        'Google is not the authority (%s) → 409, link in the settings',
        async (_label, email, hd) => {
          identity = { ...GOOGLE, email, hd };
          addUser({ email, emailVerifiedAt: VERIFIED });
          await expect(service.login('cred')).rejects.toThrow(
            new ConflictException(GOOGLE_EMAIL_TAKEN),
          );
          expectNothingLinked();
        },
      );

      it('the Veltra account has not verified the email (possible pre-hijack) → 409', async () => {
        addUser({ email: 'alice@gmail.com', password: passwordHash });
        await expect(service.login('cred')).rejects.toThrow(
          new ConflictException(GOOGLE_EMAIL_UNVERIFIED_ACCOUNT),
        );
        expectNothingLinked();
        expect(model.docs[0].password).toBe(passwordHash);
      });

      it('already linked to another Google account → 409, the link is kept', async () => {
        addUser({
          email: 'alice@gmail.com',
          emailVerifiedAt: VERIFIED,
          googleId: 'g-other',
        });
        await expect(service.login('cred')).rejects.toThrow(
          new ConflictException(GOOGLE_EMAIL_LINKED_ELSEWHERE),
        );
        expect(model.docs[0].googleId).toBe('g-other');
        expect(finishLogin).not.toHaveBeenCalled();
      });

      it('another Google account linked meanwhile → 409', async () => {
        const _id = addUser({
          email: 'alice@gmail.com',
          emailVerifiedAt: VERIFIED,
        });
        const updateOne = model.updateOne.bind(model);
        jest.spyOn(model, 'updateOne').mockImplementationOnce((f, u) => {
          model.get(_id)!.googleId = 'g-other';
          return updateOne(f, u);
        });
        await expect(service.login('cred')).rejects.toThrow(
          new ConflictException(GOOGLE_EMAIL_LINKED_ELSEWHERE),
        );
        expect(model.get(_id)?.googleId).toBe('g-other');
        expect(finishLogin).not.toHaveBeenCalled();
      });

      it('a concurrent sign-in with the same Google account linked it first → signs in', async () => {
        const _id = addUser({
          email: 'alice@gmail.com',
          emailVerifiedAt: VERIFIED,
        });
        const updateOne = model.updateOne.bind(model);
        jest.spyOn(model, 'updateOne').mockImplementationOnce((f, u) => {
          model.get(_id)!.googleId = 'g-1';
          return updateOne(f, u);
        });
        await service.login('cred');
        expect(finishLogin).toHaveBeenCalledWith(
          expect.objectContaining({ _id }),
          undefined,
          undefined,
        );
      });

      it('the Google account linked to another Veltra account meanwhile (duplicate key) → 409', async () => {
        addUser({ email: 'alice@gmail.com', emailVerifiedAt: VERIFIED });
        jest
          .spyOn(model, 'updateOne')
          .mockRejectedValueOnce(
            Object.assign(new Error('E11000'), { code: 11000 }),
          );
        await expect(service.login('cred')).rejects.toThrow(
          new ConflictException(GOOGLE_ACCOUNT_TAKEN),
        );
        expect(finishLogin).not.toHaveBeenCalled();
      });
    });

    it('a new email → asks for a username; the token is kept hashed for 10 minutes', async () => {
      const result = await service.login('cred');
      expect(result).toMatchObject({
        googleSignupRequired: true,
        email: 'alice@gmail.com',
        suggestedUsername: 'alice',
      });
      const token = (result as { signupToken: string }).signupToken;
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect(store.dump()).not.toContain(token);
      expect(finishLogin).not.toHaveBeenCalled();

      store.now += GOOGLE_SIGNUP_TTL_SECONDS * 1000;
      await expect(service.register(token, 'alice')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    const suggestion = async (email: string) => {
      identity = { sub: 'g-2', email };
      const result = (await service.login('cred')) as {
        suggestedUsername: string;
      };
      return result.suggestedUsername;
    };

    it('suggests the email name, cleaned to the username rules', async () => {
      expect(await suggestion('a.b-c@gmail.com')).toBe('abc');
      expect(await suggestion('x@gmail.com')).toBe('userx');
    });

    it('adds a number when the name is taken', async () => {
      addUser({ username: 'bob', email: 'b2@example.test' });
      expect(await suggestion('bob@gmail.com')).toMatch(/^bob\d{3,4}$/);
    });
  });

  describe('register', () => {
    const start = async () =>
      ((await service.login('cred')) as { signupToken: string }).signupToken;

    it('creates a passwordless, verified account linked to Google, then signs in', async () => {
      const token = await start();
      await service.register(token, 'Alice_01', 'ua', '1.2.3.4');
      expect(model.docs).toHaveLength(1);
      const doc = model.docs[0];
      expect(doc).toMatchObject({
        username: 'alice_01',
        email: 'alice@gmail.com',
        googleId: 'g-1',
        displayName: 'Alice Nguyễn',
      });
      expect(doc.password).toBeUndefined();
      expect(doc.emailVerifiedAt).toBeInstanceOf(Date);
      expect(finishLogin).toHaveBeenCalledWith(
        expect.objectContaining({ _id: doc._id }),
        'ua',
        '1.2.3.4',
      );
      // Single use
      await expect(service.register(token, 'alice_02')).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('a taken username → 409, the token is kept for another try', async () => {
      addUser({ username: 'alice', email: 'x@example.test' });
      const token = await start();
      await expect(service.register(token, 'ALICE')).rejects.toThrow(
        new ConflictException('Tên đăng nhập đã được sử dụng'),
      );
      await service.register(token, 'alice2');
      expect(model.docs.find((d) => d.googleId === 'g-1')?.username).toBe(
        'alice2',
      );
    });

    it('the email or Google account taken meanwhile → 409', async () => {
      const token = await start();
      addUser({ username: 'carol', email: 'alice@gmail.com' });
      await expect(service.register(token, 'alice')).rejects.toThrow(
        new ConflictException(GOOGLE_EMAIL_TAKEN),
      );
      const token2 = await (async () => {
        model.docs.length = 0;
        return start();
      })();
      addUser({ username: 'dave', email: 'd@example.test', googleId: 'g-1' });
      await expect(service.register(token2, 'alice')).rejects.toThrow(
        new ConflictException(GOOGLE_ACCOUNT_TAKEN),
      );
      expect(finishLogin).not.toHaveBeenCalled();
    });

    it('a concurrent duplicate key → 409', async () => {
      const token = await start();
      jest
        .spyOn(model, 'create')
        .mockRejectedValueOnce(
          Object.assign(new Error('E11000'), { code: 11000 }),
        );
      await expect(service.register(token, 'alice')).rejects.toThrow(
        ConflictException,
      );
    });

    it.each(['', 'z'.repeat(64), 'not-hex'])(
      'a malformed / unknown token %p → 401',
      async (token) => {
        await expect(service.register(token, 'alice')).rejects.toThrow(
          UnauthorizedException,
        );
      },
    );

    it('a long Google name is cut to 50 characters; no name → no displayName', async () => {
      identity = { ...GOOGLE, name: 'n'.repeat(80) };
      await service.register(await start(), 'alice');
      expect(model.docs[0].displayName).toBe('n'.repeat(50));
      model.docs.length = 0;
      identity = { sub: 'g-9', email: 'z@gmail.com', name: '   ' };
      await service.register(await start(), 'zed');
      expect(model.docs[0].displayName).toBeUndefined();
    });

    it('the DTO checks the username rules', async () => {
      const errors = await validate(
        plainToInstance(GoogleRegisterDto, {
          signupToken: 'a'.repeat(64),
          username: 'a b',
        }),
      );
      expect(errors.map((e) => e.property)).toContain('username');
    });
  });

  describe('link / unlink (settings)', () => {
    it('links with the right password; same email marks it verified', async () => {
      const _id = addUser({ email: 'alice@gmail.com', password: passwordHash });
      await expect(
        service.link(String(_id), 'cred', PASSWORD),
      ).resolves.toMatchObject({ googleLinked: true });
      expect(model.get(_id)).toMatchObject({ googleId: 'g-1' });
      expect(model.get(_id)?.emailVerifiedAt).toBeInstanceOf(Date);
      // Own tabs only, public fields only
      expect(realtime.emitToUser).toHaveBeenCalledTimes(1);
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        String(_id),
        'user:updated',
        {
          user: {
            _id: String(_id),
            username: 'bob',
            displayName: undefined,
            avatarUrl: undefined,
          },
        },
      );
    });

    it('another email: linked, the email stays unverified', async () => {
      const _id = addUser({ password: passwordHash });
      await service.link(String(_id), 'cred', PASSWORD);
      expect(model.get(_id)?.googleId).toBe('g-1');
      expect(model.get(_id)?.emailVerifiedAt).toBeUndefined();
    });

    it('a wrong password → 400 and Google is not asked', async () => {
      const _id = addUser({ password: passwordHash });
      await expect(service.link(String(_id), 'cred', 'wrong')).rejects.toThrow(
        new BadRequestException('Mật khẩu hiện tại không đúng'),
      );
      expect(model.get(_id)?.googleId).toBeUndefined();
      expect(realtime.emitToUser).not.toHaveBeenCalled();
    });

    it('a Google account linked elsewhere → 409', async () => {
      addUser({ username: 'eve', email: 'e@example.test', googleId: 'g-1' });
      const _id = addUser({ password: passwordHash });
      await expect(service.link(String(_id), 'cred', PASSWORD)).rejects.toThrow(
        new ConflictException(GOOGLE_ACCOUNT_TAKEN),
      );
    });

    it('already linked → 400', async () => {
      const _id = addUser({ password: passwordHash, googleId: 'g-0' });
      await expect(service.link(String(_id), 'cred', PASSWORD)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('unlinks with the password', async () => {
      const _id = addUser({ password: passwordHash, googleId: 'g-1' });
      await expect(
        service.unlink(String(_id), PASSWORD),
      ).resolves.toMatchObject({ googleLinked: false });
      expect(model.get(_id)?.googleId).toBeUndefined();
      expect(realtime.emitToUser).toHaveBeenCalledWith(
        String(_id),
        'user:updated',
        expect.anything(),
      );
    });

    it('a Google-only account cannot unlink before setting a password', async () => {
      const _id = addUser({ googleId: 'g-1' });
      await expect(service.unlink(String(_id), 'anything')).rejects.toThrow(
        new BadRequestException(
          'Hãy đặt mật khẩu trước khi hủy liên kết Google',
        ),
      );
      expect(model.get(_id)?.googleId).toBe('g-1');
    });

    it('rejects an invalid user id', async () => {
      await expect(service.unlink('nope', PASSWORD)).rejects.toThrow(
        BadRequestException,
      );
    });
  });
});
