import { IsNotEmpty, IsString, MaxLength } from 'class-validator';
import { IsNewUsername } from '../../dto/credential-rules';

// Google ID tokens are ~1–2 KB
export class GoogleCredentialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(4096)
  credential: string;
}

export class GoogleRegisterDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  signupToken: string;

  @IsNewUsername()
  username: string;
}

export class GoogleLinkDto extends GoogleCredentialDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  currentPassword: string;
}

export class GoogleUnlinkDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  currentPassword: string;
}
