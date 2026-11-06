import type { Role } from '@facilitoo/contracts';
import { createParamDecorator, type ExecutionContext, SetMetadata } from '@nestjs/common';

import { ApiException } from '../errors/api.exception.js';

/** Who is calling, taken from a verified access token. Never from the request body (ADR 0004). */
export interface AuthContext {
  userId: string;
  sessionId: string;
  /** Active workspace of the session; null when the user belongs to none. */
  workspaceId: string | null;
  role: Role | null;
}

/** An AuthContext with a workspace, as `@MinRole` guarantees. */
export interface WorkspaceAuth extends AuthContext {
  workspaceId: string;
  role: Role;
}

/** The part of the Express request the API reads. */
export interface ApiRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
  method: string;
  auth?: AuthContext;
}

export const IS_PUBLIC = 'facilitoo:isPublic';
export const MIN_ROLE = 'facilitoo:minRole';

/** The route answers without a session (login, health, webhooks, invite previews). */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/**
 * The route needs an active workspace and at least this role there (VIEWER < MEMBER < ADMIN <
 * OWNER). Without it, authenticated routes only need a signed-in user.
 */
export const MinRole = (role: Role) => SetMetadata(MIN_ROLE, role);

/** The verified caller. Throws when the route is public and nobody signed in. */
export const CurrentAuth = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<ApiRequest>();
  if (!request.auth) throw new ApiException('UNAUTHORIZED');
  return request.auth;
});

/** Client metadata stored with a session. */
export interface ClientMeta {
  ip: string;
  userAgent: string | null;
  /** Native apps receive tokens in the body instead of cookies. */
  native: boolean;
}

export const Client = createParamDecorator((_: unknown, context: ExecutionContext): ClientMeta => {
  const request = context.switchToHttp().getRequest<ApiRequest>();
  const userAgent = request.headers['user-agent'];
  return {
    ip: request.ip ?? 'unknown',
    userAgent: typeof userAgent === 'string' ? userAgent.slice(0, 200) : null,
    native: request.headers['x-facilitoo-client'] === 'native',
  };
});
