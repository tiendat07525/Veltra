import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { RegisterDto } from './dto/register.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from 'src/users/users.service';
import { LoginDto } from './dto/login.dto';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { SessionService } from './session.service';
import { RealtimeService } from 'src/realtime/realtime.service';
import { forwardRef, Inject } from '@nestjs/common';
import { Types } from 'mongoose';
import { isDuplicateKeyError } from '../common/mongo-errors';
import { TwoFactorService } from './two-factor/two-factor.service';
import { AttemptLimitService } from './attempt-limit.service';
import { CaptchaService } from './captcha.service';
import { EmailVerificationService } from './email-verification.service';

// Same message for every conflict so the response does not reveal which field is taken
const REGISTER_CONFLICT_MESSAGE = 'Email hoặc username đã được sử dụng';

// User fields that go into the JWT payload and the Redis session
export interface SessionUser {
  _id: Types.ObjectId;
  email: string;
  username: string;
  phone?: string;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly sessionService: SessionService,
    @Inject(forwardRef(() => RealtimeService))
    private readonly realtimeService: RealtimeService,
    private readonly twoFactorService: TwoFactorService,
    private readonly attemptLimit: AttemptLimitService,
    private readonly captcha: CaptchaService,
    private readonly emailVerification: EmailVerificationService,
  ) {}

  async register(registerDto: RegisterDto, ipAddress?: string) {
    await this.captcha.verify(registerDto.captchaToken, 'register', ipAddress);
    // Always run both lookups so response time does not depend on which one matched
    const [emailOwner, usernameOwner] = await Promise.all([
      this.usersService.findByEmail(registerDto.email),
      this.usersService.findByUsername(registerDto.username),
    ]);
    if (emailOwner || usernameOwner) {
      throw new ConflictException(REGISTER_CONFLICT_MESSAGE);
    }

    const hashedPassword = await bcrypt.hash(registerDto.password, 10);
    let created: Awaited<ReturnType<UsersService['create']>>;
    try {
      created = await this.usersService.create({
        username: registerDto.username,
        email: registerDto.email,
        password: hashedPassword,
      });
    } catch (err: unknown) {
      // Two concurrent registrations raced past the lookups; the unique index caught it
      if (isDuplicateKeyError(err)) {
        throw new ConflictException(REGISTER_CONFLICT_MESSAGE);
      }
      throw err;
    }
    // Not blocking: a mail that fails can be sent again from the reminder after signing in
    const emailVerificationSent =
      await this.emailVerification.sendAfterRegister(String(created.data._id));
    return { ...created, emailVerificationSent };
  }

  async login(loginDto: LoginDto, userAgent?: string, ipAddress?: string) {
    // Before any password check: a bot without a token never reaches the counters
    await this.captcha.verify(loginDto.captchaToken, 'login', ipAddress);
    const user = await this.usersService.findByUsernameWithPassword(
      loginDto.username,
    );
    const fromIp = this.attemptLimit.loginFromIp(loginDto.username, ipAddress);

    // Unknown usernames are counted like existing ones: a 429 reveals nothing
    const isMatch = await this.attemptLimit.check(
      [fromIp, this.attemptLimit.login(loginDto.username)],
      async () => {
        // An account made with Google may have no password: no password sign-in then
        const hash = user?.password;
        return !!hash && (await bcrypt.compare(loginDto.password, hash));
      },
    );
    if (!user || !isMatch) {
      throw new UnauthorizedException('Username hoặc mật khẩu không chính xác');
    }

    const result = await this.finishLogin(user, userAgent, ipAddress);
    if (!('twoFactorRequired' in result)) await this.attemptLimit.clear(fromIp);
    return result;
  }

  /**
   * The identity is proven (password or Google): 2FA off → a session; 2FA on → no session yet
   * (other devices stay signed in), a one-time challenge and a code mailed to the account.
   */
  async finishLogin(user: SessionUser, userAgent?: string, ipAddress?: string) {
    if (await this.twoFactorService.isEnabled(user._id)) {
      const challenge = await this.twoFactorService.createLoginChallenge(user);
      return {
        message: 'Cần mã xác thực 2 bước',
        twoFactorRequired: true as const,
        ...challenge,
      };
    }
    return this.createSessionAndTokens(user, userAgent, ipAddress);
  }

  // "Gửi lại mã" on the second login step
  resendTwoFactorCode(challengeToken: string) {
    return this.twoFactorService.resendLoginCode(challengeToken);
  }

  // Second step of a 2FA login: the challenge from login + the code from the email
  async completeTwoFactorLogin(
    challengeToken: string,
    code: string,
    userAgent?: string,
    ipAddress?: string,
  ) {
    const userId = await this.twoFactorService.completeLoginChallenge(
      challengeToken,
      code,
    );
    const user = await this.usersService.findByIdWithPassword(userId);
    if (!user) {
      throw new UnauthorizedException('Người dùng không tồn tại');
    }
    await this.attemptLimit.clear(
      this.attemptLimit.loginFromIp(user.username, ipAddress),
    );
    return this.createSessionAndTokens(user, userAgent, ipAddress);
  }

  async refresh(
    refreshTokenString: string,
    _userAgent?: string,
    _ipAddress?: string,
  ) {
    if (!refreshTokenString) {
      throw new UnauthorizedException('Token không hợp lệ');
    }

    const parts = refreshTokenString.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Token không hợp lệ');
    }
    const [userId, sessionId, rawToken] = parts;

    const session = await this.sessionService.getSession(userId, sessionId);
    if (!session) {
      throw new UnauthorizedException(
        'Phiên đăng nhập không tồn tại hoặc đã hết hạn',
      );
    }

    // Absolute session lifetime: never refresh past expiresAt (REST and socket already reject it)
    const expiresAtMs = session.expiresAt
      ? new Date(session.expiresAt).getTime()
      : null;
    if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
      await this.sessionService.revokeSession(userId, sessionId);
      throw new UnauthorizedException('Phiên đăng nhập đã hết hạn');
    }

    const isMatch = await this.verifyTokenHash(
      rawToken,
      session.refreshTokenHash,
    );
    let isPreviousMatch = false;

    if (!isMatch && session.previousRefreshTokenHash && session.rotatedAt) {
      const rotatedAtTime = new Date(session.rotatedAt).getTime();
      const now = Date.now();
      if (now - rotatedAtTime <= 15000) {
        // 15 seconds grace period
        isPreviousMatch = await this.verifyTokenHash(
          rawToken,
          session.previousRefreshTokenHash,
        );
      }
    }

    if (!isMatch && !isPreviousMatch) {
      // Token theft detected! Revoke all sessions for this user.
      await this.sessionService.revokeAllUserSessions(userId);
      this.realtimeService.disconnectUser(userId);
      throw new UnauthorizedException(
        'Phát hiện đánh cắp token, tất cả phiên bị hủy',
      );
    }

    // Read before rotating: a database error then leaves the cookie valid for a retry
    const user = await this.findSessionUser(userId);

    // Grace-period requests only get a new access token: the browser cookie
    // already holds the token rotated by the concurrent request, so it must
    // not be rotated (or overwritten) again. null => keep the current cookie.
    let newRefreshTokenString: string | null = null;

    if (isMatch) {
      // Generate new token for rotation using SHA-256 digest
      const newRawToken = crypto.randomBytes(32).toString('hex');
      const newRefreshTokenHash = this.hashRefreshToken(newRawToken);

      // Keep the Redis TTL aligned with expiresAt; rotation must not extend the session
      const ttlSeconds =
        expiresAtMs !== null
          ? Math.ceil((expiresAtMs - Date.now()) / 1000)
          : 7 * 24 * 60 * 60; // 7 days (legacy session without expiresAt)

      const rotation = await this.sessionService.rotateSessionToken(
        userId,
        sessionId,
        session.refreshTokenHash,
        newRefreshTokenHash,
        ttlSeconds,
        new Date().toISOString(),
      );

      if (rotation === 'failed') {
        throw new UnauthorizedException('Xung đột refresh token');
      }
      if (rotation === 'rotated') {
        newRefreshTokenString = `${userId}.${sessionId}.${newRawToken}`;
      }
    }

    const payload = {
      id: user._id.toString(),
      email: user.email,
      username: user.username,
      phone: user.phone,
      sessionId,
    };

    const newAccessToken = await this.jwtService.signAsync(payload);

    return {
      accessToken: newAccessToken,
      refreshTokenString: newRefreshTokenString,
    };
  }

  /**
   * Checks the current password, stores the new one, then signs out every session
   * (other devices and sockets included) and opens a new one for this client.
   */
  async changePassword(
    userId: string,
    dto: ChangePasswordDto,
    userAgent?: string,
    ipAddress?: string,
  ) {
    const user = await this.usersService.findByIdWithPassword(userId);
    if (!user) {
      throw new UnauthorizedException('Người dùng không tồn tại');
    }

    const currentHash = user.password;
    if (currentHash) {
      const currentPassword = dto.currentPassword;
      if (!currentPassword) {
        throw new BadRequestException('Cần mật khẩu hiện tại');
      }
      const isMatch = await this.attemptLimit.check(
        [this.attemptLimit.currentPassword(userId)],
        () => bcrypt.compare(currentPassword, currentHash),
      );
      if (!isMatch) {
        throw new BadRequestException('Mật khẩu hiện tại không đúng');
      }
      if (await bcrypt.compare(dto.newPassword, currentHash)) {
        throw new BadRequestException(
          'Mật khẩu mới phải khác mật khẩu hiện tại',
        );
      }
    }
    // A code from the email too when 2FA is on, and always when the account has no password
    // yet (made with Google). Checked last, so a wrong password does not use it up.
    if (!currentHash || (await this.twoFactorService.isEnabled(user._id))) {
      const code = dto.code;
      if (!code) {
        throw new BadRequestException('Cần mã xác thực gửi qua email');
      }
      if (
        !(await this.twoFactorService.verifySettingsCode(
          userId,
          'password',
          code,
        ))
      ) {
        throw new BadRequestException('Mã xác thực không đúng hoặc đã hết hạn');
      }
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 10);
    await this.usersService.setPasswordHash(userId, passwordHash);

    // Same as a login: revokes every session and disconnects every socket first
    const { accessToken, refreshTokenString } =
      await this.createSessionAndTokens(user, userAgent, ipAddress);

    return {
      message: currentHash
        ? 'Đổi mật khẩu thành công'
        : 'Đặt mật khẩu thành công',
      accessToken,
      refreshTokenString,
    };
  }

  // The current session as shown in the settings (no token hashes, no IP)
  async getCurrentSession(userId: string, sessionId: string) {
    const session = await this.sessionService.getSession(userId, sessionId);
    if (!session) {
      throw new NotFoundException('Phiên đăng nhập không tồn tại');
    }
    return {
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      userAgent: session.userAgent ?? null,
    };
  }

  async logout(userId: string, sessionId: string) {
    await this.sessionService.revokeSession(userId, sessionId);
    this.realtimeService.disconnectSession(sessionId);
  }

  /**
   * Computes SHA-256 hex digest for high-entropy refresh tokens.
   */
  hashRefreshToken(token: string): string {
    return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
  }

  /**
   * Verifies refresh token against stored digest using constant-time comparison.
   * Seamlessly supports legacy bcrypt hashes for zero-downtime migration.
   */
  async verifyTokenHash(
    rawToken: string,
    storedHash?: string,
  ): Promise<boolean> {
    if (!storedHash || !rawToken) {
      return false;
    }

    // Transitional migration support: Check if storedHash is legacy bcrypt ($2a$, $2b$, $2y$)
    if (
      storedHash.startsWith('$2a$') ||
      storedHash.startsWith('$2b$') ||
      storedHash.startsWith('$2y$')
    ) {
      try {
        return await bcrypt.compare(rawToken, storedHash);
      } catch {
        return false;
      }
    }

    // High-entropy token: SHA-256 digest comparison using constant-time comparison
    const computedHash = this.hashRefreshToken(rawToken);
    const computedBuffer = Buffer.from(computedHash, 'utf8');
    const storedBuffer = Buffer.from(storedHash, 'utf8');

    if (computedBuffer.length !== storedBuffer.length) {
      return false;
    }

    return crypto.timingSafeEqual(computedBuffer, storedBuffer);
  }

  // findOne throws 404 for a missing user; the client only signs out on 401.
  // Database errors keep their own status so an outage does not sign users out.
  private async findSessionUser(userId: string): Promise<SessionUser> {
    try {
      return await this.usersService.findOne(userId);
    } catch (err: unknown) {
      if (err instanceof NotFoundException) {
        throw new UnauthorizedException('Người dùng không tồn tại');
      }
      throw err;
    }
  }

  private async createSessionAndTokens(
    user: SessionUser,
    userAgent?: string,
    ipAddress?: string,
  ) {
    const userId = user._id.toString();

    // ENFORCE SINGLE ACTIVE SESSION: Revoke all existing sessions for this user
    await this.sessionService.revokeAllUserSessions(userId);
    this.realtimeService.disconnectUser(userId);

    const sessionId = crypto.randomUUID();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const refreshTokenHash = this.hashRefreshToken(rawToken);

    const refreshTokenString = `${userId}.${sessionId}.${rawToken}`;

    const payload = {
      id: userId,
      email: user.email,
      username: user.username,
      phone: user.phone,
      sessionId,
    };

    const accessToken = await this.jwtService.signAsync(payload);

    await this.sessionService.createSession(
      user._id.toString(),
      sessionId,
      {
        userId: user._id.toString(),
        sessionId,
        refreshTokenHash,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
        userAgent,
        ipAddress,
      },
      7 * 24 * 60 * 60, // 7 days in seconds
    );

    return {
      message: 'Đăng nhập thành công',
      accessToken,
      refreshTokenString,
    };
  }
}
