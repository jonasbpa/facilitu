import { createHash, createHmac } from 'node:crypto';

import {
  NATIVE_OAUTH_CALLBACK,
  OAUTH_CALLBACK_PATH,
  type MfaChallenge,
  type OAuthProviderName,
  type OAuthStartRequest,
  type ServerErrorCode,
} from '@facilitu/contracts';
import type { OAuthProvider } from '@facilitu/db';
import { createI18n } from '@facilitu/i18n';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';
import type { AuthContext, ClientMeta } from './auth.context.js';
import { AuthService, type IssuedSession, isUniqueViolation } from './auth.service.js';
import { randomToken, sha256, signJwt, verifyJwt } from './crypto.js';
import { RateLimiterService } from './rate-limiter.service.js';

/** Who the provider says signed in. */
export interface OAuthProfile {
  id: string;
  email: string | null;
  emailVerified: boolean;
  name: string | null;
}

interface ProviderSpec {
  authorizeUrl: string;
  tokenUrl: string;
  scope: string;
  extraParams?: Record<string, string>;
  clientId: (env: Env) => string | undefined;
  clientSecret: (env: Env) => string | undefined;
  profile: (http: typeof fetch, accessToken: string) => Promise<OAuthProfile>;
}

const dbProvider: Record<OAuthProviderName, OAuthProvider> = { google: 'GOOGLE', github: 'GITHUB' };
const fromDb: Record<OAuthProvider, OAuthProviderName> = { GOOGLE: 'google', GITHUB: 'github' };

async function json(response: Response): Promise<Record<string, unknown>> {
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return (await response.json()) as Record<string, unknown>;
}

const providers: Record<OAuthProviderName, ProviderSpec> = {
  google: {
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    extraParams: { prompt: 'select_account' },
    clientId: (env) => env.GOOGLE_CLIENT_ID,
    clientSecret: (env) => env.GOOGLE_CLIENT_SECRET,
    async profile(http, accessToken) {
      const info = await json(
        await http('https://openidconnect.googleapis.com/v1/userinfo', {
          headers: { authorization: `Bearer ${accessToken}` },
        }),
      );
      return {
        id: String(info.sub),
        email: typeof info.email === 'string' ? info.email.trim().toLowerCase() : null,
        emailVerified: info.email_verified === true,
        name: typeof info.name === 'string' ? info.name : null,
      };
    },
  },
  github: {
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: 'read:user user:email',
    extraParams: { allow_signup: 'false' },
    clientId: (env) => env.GITHUB_CLIENT_ID,
    clientSecret: (env) => env.GITHUB_CLIENT_SECRET,
    async profile(http, accessToken) {
      const headers = {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/vnd.github+json',
        'user-agent': 'Facilitu',
      };
      const user = await json(await http('https://api.github.com/user', { headers }));
      const emails = (await (
        await http('https://api.github.com/user/emails', { headers })
      ).json()) as { email: string; primary: boolean; verified: boolean }[];
      const primary = Array.isArray(emails) ? emails.find((entry) => entry.primary) : undefined;
      return {
        id: String(user.id),
        email: primary ? primary.email.trim().toLowerCase() : null,
        emailVerified: primary?.verified === true,
        name:
          typeof user.name === 'string' && user.name
            ? user.name
            : typeof user.login === 'string'
              ? user.login
              : null,
      };
    },
  },
};

/** The browser cookie that ties the provider's answer to the browser that asked. */
export const OAUTH_NONCE_COOKIE = 'fc_oauth';
export const OAUTH_COOKIE_PATH = '/api/auth/oauth';
const STATE_TTL_SECONDS = 600;
/** A link URL is made while signed in; keep it short so it cannot be handed to someone else. */
const LINK_TTL_SECONDS = 120;
const EXCHANGE_TTL_SECONDS = 120;

interface StartState {
  provider: OAuthProviderName;
  client: 'web' | 'native';
  intent: 'login' | 'link';
  redirect: string | null;
  userId: string | null;
}

const householdName = createI18n({ escapeValue: false }).t;

/**
 * Sign-in with Google and GitHub, authorization code flow with PKCE, over plain fetch. The
 * browser goes: start URL (signed, made by the API) → provider → callback → the app's
 * /oauth-callback page (or the native app) with a one-time code, which the app exchanges for
 * a session like a login, second step included.
 */
