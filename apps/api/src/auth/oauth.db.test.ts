import { createHash } from 'node:crypto';

import {
  authResponseSchema,
  loginResponseSchema,
  meResponseSchema,
  mfaChallengeSchema,
  oauthStartResponseSchema,
} from '@facilitu/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';
import { OAuthService } from './oauth.service.js';

const password = 'senha-forte-123';

interface FakeAccount {
  id: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

describe.skipIf(!hasServices)('sign-in with Google and GitHub (PostgreSQL + Redis)', () => {
  let t: TestApp;
  /** Who is "signed in" at the fake provider. */
  let account: FakeAccount;
  let lastChallenge = '';

  beforeAll(async () => {
    t = await createTestApp({
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      GITHUB_CLIENT_ID: 'github-id',
      GITHUB_CLIENT_SECRET: 'github-secret',
    });
    const oauth = t.app.get(OAuthService);
    oauth.http = (input, init) => Promise.resolve(fakeProvider(input, init));
    function fakeProvider(input: Parameters<typeof fetch>[0], init?: RequestInit): Response {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
        const verifier = body.get('code_verifier') ?? '';
        const challenge = createHash('sha256').update(verifier).digest('base64url');
        if (body.get('client_secret') !== 'google-secret' || challenge !== lastChallenge) {
          return Response.json({ error: 'invalid_grant' }, { status: 400 });
        }
        return Response.json({ access_token: 'google-access' });
      }
      if (url === 'https://openidconnect.googleapis.com/v1/userinfo') {
        return Response.json({
          sub: account.id,
          email: account.email,
          email_verified: account.emailVerified,
          name: account.name,
        });
      }
      if (url === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'github-access' });
      }
      if (url === 'https://api.github.com/user') {
        return Response.json({ id: Number(account.id), login: 'ana-gh', name: null });
      }
      if (url === 'https://api.github.com/user/emails') {
        return Response.json([
          { email: 'old@example.com', primary: false, verified: true },
          { email: account.email, primary: true, verified: account.emailVerified },
        ]);
      }
      return new Response('unexpected', { status: 500 });
    }
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
    account = { id: '1001', email: 'ana@example.com', emailVerified: true, name: 'Ana Souza' };
  });

  /**
   * The browser's trip: the start URL (sets the nonce cookie, goes to the provider), then the
   * provider's redirect to the callback. Returns where the callback sends the browser.
   */
  async function browserTrip(
    startUrl: string,
    options: { dropCookie?: boolean; baseUrl?: string } = {},
  ): Promise<URL> {
    const baseUrl = options.baseUrl ?? t.baseUrl;
    const start = await fetch(startUrl.replace('http://localhost:5173', baseUrl), {
      redirect: 'manual',
    });
    expect(start.status).toBe(302);
    const provider = new URL(start.headers.get('location') ?? '');
    lastChallenge = provider.searchParams.get('code_challenge') ?? '';
    const cookie = (start.headers.getSetCookie()[0] ?? '').split(';')[0] ?? '';
    const callback = await fetch(
      `${baseUrl}/api/auth/oauth/${provider.hostname.includes('github') ? 'github' : 'google'}/callback?code=abc&state=${encodeURIComponent(provider.searchParams.get('state') ?? '')}`,
      { redirect: 'manual', headers: options.dropCookie ? {} : { cookie } },
    );
    expect(callback.status).toBe(302);
    return new URL(callback.headers.get('location') ?? '');
  }

  async function startUrl(
    c: TestClient,
    provider: 'google' | 'github',
    body: object = { client: 'web', intent: 'login' },
  ): Promise<string> {
    const response = await c.post(`/api/auth/oauth/${provider}/url`, body);
    return oauthStartResponseSchema.parse(response.body).url;
  }

  async function signInWith(provider: 'google' | 'github', c = new TestClient(t.baseUrl)) {
    const landing = await browserTrip(await startUrl(c, provider));
    expect(landing.pathname).toBe('/oauth-callback');
    const code = landing.searchParams.get('code');
    expect(code, landing.searchParams.get('error') ?? '').toBeTruthy();
    return { c, response: await c.post('/api/auth/oauth/exchange', { code }) };
  }

  async function createOwner() {
    const response = await new TestClient(t.baseUrl).signup({
      name: 'Dono',
      email: 'owner@example.com',
      password,
      workspaceName: 'Casa do Dono',
    });
    expect(response.status).toBe(201);
  }

  it('lists only the configured providers and asks the provider with PKCE', async () => {
    const providers = await new TestClient(t.baseUrl).get('/api/auth/oauth/providers');
    expect(providers.body).toEqual({ providers: ['google', 'github'] });
    const start = await fetch(
      (await startUrl(new TestClient(t.baseUrl), 'google')).replace(
        'http://localhost:5173',
        t.baseUrl,
      ),
      { redirect: 'manual' },
    );
    const location = new URL(start.headers.get('location') ?? '');
    expect(location.origin + location.pathname).toBe(
      'https://accounts.google.com/o/oauth2/v2/auth',
    );
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('redirect_uri')).toBe(
      'http://localhost:5173/api/auth/oauth/google/callback',
    );
    expect(start.headers.getSetCookie()[0]).toMatch(/^fc_oauth=.+HttpOnly/i);
  });

  it('refuses to create the first household through OAuth', async () => {
    const landing = await browserTrip(await startUrl(new TestClient(t.baseUrl), 'google'));
    expect(landing.searchParams.get('error')).toBe('BOOTSTRAP_TOKEN_REQUIRED');
    expect(await t.prisma.workspace.count()).toBe(0);
  });

  it('creates a password-less account with its own household after setup in open mode', async () => {
    await createOwner();
    expect((await new TestClient(t.baseUrl).get('/api/auth/signup/status')).body).toEqual({
      bootstrapRequired: false,
      signupOpen: true,
    });
    const { c, response } = await signInWith('google');
    const body = authResponseSchema.parse(response.body);
    expect(body.user).toMatchObject({
      email: 'ana@example.com',
      name: 'Ana Souza',
      emailVerified: true,
      signIn: { password: false, oauth: ['google'] },
    });
    expect(body.workspace).toMatchObject({ name: 'Casa de Ana', role: 'OWNER' });
    expect((await c.get('/api/auth/me')).status).toBe(200);
    // Password login is refused for an account without a password.
    const login = await new TestClient(t.baseUrl).post('/api/auth/login', {
      email: 'ana@example.com',
      password: 'qualquer-coisa',
    });
    expect(login.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    // It can set one without a current password.
    expect((await c.post('/api/auth/password/change', { newPassword: password })).status).toBe(204);
  });

  it('links to the existing account with the same verified email, and asks for 2FA', async () => {
    const ana = new TestClient(t.baseUrl);
    await ana.signup({
      name: 'Ana',
      email: 'ana@example.com',
      password,
      workspaceName: 'Casa da Ana',
    });
    const first = await signInWith('github');
    expect(authResponseSchema.parse(first.response.body).user.signIn).toEqual({
      password: true,
      oauth: ['github'],
      passkeys: 0,
    });

    // With 2FA on, the exchange answers with the second-step challenge.
    await t.prisma.user.update({
      where: { email: 'ana@example.com' },
      data: { totpEnabledAt: new Date(), totpSecret: 'x' },
    });
    const second = await signInWith('github');
    expect(
      mfaChallengeSchema.safeParse(loginResponseSchema.parse(second.response.body)).success,
    ).toBe(true);
  });

  it('refuses unverified emails, replayed links and answers from another browser', async () => {
    await createOwner();
    account.emailVerified = false;
    const unverified = await browserTrip(await startUrl(new TestClient(t.baseUrl), 'google'));
    expect(unverified.searchParams.get('error')).toBe('OAUTH_EMAIL_UNVERIFIED');

    account.emailVerified = true;
    const otherBrowser = await browserTrip(await startUrl(new TestClient(t.baseUrl), 'google'), {
      dropCookie: true,
    });
    expect(otherBrowser.searchParams.get('error')).toBe('INVALID_TOKEN');

    const url = (await startUrl(new TestClient(t.baseUrl), 'google')).replace(
      'http://localhost:5173',
      t.baseUrl,
    );
    expect((await fetch(url, { redirect: 'manual' })).status).toBe(302);
    expect((await fetch(url, { redirect: 'manual' })).status).toBe(400);

    const { response } = await signInWith('google');
    const code = 'not-a-real-code-but-long-enough';
    expect(response.status).toBe(200);
    expect(
      (await new TestClient(t.baseUrl).post('/api/auth/oauth/exchange', { code })).body,
    ).toMatchObject({ code: 'INVALID_TOKEN' });
  });

  it('exchanges each callback code once', async () => {
    await createOwner();
    const c = new TestClient(t.baseUrl);
    const landing = await browserTrip(await startUrl(c, 'google'));
    const code = landing.searchParams.get('code');
    expect((await c.post('/api/auth/oauth/exchange', { code })).status).toBe(200);
    expect((await c.post('/api/auth/oauth/exchange', { code })).body).toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('links from settings, refuses an identity used elsewhere, and keeps one way in', async () => {
    const ana = new TestClient(t.baseUrl);
    await ana.signup({
      name: 'Ana',
      email: 'ana@example.com',
      password,
      workspaceName: 'Casa',
    });
    expect(
      (
        await new TestClient(t.baseUrl).post('/api/auth/oauth/google/url', {
          client: 'web',
          intent: 'link',
        })
      ).status,
    ).toBe(401);

    account = { id: '2002', email: 'ana.pessoal@example.com', emailVerified: true, name: 'Ana' };
    const linked = await browserTrip(
      await startUrl(ana, 'google', { client: 'native', intent: 'link' }),
    );
    expect(`${linked.protocol}//${linked.host}${linked.pathname}`).toBe(
      'facilitu://oauth-callback',
    );
    expect(linked.searchParams.get('linked')).toBe('google');
    let me = meResponseSchema.parse((await ana.get('/api/auth/me')).body);
    expect(me.user.signIn.oauth).toEqual(['google']);

    // Bia cannot link the same Google account.
    const bia = new TestClient(t.baseUrl);
    await bia.signup({
      name: 'Bia',
      email: 'bia@example.com',
      password,
      workspaceName: 'Casa',
    });
    const taken = await browserTrip(
      await startUrl(bia, 'google', { client: 'web', intent: 'link' }),
    );
    expect(taken.searchParams.get('error')).toBe('OAUTH_ACCOUNT_IN_USE');

    // A Google-only account cannot drop its only way in.
    account = { id: '3003', email: 'caio@example.com', emailVerified: true, name: 'Caio' };
    const { c: caio } = await signInWith('google');
    expect((await caio.delete('/api/auth/oauth/google')).body).toMatchObject({
      code: 'LAST_SIGN_IN_METHOD',
    });
    me = meResponseSchema.parse((await ana.delete('/api/auth/oauth/google')).body);
    expect(me.user.signIn.oauth).toEqual([]);
  });

  it('defaults to invite-only, joining a pending invite for the same verified email', async () => {
    const closed = await createTestApp({
      SIGNUP_MODE: undefined,
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      GITHUB_CLIENT_ID: 'github-id',
      GITHUB_CLIENT_SECRET: 'github-secret',
    });
    try {
      closed.app.get(OAuthService).http = t.app.get(OAuthService).http;
      const c = new TestClient(closed.baseUrl);
      const trip = async (provider: 'google' | 'github') =>
        browserTrip(await startUrl(c, provider), { baseUrl: closed.baseUrl });
      expect((await trip('google')).searchParams.get('error')).toBe('BOOTSTRAP_TOKEN_REQUIRED');

      const owner = new TestClient(closed.baseUrl);
      const created = await owner.signup({
        name: 'Dono',
        email: 'dono@example.com',
        password,
        workspaceName: 'Casa do Dono',
      });
      expect(created.status).toBe(201);
      expect((await trip('google')).searchParams.get('error')).toBe('SIGNUP_CLOSED');
      expect((await trip('github')).searchParams.get('error')).toBe('SIGNUP_CLOSED');
      expect(await closed.prisma.user.count()).toBe(1);

      await owner.post('/api/workspace/invites', { email: 'ana@example.com', role: 'MEMBER' });
      const landing = await trip('google');
      const joined = authResponseSchema.parse(
        (await c.post('/api/auth/oauth/exchange', { code: landing.searchParams.get('code') })).body,
      );
      expect(joined.workspace).toMatchObject({ name: 'Casa do Dono', role: 'MEMBER' });
      const returning = await trip('google');
      const login = await c.post('/api/auth/oauth/exchange', {
        code: returning.searchParams.get('code'),
      });
      expect(authResponseSchema.parse(login.body).user.id).toBe(joined.user.id);
    } finally {
      await closed.close();
    }
  });
});
