import {
  type LoginResponse,
  type MeResponse,
  oauthExchangeRequestSchema,
  type OAuthProviderName,
  oauthProviderSchema,
  oauthStartRequestSchema,
} from '@facilitu/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { z } from 'zod';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import {
  type ApiRequest,
  type AuthContext,
  Client,
  type ClientMeta,
  CurrentAuth,
  Public,
} from './auth.context.js';
import { AuthService } from './auth.service.js';
import { type CookieResponse, readCookie } from './cookies.js';
import { OAUTH_COOKIE_PATH, OAUTH_NONCE_COOKIE, OAuthService } from './oauth.service.js';
import { SessionCookies } from './session-cookies.service.js';

/** The part of the Express response used for the browser hops. */
interface RedirectResponse extends CookieResponse {
  redirect(status: number, url: string): void;
  setHeader(name: string, value: string): unknown;
}

const providerPipe = new ZodValidationPipe(oauthProviderSchema);

@Controller('auth/oauth')
export class OAuthController {
  constructor(
    private readonly socialSignIn: OAuthService,
    private readonly auth: AuthService,
    private readonly cookies: SessionCookies,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  private get secure(): boolean {
    return this.config.NODE_ENV === 'production';
  }

  /** Which buttons to show. */
  @Public()
  @Get('providers')
  providers(): { providers: OAuthProviderName[] } {
    return { providers: this.socialSignIn.configured() };
  }

  /** Answered like a login: a session, or a second-step challenge. */
  @Public()
  @Post('exchange')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async exchange(
    @Body(new ZodValidationPipe(oauthExchangeRequestSchema))
    body: z.infer<typeof oauthExchangeRequestSchema>,
    @Client() client: ClientMeta,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<LoginResponse> {
    const result = await this.socialSignIn.exchange(body.code, client);
    if ('mfaRequired' in result) return result;
    return this.cookies.setSession(response, result, client);
  }

  /** The URL to open. Public for sign-in; linking uses the caller's session. */
  @Public()
  @Post(':provider/url')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  async url(
    @Param('provider', providerPipe) provider: OAuthProviderName,
    @Body(new ZodValidationPipe(oauthStartRequestSchema))
    body: z.infer<typeof oauthStartRequestSchema>,
    @Req() request: ApiRequest,
    @Client() client: ClientMeta,
  ): Promise<{ url: string }> {
    return { url: await this.socialSignIn.startUrl(provider, body, request.auth, client) };
  }

  @Public()
  @Get(':provider/start')
  async start(
    @Param('provider', providerPipe) provider: OAuthProviderName,
    @Query('state') state: string | undefined,
    @Res() response: RedirectResponse,
  ): Promise<void> {
    const { redirect, nonce } = await this.socialSignIn.begin(provider, state ?? '');
    response.cookie(OAUTH_NONCE_COOKIE, nonce, {
      httpOnly: true,
      secure: this.secure,
      // Lax: the provider's redirect back is a top-level GET, which carries Lax cookies.
      sameSite: 'lax',
      path: OAUTH_COOKIE_PATH,
      maxAge: 600_000,
    });
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(HttpStatus.FOUND, redirect);
  }

  @Public()
  @Get(':provider/callback')
  async callback(
    @Param('provider', providerPipe) provider: OAuthProviderName,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('error') error: string | undefined,
    @Req() request: ApiRequest,
    @Res() response: RedirectResponse,
  ): Promise<void> {
    const nonce = readCookie(request.headers.cookie, OAUTH_NONCE_COOKIE);
    const target = await this.socialSignIn.callback(provider, { code, state, error }, nonce);
    response.clearCookie(OAUTH_NONCE_COOKIE, {
      httpOnly: true,
      secure: this.secure,
      sameSite: 'lax',
      path: OAUTH_COOKIE_PATH,
    });
    response.setHeader('Cache-Control', 'no-store');
    response.redirect(HttpStatus.FOUND, target);
  }

  @Delete(':provider')
  async unlink(
    @CurrentAuth() auth: AuthContext,
    @Param('provider', providerPipe) provider: OAuthProviderName,
  ): Promise<MeResponse> {
    await this.socialSignIn.unlink(auth.userId, provider);
    return this.auth.me(auth);
  }
}
