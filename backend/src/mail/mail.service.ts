import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errorMessage } from '../common/error-message';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export const RESEND_API_URL = 'https://api.resend.com/emails';
export const MAIL_TIMEOUT_MS = 10_000;

const NOT_CONFIGURED = 'Chưa cấu hình gửi email';
const UNAVAILABLE = 'Không gửi được email, hãy thử lại sau';

// For user-supplied values (username) put into an HTML mail
export const escapeHtml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ] as string,
  );

// "dat@gmail.com" → "d***@gmail.com": enough for the user to recognise the address
export const maskEmail = (email: string): string => {
  const at = email.lastIndexOf('@');
  if (at < 1) return '***';
  return `${email[0]}***${email.slice(at)}`;
};

/**
 * Transactional mail through Resend (RESEND_API_KEY + MAIL_FROM, a sender on a domain verified
 * in Resend). Without them: in production every send answers 503; in development the mail is
 * written to the log instead (codes and links included), so the flows can be tried locally.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);

  constructor(private readonly configService: ConfigService) {
    if (!this.isConfigured()) {
      this.logger.warn(
        this.isProduction()
          ? 'RESEND_API_KEY / MAIL_FROM chưa được cấu hình: không gửi được email'
          : 'RESEND_API_KEY / MAIL_FROM chưa được cấu hình: email chỉ được ghi ra log (development)',
      );
    }
  }

  isConfigured(): boolean {
    return !!(this.apiKey() && this.from());
  }

  async send(message: MailMessage): Promise<void> {
    const apiKey = this.apiKey();
    const from = this.from();
    if (!apiKey || !from) {
      if (this.isProduction()) {
        throw new ServiceUnavailableException(NOT_CONFIGURED);
      }
      this.logger.warn(
        `[MAIL dev] to=${message.to} subject="${message.subject}"\n${message.text}`,
      );
      return;
    }

    let res: Response;
    try {
      res = await fetch(RESEND_API_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(MAIL_TIMEOUT_MS),
      });
    } catch (err: unknown) {
      this.logger.warn(`[MAIL] Resend lỗi: ${errorMessage(err)}`);
      throw new ServiceUnavailableException(UNAVAILABLE);
    }
    if (!res.ok) {
      // The body names the problem (unverified domain, quota); it never holds the key
      const body = await res.text().catch(() => '');
      this.logger.warn(
        `[MAIL] Resend HTTP ${res.status}: ${body.slice(0, 300)}`,
      );
      throw new ServiceUnavailableException(UNAVAILABLE);
    }
  }

  private isProduction() {
    return this.configService.get<string>('NODE_ENV') === 'production';
  }

  private apiKey() {
    return (
      this.configService.get<string>('RESEND_API_KEY')?.trim() || undefined
    );
  }

  // "Veltra <no-reply@example.com>"
  private from() {
    return this.configService.get<string>('MAIL_FROM')?.trim() || undefined;
  }
}
