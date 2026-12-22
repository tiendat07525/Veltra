import { IsOptional, IsString, MaxLength } from 'class-validator';
import { TWO_FACTOR_CODE_MAX_LENGTH } from '../two-factor/dto/two-factor.dto';
import { IsNewPassword } from './credential-rules';

export class ChangePasswordDto {
  // Required when the account has a password (an account made with Google may not)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  currentPassword?: string;

  // Same rule as registration
  @IsNewPassword()
  newPassword: string;

  // The code from POST /auth/2fa/code { purpose: 'password' }: required when 2FA is on, or
  // when the account has no password yet
  @IsOptional()
  @IsString()
  @MaxLength(TWO_FACTOR_CODE_MAX_LENGTH)
  code?: string;
}
