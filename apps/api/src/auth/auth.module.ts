import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { MailService } from '../mail/mail.service.js';
import { AuthController } from './auth.controller.js';
import { AuthGuard } from './auth.guard.js';
import { AuthService } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import { OAuthController } from './oauth.controller.js';
import { OAuthService } from './oauth.service.js';
import { PasskeyController } from './passkey.controller.js';
import { PasskeyService } from './passkey.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { SessionCookies } from './session-cookies.service.js';
import { TokenService } from './token.service.js';

/** Sign-up, sessions and the global AuthGuard. Global so feature modules reuse its services. */
@Global()
@Module({
  controllers: [AuthController, OAuthController, PasskeyController],
  providers: [
    AuthService,
    MfaService,
    OAuthService,
    PasskeyService,
    TokenService,
    RateLimiterService,
    SessionCookies,
    MailService,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
  exports: [AuthService, MfaService, TokenService, RateLimiterService, SessionCookies, MailService],
})
export class AuthModule {}
