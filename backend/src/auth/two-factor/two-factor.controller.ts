import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../jwt-auth.guard';
import type { AuthenticatedRequest } from '../authenticated-request';
import { TwoFactorService } from './two-factor.service';
import { SendTwoFactorCodeDto, TwoFactorCodeDto } from './dto/two-factor.dto';

const SENSITIVE = { default: { limit: 5, ttl: 60000 } };

// Two-step verification by email code, for the signed-in user (Settings → Bảo mật)
@Controller('auth/2fa')
@UseGuards(JwtAuthGuard)
export class TwoFactorController {
  constructor(private readonly twoFactorService: TwoFactorService) {}

  @Get()
  status(@Req() req: AuthenticatedRequest) {
    return this.twoFactorService.status(req.user.id);
  }

  // Mails a code for turning 2FA on / off or for changing the password
  @Post('code')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  sendCode(
    @Body() dto: SendTwoFactorCodeDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.twoFactorService.sendSettingsCode(
      req.user.id,
      dto.purpose,
      dto.currentPassword,
    );
  }

  @Post('enable')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  enable(@Body() dto: TwoFactorCodeDto, @Req() req: AuthenticatedRequest) {
    return this.twoFactorService.enable(req.user.id, dto.code);
  }

  @Post('disable')
  @HttpCode(HttpStatus.OK)
  @Throttle(SENSITIVE)
  disable(@Body() dto: TwoFactorCodeDto, @Req() req: AuthenticatedRequest) {
    return this.twoFactorService.disable(req.user.id, dto.code);
  }
}