@Injectable()
export class OAuthService {
  private readonly logger = new Logger(OAuthService.name);
  /** Replaced in tests. */
  http: typeof fetch = (...args) => globalThis.fetch(...args);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly limiter: RateLimiterService,
    private readonly auth: AuthService,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  configured(): OAuthProviderName[] {
    return (Object.keys(providers) as OAuthProviderName[]).filter((name) => {
      const spec = providers[name];
      return Boolean(spec.clientId(this.config) && spec.clientSecret(this.config));
    });
  }

  private spec(provider: OAuthProviderName): ProviderSpec & { id: string; secret: string } {
    const spec = providers[provider];
    const id = spec.clientId(this.config);
    const secret = spec.clientSecret(this.config);
    if (!id || !secret) throw new ApiException('OAUTH_NOT_CONFIGURED');
    return { ...spec, id, secret };
  }

  callbackUrl(provider: OAuthProviderName): string {
    return `${this.config.APP_ORIGIN}/api/auth/oauth/${provider}/callback`;
  }

  /** The URL the client opens. Linking needs the session making this request. */
  async startUrl(
    provider: OAuthProviderName,
    request: OAuthStartRequest,
    auth: AuthContext | undefined,
    client: ClientMeta,
  ): Promise<string> {
    this.spec(provider);
    await this.limiter.consume(`oauth:ip:${client.ip}`, 30, 900);
    if (request.intent === 'link' && !auth) throw new ApiException('UNAUTHORIZED');
    const now = Math.floor(Date.now() / 1000);
    const state = signJwt(
      {
        typ: 'oauth-start',
        jti: randomToken(),
        p: provider,
        c: request.client,
        i: request.intent,
        r: request.redirect ?? null,
        uid: request.intent === 'link' ? (auth?.userId ?? null) : null,
        iat: now,
        exp: now + (request.intent === 'link' ? LINK_TTL_SECONDS : STATE_TTL_SECONDS),
      },
      this.config.AUTH_SECRET,
    );
    return `${this.config.APP_ORIGIN}/api/auth/oauth/${provider}/start?state=${encodeURIComponent(state)}`;
  }

  /**
   * Opened in the browser: remembers a nonce in a cookie and sends the browser to the provider.
   * Each start URL works once.
   */
  async begin(
    provider: OAuthProviderName,
    startToken: string,
  ): Promise<{ redirect: string; nonce: string }> {
    const spec = this.spec(provider);
    const payload = verifyJwt(startToken, this.config.AUTH_SECRET);
    if (!payload || payload.typ !== 'oauth-start' || payload.p !== provider) {
      throw new ApiException('INVALID_TOKEN');
    }
    const fresh = await this.redis.client.set(
      `oauth:start:${String(payload.jti)}`,
      '1',
      'EX',
      STATE_TTL_SECONDS,
      'NX',
    );
    if (fresh !== 'OK') throw new ApiException('INVALID_TOKEN');

    const nonce = randomToken();
    const now = Math.floor(Date.now() / 1000);
    const state = signJwt(
      {
        typ: 'oauth-state',
        p: provider,
        c: payload.c,
        i: payload.i,
        r: payload.r,
        uid: payload.uid,
        n: sha256(nonce),
        iat: now,
        exp: now + STATE_TTL_SECONDS,
      },
      this.config.AUTH_SECRET,
    );
    const params = new URLSearchParams({
      client_id: spec.id,
      redirect_uri: this.callbackUrl(provider),
      response_type: 'code',
      scope: spec.scope,
      state,
      code_challenge: createHash('sha256').update(this.verifier(nonce)).digest('base64url'),
      code_challenge_method: 'S256',
      ...spec.extraParams,
    });
    return { redirect: `${spec.authorizeUrl}?${params.toString()}`, nonce };
  }

