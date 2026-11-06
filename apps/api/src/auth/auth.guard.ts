import { hasRole, type Role } from '@facilitoo/contracts';
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { ApiException } from '../errors/api.exception.js';
import { type ApiRequest, type AuthContext, IS_PUBLIC, MIN_ROLE } from './auth.context.js';
import { ACCESS_COOKIE, readCookie } from './cookies.js';
import { TokenService } from './token.service.js';

/** Access token from `Authorization: Bearer` (native apps) or the httpOnly cookie (web). */
export function readAccessToken(headers: ApiRequest['headers']): string | null {
  const authorization = headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    return authorization.slice('Bearer '.length).trim() || null;
  }
  return readCookie(headers.cookie, ACCESS_COOKIE);
}

/**
 * Global guard: every HTTP route needs a valid access token unless marked `@Public()`, and
 * `@MinRole()` routes also need an active workspace with at least that role.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    const request = context.switchToHttp().getRequest<ApiRequest>();

    const token = readAccessToken(request.headers);
    const auth: AuthContext | null = token ? this.tokens.verifyAccess(token) : null;
    if (auth) request.auth = auth;

    if (this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, targets)) return true;
    if (!auth) throw new ApiException('UNAUTHORIZED');

    const minimum = this.reflector.getAllAndOverride<Role | undefined>(MIN_ROLE, targets);
    if (minimum) {
      if (!auth.workspaceId) throw new ApiException('NO_WORKSPACE');
      if (!hasRole(auth.role, minimum)) throw new ApiException('FORBIDDEN');
    }
    return true;
  }
}
