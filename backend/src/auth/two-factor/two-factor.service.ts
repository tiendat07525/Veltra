import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import { MailService, maskEmail } from 'src/mail/mail.service';
import { codeMail } from 'src/mail/mail-templates';
import { SessionService } from '../session.service';
import { AttemptLimitService } from '../attempt-limit.service';

export const CODE_TTL_SECONDS = 10 * 60;
export const CODE_MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_SECONDS = 60;
// The first mail plus resends, per login challenge
export const MAX_SENDS = 4;

const CODE_PATTERN = /^\d{6}$/;

// Codes typed by a signed-in user, one pending code per purpose
export type SettingsPurpose = 'enable' | 'disable' | 'password';

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');

const newCode = () =>
  crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');

// Spaces and hyphens do not matter when typing a code
const normalizeCode = (code: unknown) =>
  typeof code === 'string' ? code.replace(/[\s-]/g, '') : '';

const sameHash = (a: string, b: string) => {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

const challengeKey = (tokenHash: string) => `2fa:challenge:${tokenHash}`;
const challengeCooldownKey = (tokenHash: string) =>
  `2fa:challenge-cooldown:${tokenHash}`;
const settingsKey = (userId: string, purpose: SettingsPurpose) =>
  `2fa:code:${userId}:${purpose}`;
const settingsCooldownKey = (userId: string, purpose: SettingsPurpose) =>
  `2fa:code-cooldown:${userId}:${purpose}`;

const waitError = (seconds: number) =>
  new HttpException(
    `Vui lòng đợi ${seconds} giây rồi gửi lại mã`,
    HttpStatus.TOO_MANY_REQUESTS,
  );

interface CodeUser {
  _id: Types.ObjectId;
  username: string;
  email: string;
  password?: string;
  emailVerifiedAt?: Date;
  twoFactorEnabledAt?: Date;
  twoFactor?: { enabled?: boolean; enabledAt?: Date };
}

// What the client shows after a code was mailed
export interface CodeSent {
  message: string;
  email: string; // masked
  resendAfter: number; // seconds
}

/**
 * Two-step verification by a 6-digit code sent to the account email: the second login step,
 * turning it on / off, and the code needed to change the password while it is on.
 * Codes live in Redis as SHA-256 only (10 min, 5 wrong tries, one mail per 60 s); a code is
 * accepted once. Users of the removed TOTP 2FA (legacy `twoFactor.enabled`) count as on.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly sessionService: SessionService,
    private readonly attemptLimit: AttemptLimitService,
    private readonly mailService: MailService,
  ) {}

  private async load(userId: string): Promise<CodeUser> {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }
    const user = await this.userModel
      .findById(userId)
      .select(
        '+password +twoFactorEnabledAt +twoFactor username email emailVerifiedAt',
      )
      .lean<CodeUser>();
    if (!user) throw new NotFoundException('User không tồn tại');
    return user;
  }

  private static enabledAt(user: CodeUser): Date | null {
    if (user.twoFactorEnabledAt) return user.twoFactorEnabledAt;
    if (user.twoFactor?.enabled) return user.twoFactor.enabledAt ?? new Date(0);
    return null;
  }

  async isEnabled(userId: string | Types.ObjectId): Promise<boolean> {
    return !!(await this.userModel.exists({
      _id: userId,
      $or: [
        { twoFactorEnabledAt: { $type: 'date' } },
        { 'twoFactor.enabled': true },
      ],
    }));
  }

  async status(userId: string) {
    const user = await this.load(userId);
    const enabledAt = TwoFactorService.enabledAt(user);
    return {
      enabled: !!enabledAt,
      enabledAt: enabledAt && enabledAt.getTime() > 0 ? enabledAt : null,
      email: maskEmail(user.email),
    };
  }

  // ── Codes for a signed-in user (Settings → Bảo mật) ─────────────────────────────

  /**
   * Mails a code for `purpose`. The current password is required when the account has one
   * (an account made with Google may not). 'enable' / 'disable' must match the current state.
   */
  async sendSettingsCode(
    userId: string,
    purpose: SettingsPurpose,
    currentPassword?: string,
  ): Promise<CodeSent> {
    const user = await this.load(userId);
    if (user.password) {
      if (!currentPassword) {
        throw new BadRequestException('Cần mật khẩu hiện tại');
      }
      const hash = user.password;
      const isMatch = await this.attemptLimit.check(
        [this.attemptLimit.currentPassword(userId)],
        () => bcrypt.compare(currentPassword, hash),
      );
      if (!isMatch) {
        throw new BadRequestException('Mật khẩu hiện tại không đúng');
      }
    }
    const enabled = !!TwoFactorService.enabledAt(user);
    if (purpose === 'enable' && enabled) {
      throw new BadRequestException('Xác thực 2 bước đang bật');
    }
    if (purpose === 'disable' && !enabled) {
      throw new BadRequestException('Xác thực 2 bước chưa bật');
    }

    const cooldownKey = settingsCooldownKey(userId, purpose);
    const wait = await this.sessionService.claimCooldown(
      cooldownKey,
      RESEND_COOLDOWN_SECONDS,
    );
    if (wait > 0) throw waitError(wait);

    const code = newCode();
    const key = settingsKey(userId, purpose);
    await this.sessionService.putHash(
      key,
      { codeHash: sha256(code), attempts: '0' },
      CODE_TTL_SECONDS,
    );
    try {
      await this.mailService.send(
        codeMail(
          user.email,
          user.username,
          purpose,
          code,
          CODE_TTL_SECONDS / 60,
        ),
      );
    } catch (err: unknown) {
      await this.sessionService.deleteKey(key);
      await this.sessionService.releaseCooldown(cooldownKey);
      throw err;
    }
    return {
      message: `Đã gửi mã tới ${maskEmail(user.email)}`,
      email: maskEmail(user.email),
      resendAfter: RESEND_COOLDOWN_SECONDS,
    };
  }

  /**
   * Checks and uses up the pending code for `purpose`. false for a wrong / missing code;
   * the fifth wrong try drops the code (a new one has to be sent).
   */
  async verifySettingsCode(
    userId: string,
    purpose: SettingsPurpose,
    code: string,
  ): Promise<boolean> {
    return this.attemptLimit.check(
      [this.attemptLimit.settingsCode(userId)],
      () => this.useCode(settingsKey(userId, purpose), code),
    );
  }

  async enable(userId: string, code: string) {
    const user = await this.load(userId);
    if (TwoFactorService.enabledAt(user)) {
      throw new BadRequestException('Xác thực 2 bước đang bật');
    }
    if (!(await this.verifySettingsCode(userId, 'enable', code))) {
      throw new BadRequestException('Mã xác thực không đúng hoặc đã hết hạn');
    }
    const enabledAt = new Date();
    await this.userModel.updateOne(
      { _id: user._id },
      {
        $set: {
          twoFactorEnabledAt: enabledAt,
          // The code reached the inbox: the address is proven too
          ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: enabledAt }),
        },
        $unset: { twoFactor: '' },
      },
    );
    return { enabled: true, enabledAt, email: maskEmail(user.email) };
  }

  async disable(userId: string, code: string) {
    const user = await this.load(userId);
    if (!TwoFactorService.enabledAt(user)) {
      throw new BadRequestException('Xác thực 2 bước chưa bật');
    }
    if (!(await this.verifySettingsCode(userId, 'disable', code))) {
      throw new BadRequestException('Mã xác thực không đúng hoặc đã hết hạn');
    }
    await this.userModel.updateOne(
      { _id: user._id },
      { $unset: { twoFactorEnabledAt: '', twoFactor: '' } },
    );
    return { message: 'Đã tắt xác thực 2 bước' };
  }

  // ── Two-step login ───────────────────────────────────────────────────────────

  /**
   * After a correct password (or Google sign-in): a one-time challenge for POST /auth/login/2fa
   * and a code mailed to the account. A mail that cannot be sent drops the challenge (503).
   */
  async createLoginChallenge(user: {
    _id: Types.ObjectId;
    username: string;
    email: string;
  }) {
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = sha256(token);
    const code = newCode();
    const key = challengeKey(tokenHash);
    await this.sessionService.putHash(
      key,
      {
        userId: user._id.toString(),
        codeHash: sha256(code),
        attempts: '0',
        sends: '1',
      },
      CODE_TTL_SECONDS,
    );
    await this.sessionService.claimCooldown(
      challengeCooldownKey(tokenHash),
      RESEND_COOLDOWN_SECONDS,
    );
    try {
      await this.mailService.send(
        codeMail(
          user.email,
          user.username,
          'login',
          code,
          CODE_TTL_SECONDS / 60,
        ),
      );
    } catch (err: unknown) {
      await this.sessionService.deleteKey(key);
      throw err;
    }
    return {
      challengeToken: token,
      email: maskEmail(user.email),
      resendAfter: RESEND_COOLDOWN_SECONDS,
    };
  }

  // A new code for the same challenge (the previous one stops working); wrong tries are kept
  async resendLoginCode(token: string): Promise<CodeSent> {
    const tokenHash = this.tokenHash(token);
    const key = challengeKey(tokenHash);
    const challenge = await this.sessionService.getHash(key);
    if (!challenge?.userId) throw this.expired();
    if (Number(challenge.sends ?? '1') >= MAX_SENDS) {
      throw new HttpException(
        'Đã gửi lại quá nhiều lần, hãy đăng nhập lại',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const wait = await this.sessionService.claimCooldown(
      challengeCooldownKey(tokenHash),
      RESEND_COOLDOWN_SECONDS,
    );
    if (wait > 0) throw waitError(wait);

    const user = await this.load(challenge.userId);
    const code = newCode();
    const updated = await this.sessionService.updateHash(key, {
      codeHash: sha256(code),
      sends: String(Number(challenge.sends ?? '1') + 1),
    });
    if (!updated) throw this.expired();
    try {
      await this.mailService.send(
        codeMail(
          user.email,
          user.username,
          'login',
          code,
          CODE_TTL_SECONDS / 60,
        ),
      );
    } catch (err: unknown) {
      // Not sent: the user may try again at once
      await this.sessionService.releaseCooldown(
        challengeCooldownKey(tokenHash),
      );
      throw err;
    }
    return {
      message: `Đã gửi lại mã tới ${maskEmail(user.email)}`,
      email: maskEmail(user.email),
      resendAfter: RESEND_COOLDOWN_SECONDS,
    };
  }

  // Returns the user id once the code is right; the challenge can be completed only once
  async completeLoginChallenge(token: string, code: string): Promise<string> {
    const tokenHash = this.tokenHash(token);
    const key = challengeKey(tokenHash);
    const challenge = await this.sessionService.getHash(key);
    const userId = challenge?.userId;
    if (!userId) throw this.expired();

    // Per account: a new challenge from another login does not reset it
    const isValid = await this.attemptLimit.check(
      [this.attemptLimit.loginCode(userId)],
      () => this.matches(challenge.codeHash, code),
    );
    if (!isValid) {
      const attempts = await this.sessionService.incrementHashField(
        key,
        'attempts',
      );
      // The challenge expired meanwhile
      if (attempts === 0) throw this.expired();
      if (attempts >= CODE_MAX_ATTEMPTS) {
        await this.sessionService.deleteKey(key);
        throw new UnauthorizedException(
          'Nhập sai quá nhiều lần, hãy đăng nhập lại',
        );
      }
      throw new UnauthorizedException('Mã xác thực không đúng');
    }
    if (!(await this.sessionService.deleteKey(key))) {
      throw this.expired();
    }
    await this.sessionService.releaseCooldown(challengeCooldownKey(tokenHash));
    await this.attemptLimit.clear(this.attemptLimit.loginCode(userId));
    return userId;
  }

  // ── helpers ──────────────────────────────────────────────────────────────────

  private expired() {
    return new UnauthorizedException(
      'Phiên xác thực đã hết hạn, hãy đăng nhập lại',
    );
  }

  private tokenHash(token: string): string {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      throw this.expired();
    }
    return sha256(token);
  }

  private matches(
    codeHash: string | undefined,
    code: string,
  ): Promise<boolean> {
    const normalized = normalizeCode(code);
    return Promise.resolve(
      !!codeHash &&
        CODE_PATTERN.test(normalized) &&
        sameHash(sha256(normalized), codeHash),
    );
  }

  // A settings code: right → deleted (only one caller wins); wrong → counted, dropped at 5
  private async useCode(key: string, code: string): Promise<boolean> {
    const stored = await this.sessionService.getHash(key);
    if (!stored?.codeHash) return false;
    if (await this.matches(stored.codeHash, code)) {
      return this.sessionService.deleteKey(key);
    }
    const attempts = await this.sessionService.incrementHashField(
      key,
      'attempts',
    );
    if (attempts >= CODE_MAX_ATTEMPTS) await this.sessionService.deleteKey(key);
    return false;
  }
}
