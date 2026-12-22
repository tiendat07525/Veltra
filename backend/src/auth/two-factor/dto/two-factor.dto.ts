import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import type { SettingsPurpose } from '../two-factor.service';

// A 6-digit code; spaces / hyphens are ignored later
export const TWO_FACTOR_CODE_MAX_LENGTH = 20;

export class SendTwoFactorCodeDto {
  @IsIn(['enable', 'disable', 'password'])
  purpose: SettingsPurpose;

  // Required when the account has a password (checked in the service)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  currentPassword?: string;
}

export class TwoFactorCodeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(TWO_FACTOR_CODE_MAX_LENGTH)
  code: string;
}

export class LoginChallengeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  challengeToken: string;
}

export class LoginTwoFactorDto extends LoginChallengeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(TWO_FACTOR_CODE_MAX_LENGTH)
  code: string;
}
