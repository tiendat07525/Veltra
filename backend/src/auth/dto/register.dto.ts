import { IsEmail, IsNotEmpty } from 'class-validator';
import { IsNewPassword, IsNewUsername } from './credential-rules';
import { IsCaptchaToken } from './captcha-token';

export class RegisterDto {
  @IsNewUsername()
  username: string;

  @IsEmail()
  @IsNotEmpty()
  email: string;

  @IsNewPassword()
  password: string;

  @IsCaptchaToken()
  captchaToken?: string;
}
