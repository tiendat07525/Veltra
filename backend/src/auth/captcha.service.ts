import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { errorMessage } from '../common/error-message';

export const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
export const CAPTCHA_TIMEOUT_MS = 10_000;

// The widget's `action`, checked so a token made for one form is not used on another
export type CaptchaAction = 'login' | 'register';

export const CAPTCHA_REQUIRED = 'Vui lòng xác nhận bạn không phải người máy';
export const CAPTCHA_INVALID =
  'Xác nhận chống người máy không hợp lệ hoặc đã hết hạn, hãy thử lại';
const CAPTCHA_UNAVAILABLE =
  'Không kiểm tra được xác nhận chống người máy, hãy thử lại';

interface SiteverifyResult {
  success?: boolean;
  action?: string;
  'error-codes'?: string[];
}

/**
 * Cloudflare Turnstile on register and login (TURNSTILE_SECRET_KEY). Without the key the check
 * is off (startup warning). A token is single-use and valid 5 minutes (Cloudflare enforces it).
 */
@Injectable()
export class CaptchaService {
  private readonly logger = new Logger(CaptchaService.name);

  constructor(private readonly configService: ConfigService) {
    if (!this.secret()) {
      this.logger.warn(
        'TURNSTILE_SECRET_KEY chưa được cấu hình: tắt captcha ở đăng ký / đăng nhập',
      );
    }
  }

  isEnabled(): boolean {
    return !!this.secret();
  }

  async verify(
    token: string | undefined,
    action: CaptchaAction,
    ip?: string,
  ): Promise<void> {
    const secret = this.secret();
    if (!secret) return;
    if (typeof token !== 'string' || !token) {
      throw new BadRequestException(CAPTCHA_REQUIRED);
    }

    const form = new URLSearchParams({ secret, response: token });
    if (ip) form.set('remoteip', ip);
    let result: SiteverifyResult;
    try {
      const res = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(CAPTCHA_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      result = (await res.json()) as SiteverifyResult;
    } catch (err: unknown) {
      this.logger.warn(`[CAPTCHA] Turnstile lỗi: ${errorMessage(err)}`);
      throw new ServiceUnavailableException(CAPTCHA_UNAVAILABLE);
    }

    // Cloudflare's test keys answer without an action; a real token always carries the widget's
    const wrongAction = !!result?.action && result.action !== action;
    if (!result?.success || wrongAction) {
      const codes = result?.['error-codes']?.join(',') ?? '';
      // A secret Cloudflare rejects is a configuration problem, not the user's
      if (codes.includes('invalid-input-secret')) {
        this.logger.error(
          '[CAPTCHA] TURNSTILE_SECRET_KEY bị Cloudflare từ chối',
        );
        throw new ServiceUnavailableException(CAPTCHA_UNAVAILABLE);
      }
      throw new BadRequestException(CAPTCHA_INVALID);
    }
  }

  private secret() {
    return (
      this.configService.get<string>('TURNSTILE_SECRET_KEY')?.trim() ||
      undefined
    );
  }
}
