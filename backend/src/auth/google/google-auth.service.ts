import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  forwardRef,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { User, UserDocument } from 'src/users/schemas/user.schema';
import { isDuplicateKeyError } from 'src/common/mongo-errors';
import { AuthService } from '../auth.service';
import { AttemptLimitService } from '../attempt-limit.service';
import { SessionService } from '../session.service';
import { usernameProblem } from '../dto/credential-rules';
import { RealtimeService } from 'src/realtime/realtime.service';
import { announceOwnProfileChanged } from '../own-profile-changed';
import {
  GoogleIdTokenService,
  GoogleIdentity,
} from './google-id-token.service';

export const GOOGLE_SIGNUP_TTL_SECONDS = 10 * 60;
export const GOOGLE_EMAIL_TAKEN =
  'Email này đã có tài khoản Veltra. Hãy đăng nhập bằng mật khẩu rồi liên kết Google trong Cài đặt → Bảo mật.';
export const GOOGLE_EMAIL_UNVERIFIED_ACCOUNT =
  'Email này đã có tài khoản Veltra nhưng chưa được xác thực. Hãy đăng nhập bằng mật khẩu rồi xác thực email hoặc liên kết Google trong Cài đặt → Bảo mật.';
export const GOOGLE_EMAIL_LINKED_ELSEWHERE =
  'Tài khoản Veltra có email này đã liên kết với một tài khoản Google khác';
export const GOOGLE_ACCOUNT_TAKEN =
  'Tài khoản Google này đã liên kết với một tài khoản Veltra khác';
const SIGNUP_EXPIRED = 'Phiên đăng ký bằng Google đã hết hạn, hãy thử lại';
const USERNAME_TAKEN = 'Tên đăng nhập đã được sử dụng';

const sha256 = (value: string) =>
  crypto.createHash('sha256').update(value).digest('hex');
const signupKey = (tokenHash: string) => `google-signup:${tokenHash}`;

/**
 * Google is the authority for this address: a Gmail address, or a Google Workspace account
 * (`hd`) of that very domain. Other Google accounts only proved the address once, at sign-up,
 * and may no longer control it.
 */
export const isGoogleAuthoritative = ({ email, hd }: GoogleIdentity) => {
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return (
    domain === 'gmail.com' ||
    domain === 'googlemail.com' ||
    (!!hd && domain === hd)
  );
};

interface PendingSignup {
  sub: string;
  email: string;
  name?: string;
}

/**
 * Sign-in with Google (Google Identity Services ID token, GoogleIdTokenService).
 * - A linked account (googleId) signs in; two-step verification still applies.
 * - An email that already has an account is linked automatically, then signs in the same way,
 *   only when Google is the authority for the address (isGoogleAuthoritative), the Veltra
 *   account has verified it (emailVerifiedAt: an unverified account may have been made by
 *   someone else with that address, waiting for its owner to link it) and no other Google
 *   account is linked. Otherwise 409: the owner signs in with the password and links Google
 *   in the settings.
 * - A new email: the client asks for a username, then POST /auth/google/register creates the
 *   account (no password, email verified by Google).
 */
