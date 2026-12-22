import {
  BadRequestException,
  HttpException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CODE_MAX_ATTEMPTS,
  CODE_TTL_SECONDS,
  MAX_SENDS,
  RESEND_COOLDOWN_SECONDS,
  TwoFactorService,
} from '../src/auth/two-factor/two-factor.service';
import { UserDocument } from '../src/users/schemas/user.schema';
import { MailService } from '../src/mail/mail.service';
import {
  LoginTwoFactorDto,
  SendTwoFactorCodeDto,
} from '../src/auth/two-factor/dto/two-factor.dto';
import { FakeUserModel } from './helpers/fake-user-model';
import { fakeAttemptLimit } from './helpers/attempt-limit';
import {
  FakeCodeStore,
  FakeMail,
  asSessionService,
} from './helpers/fake-code-store';

const PASSWORD = 'pass-1234';

describe('TwoFactorService (email code)', () => {
  let model: FakeUserModel;
  let store: FakeCodeStore;
  let mail: FakeMail;
  let service: TwoFactorService;
  let passwordHash: string;
  const userId = new Types.ObjectId();
  const id = userId.toString();

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(PASSWORD, 4);
  });

  const build = () => {
    service = new TwoFactorService(
      model as unknown as Model<UserDocument>,
      asSessionService(store),
      fakeAttemptLimit(),
      mail as unknown as MailService,
    );
  };

  beforeEach(() => {
    model = new FakeUserModel();
    model.add({
      _id: userId,
      username: 'alice',
      email: 'alice@example.test',
      password: passwordHash,
    });
    store = new FakeCodeStore();
    mail = new FakeMail();
    build();
  });

  const turnOn = async () => {
    await service.sendSettingsCode(id, 'enable', PASSWORD);
    await service.enable(id, mail.lastCode());
    store.now += RESEND_COOLDOWN_SECONDS * 1000;
  };

  describe('status / isEnabled', () => {
    it('off by default; the email is masked', async () => {
      expect(await service.status(id)).toEqual({
        enabled: false,
        enabledAt: null,
        email: 'a***@example.test',
      });
      expect(await service.isEnabled(id)).toBe(false);
    });

    it('a user of the removed TOTP 2FA still counts as on (until the runbook converts it)', async () => {
      model.get(id)!.twoFactor = {
        enabled: true,
        enabledAt: new Date('2026-12-01T00:00:00Z'),
      };
      expect(await service.isEnabled(id)).toBe(true);
      expect(await service.status(id)).toMatchObject({
        enabled: true,
        enabledAt: new Date('2026-12-01T00:00:00Z'),
      });
    });
  });

  describe('turning it on', () => {
    it('password → code by mail → on; the email counts as verified, legacy data removed', async () => {
      model.get(id)!.twoFactor = { enabled: false, backupCodes: [] };
      const sent = await service.sendSettingsCode(id, 'enable', PASSWORD);
      expect(sent).toEqual({
        message: 'Đã gửi mã tới a***@example.test',
        email: 'a***@example.test',
        resendAfter: RESEND_COOLDOWN_SECONDS,
      });
      expect(mail.sent).toHaveLength(1);
      expect(mail.sent[0].to).toBe('alice@example.test');
      expect(mail.sent[0].subject).toContain('bật xác thực 2 bước');

      const result = await service.enable(id, ` ${mail.lastCode()} `);
      expect(result.enabled).toBe(true);
      const doc = model.get(id)!;
      expect(doc.twoFactorEnabledAt).toBeInstanceOf(Date);
      expect(doc.emailVerifiedAt).toBeInstanceOf(Date);
      expect(doc.twoFactor).toBeUndefined();
      expect(await service.isEnabled(id)).toBe(true);
    });

    it('keeps an earlier verification time', async () => {
      const verifiedAt = new Date('2026-01-01T00:00:00Z');
      model.get(id)!.emailVerifiedAt = verifiedAt;
      await turnOn();
      expect(model.get(id)!.emailVerifiedAt).toEqual(verifiedAt);
    });

    it('the code is stored hashed only, and works once', async () => {
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      const code = mail.lastCode();
      expect(store.dump()).not.toContain(code);
      await service.enable(id, code);
      await service.disable(id, code).catch(() => undefined);
      expect(await service.isEnabled(id)).toBe(true);
    });

    it('needs the current password when the account has one', async () => {
      await expect(service.sendSettingsCode(id, 'enable')).rejects.toThrow(
        new BadRequestException('Cần mật khẩu hiện tại'),
      );
      await expect(
        service.sendSettingsCode(id, 'enable', 'wrong-pass'),
      ).rejects.toThrow(
        new BadRequestException('Mật khẩu hiện tại không đúng'),
      );
      expect(mail.sent).toHaveLength(0);
    });

    it('an account made with Google (no password) only needs the mailed code', async () => {
      delete model.get(id)!.password;
      await service.sendSettingsCode(id, 'enable');
      await service.enable(id, mail.lastCode());
      expect(await service.isEnabled(id)).toBe(true);
    });

    it('wrong code → 400; the 5th wrong try drops the code', async () => {
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      const code = mail.lastCode();
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 0; i < CODE_MAX_ATTEMPTS; i++) {
        await expect(service.enable(id, wrong)).rejects.toThrow(
          new BadRequestException('Mã xác thực không đúng hoặc đã hết hạn'),
        );
      }
      // The code is gone, and the account's limit now answers 429 too
      expect(store.hashes.size).toBe(0);
      await expect(service.enable(id, code)).rejects.toMatchObject({
        status: 429,
      });
      expect(await service.isEnabled(id)).toBe(false);
    });

    it('a code expires after 10 minutes', async () => {
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      store.now += CODE_TTL_SECONDS * 1000;
      await expect(service.enable(id, mail.lastCode())).rejects.toThrow(
        BadRequestException,
      );
    });

    it('a code for one purpose does not work for another', async () => {
      await service.sendSettingsCode(id, 'password', PASSWORD);
      await expect(service.enable(id, mail.lastCode())).rejects.toThrow(
        BadRequestException,
      );
      expect(
        await service.verifySettingsCode(id, 'password', mail.lastCode()),
      ).toBe(true);
    });

    it('one mail a minute per purpose: 429 with the seconds left', async () => {
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      store.now += 20_000;
      const err = await service
        .sendSettingsCode(id, 'enable', PASSWORD)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(429);
      expect((err as HttpException).message).toBe(
        'Vui lòng đợi 40 giây rồi gửi lại mã',
      );
      store.now += 40_000;
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      expect(mail.sent).toHaveLength(2);
    });

    it('a mail that cannot be sent: 503, nothing pending, the user may retry at once', async () => {
      mail.fail = new ServiceUnavailableException(
        'Không gửi được email, hãy thử lại sau',
      );
      await expect(
        service.sendSettingsCode(id, 'enable', PASSWORD),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(store.hashes.size).toBe(0);
      mail.fail = null;
      await service.sendSettingsCode(id, 'enable', PASSWORD);
      expect(mail.sent).toHaveLength(1);
    });

    it('already on → no code for "enable"; off → no code for "disable"', async () => {
      await expect(
        service.sendSettingsCode(id, 'disable', PASSWORD),
      ).rejects.toThrow(new BadRequestException('Xác thực 2 bước chưa bật'));
      await turnOn();
      await expect(
        service.sendSettingsCode(id, 'enable', PASSWORD),
      ).rejects.toThrow(new BadRequestException('Xác thực 2 bước đang bật'));
    });
  });

  describe('turning it off', () => {
    it('code → off; legacy data removed too', async () => {
      await turnOn();
      model.get(id)!.twoFactor = { enabled: true };
      await service.sendSettingsCode(id, 'disable', PASSWORD);
      expect(await service.disable(id, mail.lastCode())).toEqual({
        message: 'Đã tắt xác thực 2 bước',
      });
      expect(model.get(id)!.twoFactorEnabledAt).toBeUndefined();
      expect(model.get(id)!.twoFactor).toBeUndefined();
      expect(await service.isEnabled(id)).toBe(false);
    });
  });

  describe('two-step login', () => {
    const user = () => ({
      _id: userId,
      username: 'alice',
      email: 'alice@example.test',
    });

    it('mails a code; the right one gives the user id once', async () => {
      const challenge = await service.createLoginChallenge(user());
      expect(challenge).toEqual({
        challengeToken: expect.stringMatching(/^[0-9a-f]{64}$/),
        email: 'a***@example.test',
        resendAfter: RESEND_COOLDOWN_SECONDS,
      });
      expect(mail.sent[0].subject).toContain('Mã đăng nhập Veltra');
      const code = mail.lastCode();
      expect(store.dump()).not.toContain(code);
      expect(store.dump()).not.toContain(challenge.challengeToken);

      await expect(
        service.completeLoginChallenge(challenge.challengeToken, code),
      ).resolves.toBe(id);
      await expect(
        service.completeLoginChallenge(challenge.challengeToken, code),
      ).rejects.toThrow(
        new UnauthorizedException(
          'Phiên xác thực đã hết hạn, hãy đăng nhập lại',
        ),
      );
    });

    it('wrong code → 401; the 5th drops the challenge', async () => {
      const { challengeToken } = await service.createLoginChallenge(user());
      const code = mail.lastCode();
      const wrong = code === '000000' ? '111111' : '000000';
      for (let i = 1; i < CODE_MAX_ATTEMPTS; i++) {
        await expect(
          service.completeLoginChallenge(challengeToken, wrong),
        ).rejects.toThrow(new UnauthorizedException('Mã xác thực không đúng'));
      }
      await expect(
        service.completeLoginChallenge(challengeToken, wrong),
      ).rejects.toThrow(
        new UnauthorizedException('Nhập sai quá nhiều lần, hãy đăng nhập lại'),
      );
      await expect(
        service.completeLoginChallenge(challengeToken, code),
      ).rejects.toThrow(
        new UnauthorizedException(
          'Phiên xác thực đã hết hạn, hãy đăng nhập lại',
        ),
      );
    });

    it('a wrong code just as the challenge expires → expired, not "too many"', async () => {
      const { challengeToken } = await service.createLoginChallenge(user());
      const wrong = mail.lastCode() === '000000' ? '111111' : '000000';
      // Gone between the read and the counter (TTL ran out)
      jest.spyOn(store, 'incrementHashField').mockResolvedValueOnce(0);
      await expect(
        service.completeLoginChallenge(challengeToken, wrong),
      ).rejects.toThrow(
        new UnauthorizedException(
          'Phiên xác thực đã hết hạn, hãy đăng nhập lại',
        ),
      );
    });

    it.each(['', 'x'.repeat(64), 'abc'])(
      'malformed token %p → 401 expired',
      async (token) => {
        await expect(
          service.completeLoginChallenge(token, '123456'),
        ).rejects.toThrow(
          new UnauthorizedException(
            'Phiên xác thực đã hết hạn, hãy đăng nhập lại',
          ),
        );
      },
    );

    it('expires after 10 minutes', async () => {
      const { challengeToken } = await service.createLoginChallenge(user());
      store.now += CODE_TTL_SECONDS * 1000;
      await expect(
        service.completeLoginChallenge(challengeToken, mail.lastCode()),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('resend: a new code replaces the old one, once a minute, at most 3 times', async () => {
      const { challengeToken } = await service.createLoginChallenge(user());
      const first = mail.lastCode();
      await expect(
        service.resendLoginCode(challengeToken),
      ).rejects.toMatchObject({
        status: 429,
      });
      for (let i = 1; i < MAX_SENDS; i++) {
        store.now += RESEND_COOLDOWN_SECONDS * 1000;
        await expect(
          service.resendLoginCode(challengeToken),
        ).resolves.toMatchObject({
          email: 'a***@example.test',
        });
      }
      store.now += RESEND_COOLDOWN_SECONDS * 1000;
      await expect(service.resendLoginCode(challengeToken)).rejects.toThrow(
        'Đã gửi lại quá nhiều lần, hãy đăng nhập lại',
      );
      const last = mail.lastCode();
      if (first !== last) {
        await expect(
          service.completeLoginChallenge(challengeToken, first),
        ).rejects.toThrow(new UnauthorizedException('Mã xác thực không đúng'));
      }
      await expect(
        service.completeLoginChallenge(challengeToken, last),
      ).resolves.toBe(id);
    });

    it('resend of an unknown challenge → 401', async () => {
      await expect(service.resendLoginCode('a'.repeat(64))).rejects.toThrow(
        UnauthorizedException,
      );
    });

    it('a login code mail that cannot be sent: 503 and no challenge left', async () => {
      mail.fail = new ServiceUnavailableException(
        'Không gửi được email, hãy thử lại sau',
      );
      await expect(service.createLoginChallenge(user())).rejects.toThrow(
        ServiceUnavailableException,
      );
      expect(store.hashes.size).toBe(0);
    });
  });

  describe('DTOs', () => {
    it('SendTwoFactorCodeDto: purpose from the fixed list only', async () => {
      const bad = await validate(
        plainToInstance(SendTwoFactorCodeDto, { purpose: 'backup' }),
      );
      expect(bad).toHaveLength(1);
      const ok = await validate(
        plainToInstance(SendTwoFactorCodeDto, {
          purpose: 'password',
          currentPassword: 'x',
        }),
      );
      expect(ok).toHaveLength(0);
    });

    it('LoginTwoFactorDto: token and code required, bounded', async () => {
      const errors = await validate(
        plainToInstance(LoginTwoFactorDto, {
          challengeToken: 'x'.repeat(129),
          code: '',
        }),
      );
      expect(errors.map((e) => e.property).sort()).toEqual([
        'challengeToken',
        'code',
      ]);
    });
  });
});
