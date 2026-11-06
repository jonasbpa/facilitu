import type { AuthResponse } from '@facilitoo/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { ClientMeta } from './auth.context.js';
import type { IssuedSession } from './auth.service.js';
import {
  ACCESS_COOKIE,
  accessCookieOptions,
  clearAuthCookies,
  type CookieResponse,
  REFRESH_COOKIE,
  refreshCookieOptions,
} from './cookies.js';
import type { AccessToken } from './token.service.js';

/** Writes session tokens to the response: httpOnly cookies for the web, the body for native. */
@Injectable()
export class SessionCookies {
  constructor(@Inject(APP_CONFIG) private readonly config: Env) {}

  /** Secure cookies need HTTPS; development runs on http://localhost. */
  private get secure(): boolean {
    return this.config.NODE_ENV === 'production';
  }

  setSession(response: CookieResponse, issued: IssuedSession, client: ClientMeta): AuthResponse {
    this.setAccess(response, issued.access);
    response.cookie(
      REFRESH_COOKIE,
      issued.refreshToken,
      refreshCookieOptions(this.secure, issued.sessionExpiresAt.getTime() - Date.now()),
    );
    if (!client.native) return issued.me;
    return {
      ...issued.me,
      tokens: {
        accessToken: issued.access.token,
        refreshToken: issued.refreshToken,
        accessTokenExpiresAt: issued.access.expiresAt.toISOString(),
      },
    };
  }

  setAccess(response: CookieResponse, access: AccessToken): void {
    response.cookie(
      ACCESS_COOKIE,
      access.token,
      accessCookieOptions(this.secure, access.expiresAt.getTime() - Date.now()),
    );
  }

  clear(response: CookieResponse): void {
    clearAuthCookies(response, this.secure);
  }
}
