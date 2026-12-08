import { type Role, roleSchema } from '@facilitu/contracts';
import { Inject, Injectable } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import type { AuthContext } from './auth.context.js';
import { randomToken, sha256, signJwt, verifyJwt } from './crypto.js';

export interface AccessToken {
  token: string;
  expiresAt: Date;
}

/**
 * A refresh token is a bearer credential the client keeps (an httpOnly cookie on the web, secure
 * storage on native) and presents as is; the server keeps only the SHA-256 of its random part.
 */
export interface IssuedRefreshToken {
  /** `<sessionId>.<random>`, handed to the client once. */
  token: string;
  /** What the database keeps. */
  hash: string;
}

/** How long the second-step (MFA) proof stays valid. */
const SECOND_STEP_TTL_SECONDS = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TokenService {
  constructor(@Inject(APP_CONFIG) private readonly config: Env) {}

  issueAccess(context: AuthContext, now = Date.now()): AccessToken {
    const issuedAt = Math.floor(now / 1000);
    const expiresAtSeconds = issuedAt + this.config.ACCESS_TOKEN_TTL_SECONDS;
    const token = signJwt(
      {
        typ: 'access',
        sub: context.userId,
        sid: context.sessionId,
        wid: context.workspaceId,
        role: context.role,
        iat: issuedAt,
        exp: expiresAtSeconds,
      },
      this.config.AUTH_SECRET,
    );
    return { token, expiresAt: new Date(expiresAtSeconds * 1000) };
  }

  verifyAccess(token: string): AuthContext | null {
    const payload = verifyJwt(token, this.config.AUTH_SECRET);
    if (!payload || payload.typ !== 'access') return null;
    const { sub, sid, wid, role } = payload;
    if (typeof sub !== 'string' || typeof sid !== 'string') return null;
    const workspaceId = typeof wid === 'string' ? wid : null;
    const parsedRole = roleSchema.safeParse(role);
    const resolvedRole: Role | null = workspaceId && parsedRole.success ? parsedRole.data : null;
    return { userId: sub, sessionId: sid, workspaceId, role: resolvedRole };
  }

  /**
   * Proof that the password (or a social sign-in) passed, valid for a few minutes while the
   * person types the second-step code. Never accepted as an access token: `typ` differs.
   */
  issueMfa(userId: string, workspaceId: string | null, now = Date.now()): string {
    const issuedAt = Math.floor(now / 1000);
    return signJwt(
      {
        typ: 'mfa',
        sub: userId,
        wid: workspaceId,
        iat: issuedAt,
        exp: issuedAt + SECOND_STEP_TTL_SECONDS,
      },
      this.config.AUTH_SECRET,
    );
  }

  verifyMfa(token: string): { userId: string; workspaceId: string | null } | null {
    const payload = verifyJwt(token, this.config.AUTH_SECRET);
    if (!payload || payload.typ !== 'mfa' || typeof payload.sub !== 'string') return null;
    return {
      userId: payload.sub,
      workspaceId: typeof payload.wid === 'string' ? payload.wid : null,
    };
  }

  newRefreshToken(sessionId: string): IssuedRefreshToken {
    const randomPart = randomToken();
    return { token: `${sessionId}.${randomPart}`, hash: sha256(randomPart) };
  }

  /** Splits a refresh token into its session id and the hash of its random part. */
  parseRefresh(token: string): { sessionId: string; hash: string } | null {
    const dot = token.indexOf('.');
    if (dot <= 0) return null;
    const sessionId = token.slice(0, dot);
    const randomPart = token.slice(dot + 1);
    if (!UUID.test(sessionId) || randomPart.length < 20) return null;
    return { sessionId, hash: sha256(randomPart) };
  }
}
