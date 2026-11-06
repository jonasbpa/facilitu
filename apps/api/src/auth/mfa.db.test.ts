import {
  authResponseSchema,
  meResponseSchema,
  mfaChallengeSchema,
  recoveryCodesResponseSchema,
  totpSetupResponseSchema,
} from '@facilitu/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';
import { ACCESS_COOKIE } from './cookies.js';
import { base32Decode, hotp, totpStep } from './totp.js';

const password = 'senha-forte-123';
const email = 'ana@example.com';

/** The code an authenticator app shows `offset` steps from now. */
function codeFor(secret: string, offset = 0): string {
  return hotp(base32Decode(secret), totpStep() + offset);
}

describe.skipIf(!hasServices)('second sign-in step (PostgreSQL + Redis)', () => {
  let t: TestApp;
  const client = () => new TestClient(t.baseUrl);

  async function enable(c: TestClient): Promise<{ secret: string; recoveryCodes: string[] }> {
    const setup = totpSetupResponseSchema.parse((await c.post('/api/auth/mfa/totp/setup')).body);
    expect(setup.otpauthUrl).toContain('otpauth://totp/Facilitu');
    const enabled = await c.post('/api/auth/mfa/totp/enable', { code: codeFor(setup.secret) });
    expect(enabled.status).toBe(200);
    return { secret: setup.secret, ...recoveryCodesResponseSchema.parse(enabled.body) };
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

  async function signedIn(): Promise<TestClient> {
    const c = client();
    await c.post('/api/auth/signup', { name: 'Ana', email, password, workspaceName: 'Casa' });
    return c;
  }

  it('turns on only after a correct first code, and keeps the secret sealed', async () => {
    const c = await signedIn();
    const setup = totpSetupResponseSchema.parse((await c.post('/api/auth/mfa/totp/setup')).body);
    const wrong = await c.post('/api/auth/mfa/totp/enable', { code: '000000' });
    expect(wrong.body).toMatchObject({ code: 'INVALID_MFA_CODE' });
    let me = meResponseSchema.parse((await c.get('/api/auth/me')).body);
    expect(me.user.mfa).toEqual({ totp: false, recoveryCodesLeft: 0 });
    // Pending setup does not affect sign-in.
    expect((await client().post('/api/auth/login', { email, password })).body).toHaveProperty(
      'user',
    );

    const enabled = await c.post('/api/auth/mfa/totp/enable', { code: codeFor(setup.secret) });
    const { recoveryCodes } = recoveryCodesResponseSchema.parse(enabled.body);
    expect(recoveryCodes).toHaveLength(10);
    me = meResponseSchema.parse((await c.get('/api/auth/me')).body);
    expect(me.user.mfa).toEqual({ totp: true, recoveryCodesLeft: 10 });

    const user = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.totpSecret).not.toContain(setup.secret);
    const stored = await t.prisma.recoveryCode.findMany({ where: { userId: user.id } });
    expect(stored.map((row) => row.codeHash)).not.toContain(recoveryCodes[0]);
    expect((await c.post('/api/auth/mfa/totp/setup')).body).toMatchObject({
      code: 'MFA_ALREADY_ENABLED',
    });
  });

  it('asks for a code after the password, and signs in only with a fresh one', async () => {
    const { secret } = await enable(await signedIn());
    const c = client();
    const login = await c.post('/api/auth/login', { email, password });
    expect(login.status).toBe(200);
    const challenge = mfaChallengeSchema.parse(login.body);
    expect(c.cookie(ACCESS_COOKIE)).toBeUndefined();

    // The step used to enable it cannot be used again (read from the database, so the test
    // does not depend on which 30-second step it runs in).
    const { totpLastStep } = await t.prisma.user.findUniqueOrThrow({ where: { email } });
    const atStep = (step: number) => hotp(base32Decode(secret), step);
    const used = totpLastStep ?? 0;
    const replay = await c.post('/api/auth/mfa/verify', {
      mfaToken: challenge.mfaToken,
      code: atStep(used),
    });
    expect(replay.body).toMatchObject({ code: 'INVALID_MFA_CODE' });
    const forged = await c.post('/api/auth/mfa/verify', {
      mfaToken: `${challenge.mfaToken}x`,
      code: atStep(used + 1),
    });
    expect(forged.body).toMatchObject({ code: 'INVALID_TOKEN' });

    const verified = await c.post('/api/auth/mfa/verify', {
      mfaToken: challenge.mfaToken,
      code: atStep(used + 1),
    });
    expect(verified.status).toBe(200);
    expect(authResponseSchema.parse(verified.body).user.email).toBe(email);
    expect(c.cookie(ACCESS_COOKIE)).toBeTruthy();
    // The challenge token is not an access token.
    const bearer = await client().request('GET', '/api/auth/me', undefined, {
      authorization: `Bearer ${challenge.mfaToken}`,
    });
    expect(bearer.status).toBe(401);
  });

  it('accepts each recovery code once, typed loosely', async () => {
    const { recoveryCodes } = await enable(await signedIn());
    const code = recoveryCodes[0] ?? '';
    const challenge = async () =>
      mfaChallengeSchema.parse((await client().post('/api/auth/login', { email, password })).body)
        .mfaToken;
    const typed = ` ${code.toUpperCase().replace('-', ' ')} `;
    const first = await client().post('/api/auth/mfa/verify', {
      mfaToken: await challenge(),
      code: typed,
    });
    expect(first.status).toBe(200);
    expect(authResponseSchema.parse(first.body).user.mfa.recoveryCodesLeft).toBe(9);
    const again = await client().post('/api/auth/mfa/verify', {
      mfaToken: await challenge(),
      code,
    });
    expect(again.body).toMatchObject({ code: 'INVALID_MFA_CODE' });
  });

  it('turns off and renews recovery codes only with a valid code', async () => {
    const c = await signedIn();
    const { recoveryCodes } = await enable(c);
    expect((await c.post('/api/auth/mfa/disable', { code: '123456' })).status).toBe(401);

    const renewed = await c.post('/api/auth/mfa/recovery-codes', { code: recoveryCodes[0] });
    const fresh = recoveryCodesResponseSchema.parse(renewed.body).recoveryCodes;
    expect(fresh).not.toContain(recoveryCodes[1]);
    // Old codes stop working once renewed.
    expect((await c.post('/api/auth/mfa/disable', { code: recoveryCodes[1] })).status).toBe(401);

    expect((await c.post('/api/auth/mfa/disable', { code: fresh[0] })).status).toBe(204);
    const me = meResponseSchema.parse((await c.get('/api/auth/me')).body);
    expect(me.user.mfa).toEqual({ totp: false, recoveryCodesLeft: 0 });
    expect((await client().post('/api/auth/login', { email, password })).body).toHaveProperty(
      'user',
    );
  });

  it('rate-limits guessing', async () => {
    await enable(await signedIn());
    const mfaToken = mfaChallengeSchema.parse(
      (await client().post('/api/auth/login', { email, password })).body,
    ).mfaToken;
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 11; attempt += 1) {
      statuses.push(
        (await client().post('/api/auth/mfa/verify', { mfaToken, code: '000000' })).status,
      );
    }
    expect(statuses.at(-1)).toBe(429);
  });
});
