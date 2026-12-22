import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CAPTCHA_INVALID,
  CAPTCHA_REQUIRED,
  CaptchaService,
  TURNSTILE_VERIFY_URL,
} from '../src/auth/captcha.service';
import { codeMail, verifyEmailMail } from '../src/mail/mail-templates';
import {
  MailService,
  RESEND_API_URL,
  escapeHtml,
  maskEmail,
} from '../src/mail/mail.service';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('CaptchaService (Turnstile)', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  const service = () =>
    new CaptchaService(config({ TURNSTILE_SECRET_KEY: 'secret-1' }));

  it('is off without a secret: no token needed, nothing fetched', async () => {
    const off = new CaptchaService(config({ TURNSTILE_SECRET_KEY: '  ' }));
    expect(off.isEnabled()).toBe(false);
    await expect(off.verify(undefined, 'login')).resolves.toBeUndefined();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([undefined, ''])(
    'missing token %p → 400, nothing fetched',
    async (token) => {
      await expect(service().verify(token, 'login')).rejects.toThrow(
        new BadRequestException(CAPTCHA_REQUIRED),
      );
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('posts secret, token and IP as a form to siteverify', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, action: 'login' }),
    );
    await service().verify('tok', 'login', '203.0.113.9');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TURNSTILE_VERIFY_URL);
    expect(init.method).toBe('POST');
    const form = init.body as URLSearchParams;
    expect(form.get('secret')).toBe('secret-1');
    expect(form.get('response')).toBe('tok');
    expect(form.get('remoteip')).toBe('203.0.113.9');
    expect(init.signal).toBeDefined();
  });

  it('accepts the test keys, which answer without an action', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ success: true }));
    await expect(service().verify('tok', 'register')).resolves.toBeUndefined();
  });

  it('a token made for another form → 400', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, action: 'login' }),
    );
    await expect(service().verify('tok', 'register')).rejects.toThrow(
      new BadRequestException(CAPTCHA_INVALID),
    );
  });

  it('a rejected / expired token → 400', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: false, 'error-codes': ['timeout-or-duplicate'] }),
    );
    await expect(service().verify('tok', 'login')).rejects.toThrow(
      new BadRequestException(CAPTCHA_INVALID),
    );
  });

  it('a secret Cloudflare rejects → 503 (not the user’s fault)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: false, 'error-codes': ['invalid-input-secret'] }),
    );
    await expect(service().verify('tok', 'login')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it.each([
    ['a network error', () => Promise.reject(new Error('ECONNRESET'))],
    ['an HTTP error', () => Promise.resolve(new Response('', { status: 502 }))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html>'))],
  ])('%s → 503', async (_name, impl) => {
    fetchMock.mockImplementation(impl);
    await expect(service().verify('tok', 'login')).rejects.toThrow(
      ServiceUnavailableException,
    );
  });
});

describe('MailService (Resend)', () => {
  let fetchMock: jest.SpyInstance;
  let warn: jest.SpyInstance;
  const message = {
    to: 'a@example.test',
    subject: 'S',
    text: 'T 123456',
    html: '<p>H</p>',
  };

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
    warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('development without a key: written to the log, nothing fetched', async () => {
    const mail = new MailService(config({ NODE_ENV: 'development' }));
    expect(mail.isConfigured()).toBe(false);
    await mail.send(message);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining('T 123456'));
  });

  it('production without a key / sender → 503, nothing logged with the code', async () => {
    const mail = new MailService(
      config({ NODE_ENV: 'production', RESEND_API_KEY: 're_x' }),
    );
    warn.mockClear();
    await expect(mail.send(message)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('sends with the key as Bearer and the configured sender', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ id: 'm1' }));
    const mail = new MailService(
      config({
        RESEND_API_KEY: 're_x',
        MAIL_FROM: 'Veltra <no-reply@example.test>',
      }),
    );
    await mail.send(message);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(RESEND_API_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe(
      'Bearer re_x',
    );
    expect(JSON.parse(init.body as string)).toEqual({
      from: 'Veltra <no-reply@example.test>',
      to: ['a@example.test'],
      subject: 'S',
      text: 'T 123456',
      html: '<p>H</p>',
    });
  });

  it.each([
    [
      'an HTTP error',
      () =>
        Promise.resolve(new Response('{"message":"domain"}', { status: 403 })),
    ],
    ['a network error', () => Promise.reject(new Error('timeout'))],
  ])('%s → 503', async (_name, impl) => {
    fetchMock.mockImplementation(impl);
    const mail = new MailService(
      config({ RESEND_API_KEY: 're_x', MAIL_FROM: 'x@example.test' }),
    );
    await expect(mail.send(message)).rejects.toThrow(
      new ServiceUnavailableException('Không gửi được email, hãy thử lại sau'),
    );
  });
});

describe('mail helpers and templates', () => {
  it('escapeHtml escapes the five HTML characters', () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
    );
  });

  it.each([
    ['dat@gmail.com', 'd***@gmail.com'],
    ['a@b.c', 'a***@b.c'],
    ['@nope', '***'],
    ['nope', '***'],
  ])('maskEmail(%p) = %p', (email, masked) => {
    expect(maskEmail(email)).toBe(masked);
  });

  it('a code mail puts the code in the subject and escapes the username in HTML', () => {
    const mail = codeMail('a@example.test', '<b>x</b>', 'login', '123456', 10);
    expect(mail.subject).toBe('Mã đăng nhập Veltra: 123456');
    expect(mail.text).toContain('123456');
    expect(mail.text).toContain('10 phút');
    expect(mail.html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>x</b>');
  });

  it('a verify mail carries the link in text and escaped in HTML', () => {
    const link = 'http://localhost:3000/auth/verify-email#token=abc&x="y"';
    const mail = verifyEmailMail('a@example.test', 'alice', link, 24);
    expect(mail.text).toContain(link);
    expect(mail.html).toContain(escapeHtml(link));
    expect(mail.html).not.toContain('"y"');
  });
});
