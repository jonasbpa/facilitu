import {
  authResponseSchema,
  createInviteResponseSchema,
  meResponseSchema,
} from '@facilitu/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createTestApp,
  hasServices,
  TEST_BOOTSTRAP_TOKEN,
  type TestApp,
  TestClient,
  tokenFromUrl,
} from '../testing/test-app.js';
import { ACCESS_COOKIE, REFRESH_COOKIE } from './cookies.js';
import * as crypto from './crypto.js';

const password = 'senha-forte-123';

describe.skipIf(!hasServices)('auth (PostgreSQL + Redis)', () => {
  let t: TestApp;
  const client = () => new TestClient(t.baseUrl);

  async function signup(c: TestClient, email = 'ana@example.com', extra: object = {}) {
    return c.signup({
      name: 'Ana',
      email,
      password,
      workspaceName: 'Casa da Ana',
      ...extra,
    });
  }

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
  });

  it('signs up, creates the household as OWNER and sets httpOnly cookies', async () => {
    const c = client();
    const response = await signup(c, '  Ana@Example.com ');
    expect(response.status).toBe(201);
    const body = authResponseSchema.parse(response.body);
    expect(body.user.email).toBe('ana@example.com');
    expect(body.user.emailVerified).toBe(false);
    expect(body.workspace).toMatchObject({ name: 'Casa da Ana', role: 'OWNER' });
    expect(body.tokens).toBeUndefined();
    expect(c.cookie(ACCESS_COOKIE)).toBeTruthy();
    expect(c.cookie(REFRESH_COOKIE)).toBeTruthy();
    expect(response.headers.getSetCookie().every((line) => /HttpOnly/i.test(line))).toBe(true);

    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(meResponseSchema.parse(me.body).user.name).toBe('Ana');
  });

  it('stores only an Argon2id hash of the password', async () => {
    await signup(client());
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: 'ana@example.com' } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.passwordHash).not.toContain(password);
  });

  it('rejects a taken email and weak passwords', async () => {
    await signup(client());
    expect((await signup(client())).body).toMatchObject({ code: 'EMAIL_TAKEN' });
    const weak = await client().signup({
      name: 'Bia',
      email: 'bia@example.com',
      password: 'curta',
      workspaceName: 'Casa',
    });
    expect(weak.status).toBe(400);
    expect(weak.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('requires a session on private routes', async () => {
    const response = await client().get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ statusCode: 401, code: 'UNAUTHORIZED' });
  });

  it('accepts a bearer token and returns tokens to native clients', async () => {
    const native = new TestClient(t.baseUrl, null);
    const response = await native.signup(
      { name: 'Ana', email: 'ana@example.com', password, workspaceName: 'Casa' },
      { 'x-facilitu-client': 'native' },
    );
    const body = authResponseSchema.parse(response.body);
    expect(body.tokens?.refreshToken).toContain('.');
    const me = await new TestClient(t.baseUrl, null).request('GET', '/api/auth/me', undefined, {
      authorization: `Bearer ${body.tokens?.accessToken ?? ''}`,
    });
    expect(me.status).toBe(200);
  });

  it('logs in with the right password only, with the same error for unknown emails', async () => {
    await signup(client());
    const wrong = await client().post('/api/auth/login', {
      email: 'ana@example.com',
      password: 'x',
    });
    const unknown = await client().post('/api/auth/login', { email: 'zz@example.com', password });
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body).toMatchObject({ statusCode: 401, code: 'INVALID_CREDENTIALS' });

    const ok = await client().post('/api/auth/login', { email: 'ANA@example.com', password });
    expect(ok.status).toBe(200);
  });

  it('rate-limits repeated failed logins per email', async () => {
    await signup(client());
    let last = 0;
    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = (await client().post('/api/auth/login', { email: 'ana@example.com', password: 'x' }))
        .status;
    }
    expect(last).toBe(429);
  });

  it('rotates refresh tokens and revokes the session when an old one is replayed', async () => {
    const c = client();
    await signup(c);
    const first = c.cookie(REFRESH_COOKIE) ?? '';

    const refreshed = await c.post('/api/auth/refresh');
    expect(refreshed.status).toBe(200);
    const second = c.cookie(REFRESH_COOKIE) ?? '';
    expect(second).not.toBe(first);

    // A replay right after rotation (two tabs) is refused without killing the session.
    const replay = new TestClient(t.baseUrl);
    replay.setCookie(REFRESH_COOKIE, first, '/api/auth');
    expect((await replay.post('/api/auth/refresh')).status).toBe(401);
    expect((await c.post('/api/auth/refresh')).status).toBe(200);

    // Past the grace window, replaying an old token revokes the session.
    const third = c.cookie(REFRESH_COOKIE) ?? '';
    await t.prisma.session.updateMany({ data: { rotatedAt: new Date(Date.now() - 60_000) } });
    const thief = new TestClient(t.baseUrl);
    thief.setCookie(REFRESH_COOKIE, second, '/api/auth');
    expect((await thief.post('/api/auth/refresh')).status).toBe(401);
    const victim = new TestClient(t.baseUrl);
    victim.setCookie(REFRESH_COOKIE, third, '/api/auth');
    expect((await victim.post('/api/auth/refresh')).status).toBe(401);
  });

  it('logs out and lists and revokes other sessions', async () => {
    const a = client();
    await signup(a);
    const b = client();
    await b.post('/api/auth/login', { email: 'ana@example.com', password });

    const list = await a.get('/api/auth/sessions');
    const sessions = (list.body as { sessions: { id: string; current: boolean }[] }).sessions;
    expect(sessions).toHaveLength(2);
    const other = sessions.find((session) => !session.current);
    expect((await a.delete(`/api/auth/sessions/${other?.id ?? ''}`)).status).toBe(204);
    expect((await b.post('/api/auth/refresh')).status).toBe(401);

    expect((await a.post('/api/auth/logout')).status).toBe(204);
    expect(a.cookie(ACCESS_COOKIE)).toBeUndefined();
    expect((await a.post('/api/auth/refresh')).status).toBe(401);
  });

  it('serves native apps with tokens in the body, and ties push devices to the session', async () => {
    await signup(client());
    const native = (path: string, init: RequestInit & { token?: string } = {}) =>
      fetch(`${t.baseUrl}/api/auth/${path}`, {
        ...init,
        headers: {
          'content-type': 'application/json',
          'x-facilitu-client': 'native',
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
      });
    const login = await native('login', {
      method: 'POST',
      body: JSON.stringify({ email: 'ana@example.com', password }),
    });
    const { tokens } = authResponseSchema.parse(await login.json());
    if (!tokens) throw new Error('expected tokens');
    expect((await native('me', { token: tokens.accessToken })).status).toBe(200);

    const token = 'ExponentPushToken[phone]';
    const register = await native('push-devices', {
      method: 'POST',
      token: tokens.accessToken,
      body: JSON.stringify({ token, platform: 'android' }),
    });
    expect(register.status).toBe(204);
    const refused = await native('push-devices', {
      method: 'POST',
      token: tokens.accessToken,
      body: JSON.stringify({ token: 'not-a-token', platform: 'android' }),
    });
    expect(refused.status).toBe(400);

    // A browser subscribes with the keys it generated, only at a real push service.
    const keys = {
      p256dh:
        'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    };
    const endpoint = 'https://web.push.apple.com/subscription';
    const web = (method: string, body: unknown) =>
      native('push-devices/web', {
        method,
        token: tokens.accessToken,
        body: JSON.stringify(body),
      });
    expect((await web('POST', { endpoint, keys })).status).toBe(204);
    expect((await web('POST', { endpoint: 'https://169.254.169.254/latest', keys })).status).toBe(
      400,
    );
    expect(await t.prisma.pushDevice.count({ where: { token: endpoint } })).toBe(1);
    expect((await web('DELETE', { endpoint })).status).toBe(204);
    expect(await t.prisma.pushDevice.count({ where: { token: endpoint } })).toBe(0);

    // Without a valid access token, the refresh token alone ends the session.
    const logout = await native('logout', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    });
    expect(logout.status).toBe(204);
    const again = await native('refresh', {
      method: 'POST',
      body: JSON.stringify({ refreshToken: tokens.refreshToken }),
    });
    expect(again.status).toBe(401);
  });

  it('verifies the email through the emailed link, once', async () => {
    const c = client();
    await signup(c);
    const mail = t.mails.find((message) => message.template === 'verifyEmail');
    expect(mail?.to).toBe('ana@example.com');
    const token = tokenFromUrl(mail?.url ?? '');
    expect((await client().post('/api/auth/verify-email', { token })).status).toBe(204);
    expect((await client().post('/api/auth/verify-email', { token })).body).toMatchObject({
      code: 'INVALID_TOKEN',
    });
    expect(meResponseSchema.parse((await c.get('/api/auth/me')).body).user.emailVerified).toBe(
      true,
    );
  });

  it('resets a forgotten password and signs out every device', async () => {
    const c = client();
    await signup(c);
    const unknown = await client().post('/api/auth/password/forgot', { email: 'no@example.com' });
    expect(unknown.status).toBe(204);
    expect(
      (await client().post('/api/auth/password/forgot', { email: 'ana@example.com' })).status,
    ).toBe(204);
    const mail = t.mails.find((message) => message.template === 'resetPassword');
    const token = tokenFromUrl(mail?.url ?? '');

    const reset = await client().post('/api/auth/password/reset', {
      token,
      password: 'outra-senha-456',
    });
    expect(reset.status).toBe(204);
    expect((await c.post('/api/auth/refresh')).status).toBe(401);
    expect(
      (await client().post('/api/auth/login', { email: 'ana@example.com', password })).status,
    ).toBe(401);
    expect(
      (
        await client().post('/api/auth/login', {
          email: 'ana@example.com',
          password: 'outra-senha-456',
        })
      ).status,
    ).toBe(200);
  });

  it('renames the person', async () => {
    const c = client();
    await signup(c);
    const response = await c.patch('/api/auth/profile', { name: '  Ana Paula ' });
    expect(response.status).toBe(200);
    expect(meResponseSchema.parse(response.body).user.name).toBe('Ana Paula');
    expect((await c.patch('/api/auth/profile', { name: ' ' })).status).toBe(400);
  });

  it('moves the account to a new email only after the link is opened', async () => {
    const c = client();
    await signup(c);
    await signup(client(), 'bia@example.com');

    const wrong = await c.post('/api/auth/email/change', {
      newEmail: 'ana.nova@example.com',
      password: 'errada',
    });
    expect(wrong.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    const same = await c.post('/api/auth/email/change', { newEmail: 'ana@example.com', password });
    expect(same.body).toMatchObject({ code: 'EMAIL_UNCHANGED' });
    const taken = await c.post('/api/auth/email/change', { newEmail: 'bia@example.com', password });
    expect(taken.body).toMatchObject({ code: 'EMAIL_TAKEN' });

    const requested = await c.post('/api/auth/email/change', {
      newEmail: ' Ana.Nova@Example.com',
      password,
    });
    expect(requested.status).toBe(200);
    const pending = meResponseSchema.parse(requested.body).user;
    expect(pending).toMatchObject({
      email: 'ana@example.com',
      pendingEmail: 'ana.nova@example.com',
    });

    const mail = t.mails.find((message) => message.template === 'changeEmail');
    expect(mail?.to).toBe('ana.nova@example.com');
    const token = tokenFromUrl(mail?.url ?? '');
    expect((await client().post('/api/auth/email/confirm', { token })).status).toBe(204);
    expect((await client().post('/api/auth/email/confirm', { token })).body).toMatchObject({
      code: 'INVALID_TOKEN',
    });

    const me = meResponseSchema.parse((await c.get('/api/auth/me')).body).user;
    expect(me).toMatchObject({
      email: 'ana.nova@example.com',
      emailVerified: true,
      pendingEmail: null,
    });
    expect(t.mails.find((message) => message.template === 'emailChanged')).toMatchObject({
      to: 'ana@example.com',
      newEmail: 'ana.nova@example.com',
    });
    const login = await client().post('/api/auth/login', {
      email: 'ana.nova@example.com',
      password,
    });
    expect(login.status).toBe(200);
  });

  it('cancels a pending email change', async () => {
    const c = client();
    await signup(c);
    await c.post('/api/auth/email/change', { newEmail: 'ana.nova@example.com', password });
    const mail = t.mails.find((message) => message.template === 'changeEmail');
    const cancelled = await c.delete('/api/auth/email/change');
    expect(meResponseSchema.parse(cancelled.body).user.pendingEmail).toBeNull();
    const token = tokenFromUrl(mail?.url ?? '');
    expect((await client().post('/api/auth/email/confirm', { token })).body).toMatchObject({
      code: 'INVALID_TOKEN',
    });
  });

  it('refuses state-changing requests from another origin', async () => {
    const evil = new TestClient(t.baseUrl, 'https://evil.example');
    const response = await evil.post('/api/auth/login', { email: 'a@example.com', password });
    expect(response.status).toBe(403);
  });
});

