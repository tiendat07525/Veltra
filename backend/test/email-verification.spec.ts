import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Model, Types } from 'mongoose';
import {
  EmailVerificationService,
  VERIFY_LINK_INVALID,
  VERIFY_LINK_TTL_SECONDS,
  VERIFY_RESEND_COOLDOWN_SECONDS,
} from '../src/auth/email-verification.service';
import { MailService } from '../src/mail/mail.service';
import { UserDocument } from '../src/users/schemas/user.schema';
import { RealtimeService } from '../src/realtime/realtime.service';
import { FakeUserModel } from './helpers/fake-user-model';
import {
  FakeCodeStore,
  FakeMail,
  asSessionService,
} from './helpers/fake-code-store';

describe('EmailVerificationService', () => {
  let model: FakeUserModel;
  let store: FakeCodeStore;
  let mail: FakeMail;
  let service: EmailVerificationService;
  const userId = new Types.ObjectId();
  const id = String(userId);
  const realtime = { emitToUser: jest.fn() };

  const build = (frontendUrl?: string) =>
    new EmailVerificationService(
      model as unknown as Model<UserDocument>,
      asSessionService(store),
      mail as unknown as MailService,
      {
        get: (k: string) => (k === 'FRONTEND_URL' ? frontendUrl : undefined),
      } as unknown as ConfigService,
      realtime as unknown as RealtimeService,
    );

  beforeEach(() => {
    realtime.emitToUser.mockClear();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    model = new FakeUserModel();
    store = new FakeCodeStore();
    mail = new FakeMail();
    model.add({ _id: userId, username: 'alice', email: 'alice@example.test' });
    service = build('https://veltra.example/');
  });
  afterEach(() => jest.restoreAllMocks());

  const tokenOf = (text: string) => {
    const m = /#token=([0-9a-f]{64})/.exec(text);
    if (!m) throw new Error('no link');
    return m[1];
  };
  const lastToken = () => tokenOf(mail.sent[mail.sent.length - 1].text);

  it('mails a link with the token in the fragment; only its hash is stored', async () => {
    await expect(service.send(id)).resolves.toEqual({
      message: 'Đã gửi email xác thực tới a***@example.test',
      email: 'a***@example.test',
      resendAfter: VERIFY_RESEND_COOLDOWN_SECONDS,
    });
    expect(mail.sent[0].to).toBe('alice@example.test');
    expect(mail.sent[0].text).toContain(
      'https://veltra.example/auth/verify-email#token=',
    );
    expect(store.dump()).not.toContain(lastToken());
  });

  it('falls back to localhost:3000 without FRONTEND_URL', async () => {
    await build(undefined).send(id);
    expect(mail.sent[0].text).toContain(
      'http://localhost:3000/auth/verify-email#token=',
    );
  });

  it('the link verifies the account once', async () => {
    await service.send(id);
    const token = lastToken();
    await expect(service.verify(token)).resolves.toEqual({
      message: 'Đã xác thực email',
      email: 'a***@example.test',
    });
    expect(model.get(userId)?.emailVerifiedAt).toBeInstanceOf(Date);
    // The open tabs re-read the profile (the reminder goes away)
    expect(realtime.emitToUser).toHaveBeenCalledWith(id, 'user:updated', {
      user: {
        _id: id,
        username: 'alice',
        displayName: undefined,
        avatarUrl: undefined,
      },
    });
    await expect(service.verify(token)).rejects.toThrow(
      new BadRequestException(VERIFY_LINK_INVALID),
    );
  });

  it('expires after 24 hours', async () => {
    await service.send(id);
    store.now += VERIFY_LINK_TTL_SECONDS * 1000;
    await expect(service.verify(lastToken())).rejects.toThrow(
      BadRequestException,
    );
    expect(model.get(userId)?.emailVerifiedAt).toBeUndefined();
  });

  it('does nothing once the account changed its email', async () => {
    await service.send(id);
    await model.updateOne(
      { _id: userId },
      { $set: { email: 'new@example.test' } },
    );
    await expect(service.verify(lastToken())).rejects.toThrow(
      BadRequestException,
    );
    expect(model.get(userId)?.emailVerifiedAt).toBeUndefined();
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it('keeps the first verification time', async () => {
    await service.send(id);
    const first = new Date('2026-01-01T00:00:00Z');
    await model.updateOne(
      { _id: userId },
      { $set: { emailVerifiedAt: first } },
    );
    await expect(service.verify(lastToken())).resolves.toBeDefined();
    expect(model.get(userId)?.emailVerifiedAt).toEqual(first);
    expect(realtime.emitToUser).not.toHaveBeenCalled();
  });

  it.each(['', 'abc', 'G'.repeat(64)])(
    'a malformed token %p → 400',
    async (token) => {
      await expect(service.verify(token)).rejects.toThrow(
        new BadRequestException(VERIFY_LINK_INVALID),
      );
    },
  );

  it('an already verified account → 400, nothing mailed', async () => {
    await model.updateOne(
      { _id: userId },
      { $set: { emailVerifiedAt: new Date() } },
    );
    await expect(service.send(id)).rejects.toThrow(
      new BadRequestException('Email đã được xác thực'),
    );
    expect(mail.sent).toHaveLength(0);
  });

  it('at most one mail a minute', async () => {
    await service.send(id);
    store.now += 20_000;
    await expect(service.send(id)).rejects.toThrow(
      new HttpException('Vui lòng đợi 40 giây rồi gửi lại email', 429),
    );
    store.now += 40_000;
    await service.send(id);
    expect(mail.sent).toHaveLength(2);
  });

  it('a mail failure stores no link and frees the cooldown', async () => {
    mail.fail = new Error('down');
    await expect(service.send(id)).rejects.toThrow('down');
    expect(store.values.size).toBe(0);
    mail.fail = null;
    await expect(service.send(id)).resolves.toBeDefined();
  });

  it('sendAfterRegister swallows a failure and says so', async () => {
    mail.fail = new Error('down');
    await expect(service.sendAfterRegister(id)).resolves.toBe(false);
    mail.fail = null;
    await expect(service.sendAfterRegister(id)).resolves.toBe(true);
  });

  it('rejects an invalid user id', async () => {
    await expect(service.send('nope')).rejects.toThrow(BadRequestException);
  });
});