  /**
   * The provider's answer. Always ends in a redirect to the app: with `code` to exchange,
   * `linked` after linking, or `error` with an error code.
   */
  async callback(
    provider: OAuthProviderName,
    query: { code?: string | undefined; state?: string | undefined; error?: string | undefined },
    nonce: string | null,
  ): Promise<string> {
    const payload = query.state ? verifyJwt(query.state, this.config.AUTH_SECRET) : null;
    const state: StartState | null =
      payload && payload.typ === 'oauth-state' && payload.p === provider
        ? {
            provider,
            client: payload.c === 'native' ? 'native' : 'web',
            intent: payload.i === 'link' ? 'link' : 'login',
            redirect: typeof payload.r === 'string' ? payload.r : null,
            userId: typeof payload.uid === 'string' ? payload.uid : null,
          }
        : null;
    // Without a valid state we cannot even tell web from native: the web page shows the error.
    if (!state) return this.target('web', { error: 'INVALID_TOKEN' });
    if (query.error || !query.code) return this.target(state.client, { error: 'OAUTH_FAILED' });
    if (!nonce || payload?.n !== sha256(nonce)) {
      return this.target(state.client, { error: 'INVALID_TOKEN' });
    }

    try {
      const profile = await this.fetchProfile(provider, query.code, nonce);
      if (state.intent === 'link') {
        if (!state.userId) throw new ApiException('UNAUTHORIZED');
        await this.link(state.userId, provider, profile);
        return this.target(state.client, { linked: provider });
      }
      const userId = await this.resolveLogin(provider, profile);
      return this.target(state.client, {
        code: this.exchangeCode(userId),
        ...(state.redirect ? { redirect: state.redirect } : {}),
      });
    } catch (error) {
      const code: ServerErrorCode = error instanceof ApiException ? error.code : 'OAUTH_FAILED';
      if (!(error instanceof ApiException)) {
        this.logger.warn(`${provider} sign-in failed: ${(error as Error).message}`);
      }
      return this.target(state.client, { error: code });
    }
  }

  /** The one-time code from the callback, traded for a session (or a second-step challenge). */
  async exchange(code: string, client: ClientMeta): Promise<IssuedSession | MfaChallenge> {
    await this.limiter.consume(`oauth:ip:${client.ip}`, 30, 900);
    const payload = verifyJwt(code, this.config.AUTH_SECRET);
    if (!payload || payload.typ !== 'oauth-exchange' || typeof payload.sub !== 'string') {
      throw new ApiException('INVALID_TOKEN');
    }
    const fresh = await this.redis.client.set(
      `oauth:exchange:${String(payload.jti)}`,
      '1',
      'EX',
      EXCHANGE_TTL_SECONDS,
      'NX',
    );
    if (fresh !== 'OK') throw new ApiException('INVALID_TOKEN');
    return this.auth.signIn(payload.sub, client);
  }

  async linked(userId: string): Promise<OAuthProviderName[]> {
    const rows = await this.prisma.oAuthAccount.findMany({
      where: { userId },
      select: { provider: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => fromDb[row.provider]);
  }

  /** Never leaves the account without a way in. */
  async unlink(userId: string, provider: OAuthProviderName): Promise<void> {
    const [user, links, passkeys] = await Promise.all([
      this.prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { passwordHash: true } }),
      this.prisma.oAuthAccount.findMany({ where: { userId }, select: { provider: true } }),
      this.prisma.passkey.count({ where: { userId } }),
    ]);
    if (!links.some((row) => row.provider === dbProvider[provider])) {
      throw new ApiException('NOT_FOUND');
    }
    if (!user.passwordHash && links.length === 1 && passkeys === 0) {
      throw new ApiException('LAST_SIGN_IN_METHOD');
    }
    await this.prisma.oAuthAccount.deleteMany({
      where: { userId, provider: dbProvider[provider] },
    });
  }

  // --- Helpers ---------------------------------------------------------------------------------

  /** PKCE verifier derived from the cookie nonce, so nothing else needs storing. */
  private verifier(nonce: string): string {
    return createHmac('sha256', this.config.AUTH_SECRET)
      .update(`oauth-pkce:${nonce}`)
      .digest('base64url');
  }

