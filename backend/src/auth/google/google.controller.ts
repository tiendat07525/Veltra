import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../jwt-auth.guard';
import type { AuthenticatedRequest } from '../authenticated-request';
import { setRefreshCookie } from '../refresh-cookie';
import { GoogleAuthService } from './google-auth.service';
import {
  GoogleCredentialDto,
  GoogleLinkDto,
  GoogleRegisterDto,
  GoogleUnlinkDto,
} from './dto/google.dto';

const SENSITIVE = { default: { limit: 5, ttl: 60000 } };

@Controller('auth/google')
export class GoogleController {
  constructor(private readonly googleAuth: GoogleAuthService) {}

  // A session, a two-step challenge, or "pick a username" for a new account
  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async login(
    @Body() dto: GoogleCredentialDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.googleAuth.login(
      dto.credential,
      req.headers['user-agent'],
      req.ip,
    );
    if ('refreshTokenString' in result) {
      setRefreshCookie(res, result.refreshTokenString);
      return { message: result.message, accessToken: result.accessToken };
    }
    return result;
  }

  @Post('register')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  async register(
    @Body() dto: GoogleRegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.googleAuth.register(
      dto.signupToken,
      dto.username,
      req.headers['user-agent'],
      req.ip,
    );
    if ('refreshTokenString' in result) {
      setRefreshCookie(res, result.refreshTokenString);
      return { message: result.message, accessToken: result.accessToken };
    }
    return result;
  }

  @Post('link')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  @UseGuards(JwtAuthGuard)
  link(@Body() dto: GoogleLinkDto, @Req() req: AuthenticatedRequest) {
    return this.googleAuth.link(
      req.user.id,
      dto.credential,
      dto.currentPassword,
    );
  }

  @Post('unlink')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  @UseGuards(JwtAuthGuard)
  unlink(@Body() dto: GoogleUnlinkDto, @Req() req: AuthenticatedRequest) {
    return this.googleAuth.unlink(req.user.id, dto.currentPassword);
  }
}