describe.skipIf(!hasServices)('signup with the default invite-only policy', () => {
  let t: TestApp;

  beforeAll(async () => {
    t = await createTestApp({ SIGNUP_MODE: undefined });
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('requires the setup code and lets only one request create the first household', async () => {
    const realHashPassword = crypto.hashPassword;
    const hashPassword = vi.spyOn(crypto, 'hashPassword');
    const c = new TestClient(t.baseUrl);
    const body = { name: 'Ana', email: 'ana@example.com', password, workspaceName: 'Casa' };
    const status = await c.get('/api/auth/signup/status');
    expect(status.headers.get('cache-control')).toBe('no-store');
    expect(status.body).toEqual({ bootstrapRequired: true, signupOpen: true });
    for (const bootstrapToken of [undefined, 'invalid-bootstrap-token-for-tests']) {
      const blocked = await c.post('/api/auth/signup', { ...body, bootstrapToken });
      expect(blocked.body).toMatchObject({ statusCode: 403, code: 'BOOTSTRAP_TOKEN_REQUIRED' });
    }
    expect(hashPassword).not.toHaveBeenCalled();

    // Both requests get through the early policy check before either can start its transaction.
    let releaseBoth: (() => void) | undefined;
    const ready = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    hashPassword.mockImplementation(async (input) => {
      if (hashPassword.mock.calls.length === 2) releaseBoth?.();
      await ready;
      return realHashPassword(input);
    });
    const results = await Promise.all([
      c.post('/api/auth/signup', { ...body, bootstrapToken: TEST_BOOTSTRAP_TOKEN }),
      new TestClient(t.baseUrl).signup({ ...body, email: 'bia@example.com' }),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 403]);
    expect(results.find(({ status }) => status === 403)?.body).toMatchObject({
      code: 'SIGNUP_CLOSED',
    });
    expect(await t.prisma.workspace.count()).toBe(1);
    expect(await t.prisma.user.count()).toBe(1);
    expect((await c.get('/api/auth/signup/status')).body).toEqual({
      bootstrapRequired: false,
      signupOpen: false,
    });
  });

  it('rejects a second password signup without an invite and accepts it with an invite', async () => {
    const owner = new TestClient(t.baseUrl);
    expect(
      (
        await owner.signup({
          name: 'Ana',
          email: 'ana@example.com',
          password,
          workspaceName: 'Casa',
        })
      ).status,
    ).toBe(201);

    const guest = new TestClient(t.baseUrl);
    const body = { name: 'Bia', email: 'bia@example.com', password };
    const hashPassword = vi.spyOn(crypto, 'hashPassword');
    const denied = await guest.post('/api/auth/signup', { ...body, workspaceName: 'Outra casa' });
    expect(denied.body).toMatchObject({ statusCode: 403, code: 'SIGNUP_CLOSED' });
    const invalid = await guest.post('/api/auth/signup', {
      ...body,
      inviteToken: 'invalid-invite-token-for-tests',
    });
    expect(invalid.body).toMatchObject({ statusCode: 400, code: 'INVALID_TOKEN' });
    expect(hashPassword).not.toHaveBeenCalled();
    expect(await t.prisma.user.count()).toBe(1);

    const created = await owner.post('/api/workspace/invites', {
      email: body.email,
      role: 'MEMBER',
    });
    const { url } = createInviteResponseSchema.parse(created.body);
    const joined = await guest.post('/api/auth/signup', {
      ...body,
      inviteToken: tokenFromUrl(url),
    });
    expect(joined.status).toBe(201);
    expect(hashPassword).toHaveBeenCalledOnce();
    expect(authResponseSchema.parse(joined.body).workspace).toMatchObject({
      name: 'Casa',
      role: 'MEMBER',
    });
  });

  it('accepts the trimmed request code when the configured code has surrounding whitespace', async () => {
    const padded = await createTestApp({ BOOTSTRAP_TOKEN: `  ${TEST_BOOTSTRAP_TOKEN}\t` });
    try {
      const response = await new TestClient(padded.baseUrl).signup({
        name: 'Ana',
        email: 'ana@example.com',
        password,
        workspaceName: 'Casa',
        bootstrapToken: ` ${TEST_BOOTSTRAP_TOKEN} `,
      });
      expect(response.status).toBe(201);
    } finally {
      await padded.close();
    }
  });

  it('keeps signup closed when a user exists without a household', async () => {
    await t.prisma.user.create({ data: { name: 'Ana', email: 'ana@example.com' } });
    const guest = new TestClient(t.baseUrl);
    expect((await guest.get('/api/auth/signup/status')).body).toEqual({
      bootstrapRequired: false,
      signupOpen: false,
    });
    const response = await guest.signup({
      name: 'Bia',
      email: 'bia@example.com',
      password,
      workspaceName: 'Casa',
    });
    expect(response.body).toMatchObject({ statusCode: 403, code: 'SIGNUP_CLOSED' });
  });

  it('blocks setup without a configured token even in open mode', async () => {
    const unconfigured = await createTestApp({ BOOTSTRAP_TOKEN: '', SIGNUP_MODE: 'open' });
    try {
      const c = new TestClient(unconfigured.baseUrl);
      expect((await c.get('/api/auth/signup/status')).body).toEqual({
        bootstrapRequired: true,
        signupOpen: false,
      });
      const response = await c.signup({
        name: 'Ana',
        email: 'ana@example.com',
        password,
        workspaceName: 'Casa',
      });
      expect(response.body).toMatchObject({ statusCode: 403, code: 'BOOTSTRAP_TOKEN_REQUIRED' });
      expect(await unconfigured.prisma.workspace.count()).toBe(0);
    } finally {
      await unconfigured.close();
    }
  });
});
