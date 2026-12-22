import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { ChangePasswordDto } from './dto/change-password.dto';
import {
  LoginChallengeDto,
  LoginTwoFactorDto,
} from './two-factor/dto/two-factor.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { AuthService } from './auth.service';
import { EmailVerificationService } from './email-verification.service';
import { refreshCookieOptions, setRefreshCookie } from './refresh-cookie';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { AuthenticatedRequest } from './authenticated-request';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly emailVerification: EmailVerificationService,
  ) {}

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  register(@Body() registerDto: RegisterDto, @Req() req: Request) {
    return this.authService.register(registerDto, req.ip);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async login(
    @Body() loginDto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const userAgent = req.headers['user-agent'];
    const ipAddress = req.ip;

    const result = await this.authService.login(loginDto, userAgent, ipAddress);

    // 2FA on: no cookie yet, the client answers with POST /auth/login/2fa
    if ('twoFactorRequired' in result) {
      return result;
    }

    setRefreshCookie(res, result.refreshTokenString);

    return { message: result.message, accessToken: result.accessToken };
  }

  // A new code for the second login step (the previous one stops working)
  @Post('login/2fa/resend')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  resendTwoFactorCode(@Body() dto: LoginChallengeDto) {
    return this.authService.resendTwoFactorCode(dto.challengeToken);
  }

  @Post('login/2fa')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async loginTwoFactor(
    @Body() dto: LoginTwoFactorDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const userAgent = req.headers['user-agent'];
    const ipAddress = req.ip;

    const { message, accessToken, refreshTokenString } =
      await this.authService.completeTwoFactorLogin(
        dto.challengeToken,
        dto.code,
        userAgent,
        ipAddress,
      );

    setRefreshCookie(res, refreshTokenString);

    return { message, accessToken };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 15, ttl: 60000 } })
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    // cookie-parser turns "j:{...}" cookies into objects; only a string can be a refresh token
    const cookie: unknown = req.cookies?.refreshToken;
    const refreshTokenString = typeof cookie === 'string' ? cookie : '';
    const userAgent = req.headers['user-agent'];
    const ipAddress = req.ip;

    const { accessToken, refreshTokenString: newRefreshToken } =
      await this.authService.refresh(refreshTokenString, userAgent, ipAddress);

    // Grace-period refresh returns no new token: keep the cookie already set
    if (newRefreshToken) {
      setRefreshCookie(res, newRefreshToken);
    }

    return { accessToken };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async logout(
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const userId = req.user.id;
    const sessionId = req.user.sessionId;

    if (userId && sessionId) {
      await this.authService.logout(userId, sessionId);
    }

    res.clearCookie('refreshToken', refreshCookieOptions());
    return { message: 'Đăng xuất thành công' };
  }

  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  async changePassword(
    @Body() dto: ChangePasswordDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const userAgent = req.headers['user-agent'];
    const ipAddress = req.ip;

    const { message, accessToken, refreshTokenString } =
      await this.authService.changePassword(
        req.user.id,
        dto,
        userAgent,
        ipAddress,
      );

    // The old refresh token was revoked with every session: replace the cookie
    setRefreshCookie(res, refreshTokenString);

    return { message, accessToken };
  }

  @Get('session')
  @UseGuards(JwtAuthGuard)
  async getSession(@Req() req: AuthenticatedRequest) {
    return this.authService.getCurrentSession(req.user.id, req.user.sessionId);
  }

  // The link from the verification mail (public: it may be opened while signed out)
  @Post('email/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.emailVerification.verify(dto.token);
  }

  // "Gửi lại email xác thực" from the reminder
  @Post('email/resend')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  @UseGuards(JwtAuthGuard)
  resendVerification(@Req() req: AuthenticatedRequest) {
    return this.emailVerification.send(req.user.id);
  }
}
