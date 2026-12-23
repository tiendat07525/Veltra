import {
  IsBoolean,
  IsIn,
  IsObject,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { RINGTONES } from '../../users/schemas/user.schema';
import type { Ringtone } from '../../users/schemas/user.schema';

export class NotificationSettingsDto {
  @IsOptional()
  @IsBoolean()
  browser?: boolean;

  @IsOptional()
  @IsBoolean()
  sound?: boolean;

  @IsOptional()
  @IsBoolean()
  doNotDisturb?: boolean;

  @IsOptional()
  @IsIn(RINGTONES)
  ringtone?: Ringtone;
}

export class ChatSettingsDto {
  @IsOptional()
  @IsBoolean()
  enterToSend?: boolean;
}

export class CallSettingsDto {
  // true = agreed, false = refused / turned off; "never asked" is not something to set
  @IsOptional()
  @IsBoolean()
  emotion?: boolean;
}

// Partial update: only the fields sent change. Muted conversations have their own routes.
export class UpdateSettingsDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationSettingsDto)
  notifications?: NotificationSettingsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ChatSettingsDto)
  chat?: ChatSettingsDto;

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => CallSettingsDto)
  call?: CallSettingsDto;
}
