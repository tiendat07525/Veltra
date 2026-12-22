import { applyDecorators } from '@nestjs/common';
import { IsOptional, IsString, MaxLength } from 'class-validator';

// Cloudflare Turnstile token; required by CaptchaService when TURNSTILE_SECRET_KEY is set
export const IsCaptchaToken = () =>
  applyDecorators(IsOptional(), IsString(), MaxLength(2048));