@Injectable()
export class GoogleAuthService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly googleIdToken: GoogleIdTokenService,
    private readonly authService: AuthService,
    private readonly sessionService: SessionService,
    private readonly attemptLimit: AttemptLimitService,
    @Inject(forwardRef(() => RealtimeService))
    private readonly realtimeService: RealtimeService,
  ) {}

  async login(credential: string, userAgent?: string, ipAddress?: string) {
    const identity = await this.googleIdToken.verify(credential);
    const user = await this.userModel
      .findOne({ googleId: identity.sub })
      .select('username email phone');
    if (user) {
      return this.authService.finishLogin(user, userAgent, ipAddress);
    }
    const sameEmail = await this.userModel
      .findOne({ email: identity.email })
      .select('+googleId username email phone emailVerifiedAt')
      .lean<{
        _id: Types.ObjectId;
        username: string;
        email: string;
        phone?: string;
        googleId?: string;
        emailVerifiedAt?: Date;
      }>();
    if (sameEmail) {
      await this.linkByEmail(sameEmail, identity);
      return this.authService.finishLogin(
        {
          _id: sameEmail._id,
          username: sameEmail.username,
          email: sameEmail.email,
          phone: sameEmail.phone,
        },
        userAgent,
        ipAddress,
      );
    }

    const signupToken = crypto.randomBytes(32).toString('hex');
    const pending: PendingSignup = {
      sub: identity.sub,
      email: identity.email,
      name: identity.name,
    };
    await this.sessionService.putJson(
      signupKey(sha256(signupToken)),
      pending,
      GOOGLE_SIGNUP_TTL_SECONDS,
    );
    return {
      message: 'Chọn tên đăng nhập để tạo tài khoản',
      googleSignupRequired: true as const,
      signupToken,
      email: identity.email,
      suggestedUsername: await this.suggestUsername(identity.email),
    };
  }

  async register(
    signupToken: string,
    username: string,
    userAgent?: string,
    ipAddress?: string,
  ) {
    if (
      typeof signupToken !== 'string' ||
      !/^[0-9a-f]{64}$/.test(signupToken)
    ) {
      throw new UnauthorizedException(SIGNUP_EXPIRED);
    }
    const key = signupKey(sha256(signupToken));
    const pending = await this.sessionService.getJson<PendingSignup>(key);
    if (!pending) throw new UnauthorizedException(SIGNUP_EXPIRED);

    const [usernameOwner, emailOwner, googleOwner] = await Promise.all([
      this.userModel.exists({ username: username.toLowerCase() }),
      this.userModel.exists({ email: pending.email }),
      this.userModel.exists({ googleId: pending.sub }),
    ]);
    if (googleOwner) throw new ConflictException(GOOGLE_ACCOUNT_TAKEN);
    if (emailOwner) throw new ConflictException(GOOGLE_EMAIL_TAKEN);
    // The token is kept: the user can pick another name
    if (usernameOwner) throw new ConflictException(USERNAME_TAKEN);

    let user: UserDocument;
    try {
      user = await this.userModel.create({
        username,
        email: pending.email,
        googleId: pending.sub,
        ...(pending.name?.trim()
          ? { displayName: pending.name.trim().slice(0, 50) }
          : {}),
        emailVerifiedAt: new Date(),
      });
    } catch (err: unknown) {
      // A concurrent registration took the name, the email or the Google account
      if (isDuplicateKeyError(err)) throw new ConflictException(USERNAME_TAKEN);
      throw err;
    }
    await this.sessionService.deleteKey(key);
    return this.authService.finishLogin(user, userAgent, ipAddress);
  }

  // Sign-in with an email that already has an account (rules in the class comment)
  private async linkByEmail(
    user: {
      _id: Types.ObjectId;
      googleId?: string;
      emailVerifiedAt?: Date;
    },
    identity: GoogleIdentity,
  ) {
    if (user.googleId)
      throw new ConflictException(GOOGLE_EMAIL_LINKED_ELSEWHERE);
    if (!isGoogleAuthoritative(identity)) {
      throw new ConflictException(GOOGLE_EMAIL_TAKEN);
    }
    if (!user.emailVerifiedAt) {
      throw new ConflictException(GOOGLE_EMAIL_UNVERIFIED_ACCOUNT);
    }
    let modifiedCount: number;
    try {
      ({ modifiedCount } = await this.userModel.updateOne(
        {
          _id: user._id,
          email: identity.email,
          googleId: { $exists: false },
          emailVerifiedAt: { $type: 'date' },
        },
        { $set: { googleId: identity.sub } },
      ));
    } catch (err: unknown) {
      // The Google account was linked elsewhere meanwhile
      if (isDuplicateKeyError(err))
        throw new ConflictException(GOOGLE_ACCOUNT_TAKEN);
      throw err;
    }
    if (modifiedCount === 0) {
      // Changed meanwhile: fine only if a concurrent sign-in linked this very Google account
      const linked = await this.userModel.exists({
        _id: user._id,
        googleId: identity.sub,
      });
      if (!linked) throw new ConflictException(GOOGLE_EMAIL_LINKED_ELSEWHERE);
      return;
    }
    await announceOwnProfileChanged(
      this.userModel,
      this.realtimeService,
      user._id,
    );
  }

  // Settings: link a Google account to the signed-in account (its password confirms it)
  async link(userId: string, credential: string, currentPassword: string) {
    const user = await this.loadOwn(userId);
    if (user.googleId) {
      throw new BadRequestException('Tài khoản đã liên kết với Google');
    }
    await this.assertPassword(userId, user.password, currentPassword);
    const identity = await this.googleIdToken.verify(credential);
    if (await this.userModel.exists({ googleId: identity.sub })) {
      throw new ConflictException(GOOGLE_ACCOUNT_TAKEN);
    }
    const sameEmail = identity.email === user.email;
    try {
      const { modifiedCount } = await this.userModel.updateOne(
        { _id: user._id, googleId: { $exists: false } },
        {
          $set: {
            googleId: identity.sub,
            // Google has verified this very address
            ...(sameEmail && !user.emailVerifiedAt
              ? { emailVerifiedAt: new Date() }
              : {}),
          },
        },
      );
      if (modifiedCount === 0) {
        throw new BadRequestException('Tài khoản đã liên kết với Google');
      }
    } catch (err: unknown) {
      if (isDuplicateKeyError(err))
        throw new ConflictException(GOOGLE_ACCOUNT_TAKEN);
      throw err;
    }
    await announceOwnProfileChanged(
      this.userModel,
      this.realtimeService,
      user._id,
    );
    return { message: 'Đã liên kết Google', googleLinked: true };
  }

  // Only with a password left to sign in with
  async unlink(userId: string, currentPassword: string) {
    const user = await this.loadOwn(userId);
    if (!user.googleId) {
      throw new BadRequestException('Tài khoản chưa liên kết Google');
    }
    if (!user.password) {
      throw new BadRequestException(
        'Hãy đặt mật khẩu trước khi hủy liên kết Google',
      );
    }
    await this.assertPassword(userId, user.password, currentPassword);
    await this.userModel.updateOne(
      { _id: user._id },
      { $unset: { googleId: '' } },
    );
    await announceOwnProfileChanged(
      this.userModel,
      this.realtimeService,
      user._id,
    );
    return { message: 'Đã hủy liên kết Google', googleLinked: false };
  }

  private async loadOwn(userId: string) {
    if (!Types.ObjectId.isValid(userId)) {
      throw new BadRequestException('User ID không hợp lệ');
    }
    const user = await this.userModel
      .findById(userId)
      .select('+password +googleId email emailVerifiedAt')
      .lean<{
        _id: Types.ObjectId;
        email: string;
        password?: string;
        googleId?: string;
        emailVerifiedAt?: Date;
      }>();
    if (!user) throw new NotFoundException('User không tồn tại');
    return user;
  }

  private async assertPassword(
    userId: string,
    hash: string | undefined,
    password: string,
  ) {
    const isMatch = await this.attemptLimit.check(
      [this.attemptLimit.currentPassword(userId)],
      async () =>
        !!hash &&
        typeof password === 'string' &&
        (await bcrypt.compare(password, hash)),
    );
    if (!isMatch) {
      throw new BadRequestException('Mật khẩu hiện tại không đúng');
    }
  }

  // From the email's local part, made valid and free; the user can change it
  private async suggestUsername(email: string): Promise<string> {
    let base = email
      .split('@')[0]
      .toLowerCase()
      .replace(/[^a-z0-9_]/g, '')
      .slice(0, 24);
    if (base.length < 3 || usernameProblem(base))
      base = `user${base}`.slice(0, 24);
    for (let i = 0; i < 5; i++) {
      const candidate =
        i === 0 ? base : `${base}${crypto.randomInt(100, 10_000)}`.slice(0, 30);
      if (
        !usernameProblem(candidate) &&
        !(await this.userModel.exists({ username: candidate }))
      ) {
        return candidate;
      }
    }
    return '';
  }
}
