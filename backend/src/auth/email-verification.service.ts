import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  forwardRef,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as crypto from 'crypto';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import { MailService, maskEmail } from 'src/mail/mail.service';
import { verifyEmailMail } from 'src/mail/mail-templates';
import { errorMessage } from 'src/common/error-message';
import { RealtimeService } from 'src/realtime/realtime.service';
import { SessionService } from './session.service';
import { announceOwnProfileChanged } from './own-profile-changed';

export const VERIFY_LINK_TTL_SECONDS = 24 * 60 * 60;
export const VERIFY_RESEND_COOLDOWN_SECONDS = 60;
const DEV_FRONTEND_URL = 'http://localhost:3000';

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');
const tokenKey = (tokenHash: string) => `verify-email:${tokenHash}`;
const cooldownKey = (userId: string) => `verify-email-cooldown:${userId}`;

export const VERIFY_LINK_INVALID =
  'Liên kết xác thực không hợp lệ hoặc đã hết hạn';

interface PendingVerification {
  userId: string;
  email: string;
}

/**
 * Email verification by link: `${FRONTEND_URL}/auth/verify-email#token=…` (the token is in the
 * fragment, so it never reaches a server log or a Referer). Redis keeps only its SHA-256,
 * 24 hours, single use; the link works only while the account still has that email.
 * Unverified accounts are not blocked: the client shows a reminder.
 */
@Injectable()
export class EmailVerificationService {
  private readonly logger = new Logger(EmailVerificationService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly sessionService: SessionService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
    @Inject(forwardRef(() => RealtimeService))
    private readonly realtimeService: RealtimeService,
  ) {}

  // Right after registering: a failure is logged, the user can resend from the reminder
  async sendAfterRegister(userId: string): Promise<boolean> {
    try {
      await this.send(userId);
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `[VERIFY] Không gửi được email xác thực: ${errorMessage(err)}`,
      );
      return false;
    }
  }

  // "Gửi lại email xác thực" (signed in), at most once a minute
  async send(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }
    const user = await this.userModel
      .findById(userId)
      .select('username email emailVerifiedAt')
      .lean<{
        _id: Types.ObjectId;
        username: string;
        email: string;
        emailVerifiedAt?: Date;
      }>();
    if (!user) throw new NotFoundException('User không tồn tại');
    if (user.emailVerifiedAt) {
      throw new BadRequestException('Email đã được xác thực');
    }
    const wait = await this.sessionService.claimCooldown(
      cooldownKey(userId),
      VERIFY_RESEND_COOLDOWN_SECONDS,
    );
    if (wait > 0) {
      throw new HttpException(
        `Vui lòng đợi ${wait} giây rồi gửi lại email`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const token = crypto.randomBytes(32).toString('hex');
    const key = tokenKey(sha256(token));
    const pending: PendingVerification = { userId, email: user.email };
    await this.sessionService.putJson(key, pending, VERIFY_LINK_TTL_SECONDS);
    const link = `${this.frontendUrl()}/auth/verify-email#token=${token}`;
    try {
      await this.mailService.send(
        verifyEmailMail(
          user.email,
          user.username,
          link,
          VERIFY_LINK_TTL_SECONDS / 3600,
        ),
      );
    } catch (err: unknown) {
      await this.sessionService.deleteKey(key);
      await this.sessionService.releaseCooldown(cooldownKey(userId));
      throw err;
    }
    return {
      message: `Đã gửi email xác thực tới ${maskEmail(user.email)}`,
      email: maskEmail(user.email),
      resendAfter: VERIFY_RESEND_COOLDOWN_SECONDS,
    };
  }

  // Public: the link may be opened in a browser that is not signed in
  async verify(token: string) {
    if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
      throw new BadRequestException(VERIFY_LINK_INVALID);
    }
    const pending = await this.sessionService.takeJson<PendingVerification>(
      tokenKey(sha256(token)),
    );
    if (!pending || !Types.ObjectId.isValid(pending.userId)) {
      throw new BadRequestException(VERIFY_LINK_INVALID);
    }
    const owner = {
      _id: new Types.ObjectId(pending.userId),
      email: pending.email,
    };
    // Keeps the first verification time when the address was already proven another way
    const { modifiedCount } = await this.userModel.updateOne(
      { ...owner, emailVerifiedAt: { $exists: false } },
      { $set: { emailVerifiedAt: new Date() } },
    );
    // The account changed its email (or is gone) since the link was sent
    const user = await this.userModel
      .findOne(owner)
      .select('email')
      .lean<{ email: string }>();
    if (!user) throw new BadRequestException(VERIFY_LINK_INVALID);
    if (modifiedCount > 0) {
      await announceOwnProfileChanged(
        this.userModel,
        this.realtimeService,
        owner._id,
      );
    }
    return { message: 'Đã xác thực email', email: maskEmail(user.email) };
  }

  private frontendUrl() {
    return (
      this.configService
        .get<string>('FRONTEND_URL')
        ?.trim()
        .replace(/\/+$/, '') || DEV_FRONTEND_URL
    );
  }
}