  private async fetchProfile(
    provider: OAuthProviderName,
    code: string,
    nonce: string,
  ): Promise<OAuthProfile> {
    const spec = this.spec(provider);
    const token = await json(
      await this.http(spec.tokenUrl, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: spec.id,
          client_secret: spec.secret,
          code,
          redirect_uri: this.callbackUrl(provider),
          code_verifier: this.verifier(nonce),
        }).toString(),
      }),
    );
    if (typeof token.access_token !== 'string') throw new Error('No access token');
    const profile = await spec.profile(this.http, token.access_token);
    if (!profile.id || profile.id === 'undefined') throw new Error('No user id');
    return profile;
  }

  private async link(userId: string, provider: OAuthProviderName, profile: OAuthProfile) {
    const existing = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: { provider: dbProvider[provider], providerUserId: profile.id },
      },
    });
    if (existing && existing.userId !== userId) throw new ApiException('OAUTH_ACCOUNT_IN_USE');
    if (existing) return;
    try {
      await this.prisma.oAuthAccount.upsert({
        where: { userId_provider: { userId, provider: dbProvider[provider] } },
        // Linking another account of the same provider replaces the previous one.
        update: { providerUserId: profile.id, email: profile.email },
        create: {
          userId,
          provider: dbProvider[provider],
          providerUserId: profile.id,
          email: profile.email,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException('OAUTH_ACCOUNT_IN_USE');
      throw error;
    }
  }

  /**
   * The account for this provider identity: already linked, else the account with the same
   * verified email (linked now), else a new account, which follows SIGNUP_MODE and joins a
   * pending invite for that email when there is one.
   */
  private async resolveLogin(provider: OAuthProviderName, profile: OAuthProfile): Promise<string> {
    const linked = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerUserId: { provider: dbProvider[provider], providerUserId: profile.id },
      },
    });
    if (linked) return linked.userId;
    if (!profile.email || !profile.emailVerified) throw new ApiException('OAUTH_EMAIL_UNVERIFIED');

    const existing = await this.prisma.user.findUnique({ where: { email: profile.email } });
    if (existing) {
      await this.link(existing.id, provider, profile);
      // The provider proved the address.
      if (!existing.emailVerifiedAt) {
        await this.prisma.user.update({
          where: { id: existing.id },
          data: { emailVerifiedAt: new Date() },
        });
      }
      return existing.id;
    }
    return this.createAccount(provider, profile, profile.email);
  }

  private async createAccount(
    provider: OAuthProviderName,
    profile: OAuthProfile,
    email: string,
  ): Promise<string> {
    const invite = await this.prisma.invite.findFirst({
      where: { email, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    const name = (profile.name ?? email.split('@')[0] ?? email).trim().slice(0, 80);
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          if (!invite) await this.auth.assertSignupAllowed(tx);
          const user = await tx.user.create({
            data: {
              email,
              name,
              passwordHash: null,
              emailVerifiedAt: new Date(),
              oauthAccounts: {
                create: { provider: dbProvider[provider], providerUserId: profile.id, email },
              },
            },
          });
          if (invite) {
            const now = new Date();
            const accepted = await tx.invite.updateMany({
              where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
              data: { acceptedAt: now },
            });
            if (accepted.count === 0) throw new ApiException('INVALID_TOKEN');
            await tx.membership.create({
              data: { workspaceId: invite.workspaceId, userId: user.id, role: invite.role },
            });
          } else {
            await tx.workspace.create({
              data: {
                name: householdName('auth.oauth.defaultHousehold', {
                  name: name.split(/\s+/)[0] ?? name,
                }),
                memberships: { create: { userId: user.id, role: 'OWNER' } },
              },
            });
          }
          return user.id;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException('EMAIL_TAKEN');
      throw error;
    }
  }

  private exchangeCode(userId: string): string {
    const now = Math.floor(Date.now() / 1000);
    return signJwt(
      {
        typ: 'oauth-exchange',
        jti: randomToken(),
        sub: userId,
        iat: now,
        exp: now + EXCHANGE_TTL_SECONDS,
      },
      this.config.AUTH_SECRET,
    );
  }

  private target(client: 'web' | 'native', params: Record<string, string>): string {
    const base =
      client === 'native'
        ? NATIVE_OAUTH_CALLBACK
        : `${this.config.APP_ORIGIN}${OAUTH_CALLBACK_PATH}`;
    return `${base}?${new URLSearchParams(params).toString()}`;
  }
}
