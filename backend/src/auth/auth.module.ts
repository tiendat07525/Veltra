import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { UsersModule } from 'src/users/users.module';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { JwtStrategy } from './jwt.strategy';
import { PassportModule } from '@nestjs/passport';
import { SessionService } from './session.service';
import { AttemptLimitService } from './attempt-limit.service';
import { RealtimeModule } from 'src/realtime/realtime.module';
import { forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from 'src/users/schemas/user.schema';
import { MailModule } from 'src/mail/mail.module';
import { TwoFactorController } from './two-factor/two-factor.controller';
import { TwoFactorService } from './two-factor/two-factor.service';
import { CaptchaService } from './captcha.service';
import { EmailVerificationService } from './email-verification.service';
import { GoogleIdTokenService } from './google/google-id-token.service';
import { GoogleAuthService } from './google/google-auth.service';
import { GoogleController } from './google/google.controller';

@Module({
  imports: [
    ConfigModule,
    UsersModule,
    MailModule,
    // 2FA, email verification and Google read / update fields that are select: false
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    forwardRef(() => RealtimeModule),
    PassportModule.register({
      defaultStrategy: 'jwt',
    }),

    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: '15m',
        },
      }),
    }),
  ],

  controllers: [AuthController, TwoFactorController, GoogleController],

  providers: [
    AuthService,
    JwtStrategy,
    SessionService,
    AttemptLimitService,
    TwoFactorService,
    CaptchaService,
    EmailVerificationService,
    GoogleIdTokenService,
    GoogleAuthService,
  ],

  exports: [AuthService, PassportModule, JwtModule, SessionService],
})
export class AuthModule {}
