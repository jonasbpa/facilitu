import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

import {
  authResponseSchema,
  meResponseSchema,
  mfaChallengeSchema,
  passkeyListSchema,
  passkeyOptionsResponseSchema,
} from '@facilitu/contracts';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';
import { ACCESS_COOKIE } from './cookies.js';

const password = 'senha-forte-123';
const ORIGIN = 'http://localhost:5173';
const RP_ID = 'localhost';

const b64url = (bytes: Uint8Array | Buffer) => Buffer.from(bytes).toString('base64url');

/** A passkey on a pretend device: ES256 key, user verification, "none" attestation. */
class SoftAuthenticator {
  private readonly keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  readonly credentialId = randomBytes(16);
  private counter = 0;
  private userHandle = '';
  verifyUser = true;

  private authData(attested: boolean): Buffer {
    const flags = 0x01 | (this.verifyUser ? 0x04 : 0) | (attested ? 0x40 : 0);
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    const parts = [createHash('sha256').update(RP_ID).digest(), Buffer.from([flags]), counter];
    if (attested) {
      const jwk = this.keys.publicKey.export({ format: 'jwk' });
      const cose = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2],
          [3, -7],
          [-1, 1],
          [-2, Buffer.from(jwk.x ?? '', 'base64url')],
          [-3, Buffer.from(jwk.y ?? '', 'base64url')],
        ]),
      );
      const length = Buffer.alloc(2);
      length.writeUInt16BE(this.credentialId.length);
      parts.push(Buffer.alloc(16), length, this.credentialId, Buffer.from(cose));
    }
    return Buffer.concat(parts);
  }

  create(options: Record<string, unknown>, origin = ORIGIN) {
    this.userHandle = String((options.user as { id: string }).id);
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin }),
    );
    const attestation = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', this.authData(true)],
      ]) as never,
    );
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64url(clientData),
        attestationObject: b64url(attestation),
        transports: ['internal'],
      },
      clientExtensionResults: {},
    };
  }

  get(options: Record<string, unknown>, origin = ORIGIN) {
    this.counter += 1;
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin }),
    );
    const authData = this.authData(false);
    const signer = createSign('SHA256');
    signer.update(Buffer.concat([authData, createHash('sha256').update(clientData).digest()]));
    return {
      id: b64url(this.credentialId),
      rawId: b64url(this.credentialId),
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64url(clientData),
        authenticatorData: b64url(authData),
        signature: b64url(signer.sign(this.keys.privateKey)),
        userHandle: this.userHandle,
      },
      clientExtensionResults: {},
    };
  }
}

describe.skipIf(!hasServices)('passkeys (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
    ana = new TestClient(t.baseUrl);
    await ana.post('/api/auth/signup', {
      name: 'Ana',
      email: 'ana@example.com',
      password,
      workspaceName: 'Casa',
    });
  });

  async function register(device: SoftAuthenticator, name = 'Notebook') {
    const { options } = passkeyOptionsResponseSchema.parse(
      (await ana.post('/api/auth/passkeys/register/options')).body,
    );
    expect(options).toMatchObject({ rp: { id: RP_ID, name: 'Facilitu' } });
    return ana.post('/api/auth/passkeys/register', { credential: device.create(options), name });
  }

  async function signIn(device: SoftAuthenticator, c = new TestClient(t.baseUrl)) {
    const { options } = passkeyOptionsResponseSchema.parse(
      (await c.post('/api/auth/passkeys/login/options')).body,
    );
    return {
      c,
      options,
      response: await c.post('/api/auth/passkeys/login', { credential: device.get(options) }),
    };
  }

  it('registers a passkey and signs in with it, without email or password', async () => {
    const device = new SoftAuthenticator();
    const registered = await register(device);
    expect(registered.status).toBe(200);
    expect(passkeyListSchema.parse(registered.body).passkeys).toMatchObject([
      { name: 'Notebook', synced: false, lastUsedAt: null },
    ]);

    const { c, response } = await signIn(device);
    expect(response.status).toBe(200);
    const body = authResponseSchema.parse(response.body);
    expect(body.user).toMatchObject({ email: 'ana@example.com', signIn: { passkeys: 1 } });
    expect(c.cookie(ACCESS_COOKIE)).toBeTruthy();
  });

  it('counts as the second step when 2FA is on', async () => {
    const device = new SoftAuthenticator();
    await register(device);
    await t.prisma.user.update({
      where: { email: 'ana@example.com' },
      data: { totpEnabledAt: new Date(), totpSecret: 'x' },
    });
    const { response } = await signIn(device);
    expect(mfaChallengeSchema.safeParse(response.body).success).toBe(false);
    expect(authResponseSchema.parse(response.body).user.email).toBe('ana@example.com');
  });

  it('refuses a replayed challenge, another origin, an unknown key and no user verification', async () => {
    const device = new SoftAuthenticator();
    await register(device);

    const first = await signIn(device);
    expect(first.response.status).toBe(200);
    const replay = await first.c.post('/api/auth/passkeys/login', {
      credential: device.get(first.options),
    });
    expect(replay.body).toMatchObject({ code: 'PASSKEY_FAILED' });

    const c = new TestClient(t.baseUrl);
    const { options } = passkeyOptionsResponseSchema.parse(
      (await c.post('/api/auth/passkeys/login/options')).body,
    );
    const phished = await c.post('/api/auth/passkeys/login', {
      credential: device.get(options, 'https://evil.example'),
    });
    expect(phished.body).toMatchObject({ code: 'PASSKEY_FAILED' });

    expect((await signIn(new SoftAuthenticator())).response.body).toMatchObject({
      code: 'PASSKEY_FAILED',
    });

    device.verifyUser = false;
    expect((await signIn(device)).response.body).toMatchObject({ code: 'PASSKEY_FAILED' });
  });

  it('requires a fresh registration challenge and user verification to register', async () => {
    const device = new SoftAuthenticator();
    const stale = await ana.post('/api/auth/passkeys/register', {
      credential: device.create({ challenge: 'made-up', user: { id: 'x' } }),
      name: 'X',
    });
    expect(stale.body).toMatchObject({ code: 'PASSKEY_FAILED' });
    device.verifyUser = false;
    expect((await register(device)).body).toMatchObject({ code: 'PASSKEY_FAILED' });
  });

  it('renames and removes passkeys, but never the last way in', async () => {
    const device = new SoftAuthenticator();
    const { passkeys } = passkeyListSchema.parse((await register(device)).body);
    const id = passkeys[0]?.id ?? '';
    const renamed = await ana.patch(`/api/auth/passkeys/${id}`, { name: 'Celular' });
    expect(passkeyListSchema.parse(renamed.body).passkeys[0]?.name).toBe('Celular');

    // Without a password or linked account, the only passkey stays.
    await t.prisma.user.update({
      where: { email: 'ana@example.com' },
      data: { passwordHash: null },
    });
    expect((await ana.delete(`/api/auth/passkeys/${id}`)).body).toMatchObject({
      code: 'LAST_SIGN_IN_METHOD',
    });
    await t.prisma.user.update({
      where: { email: 'ana@example.com' },
      data: { passwordHash: 'restored' },
    });
    expect(passkeyListSchema.parse((await ana.delete(`/api/auth/passkeys/${id}`)).body)).toEqual({
      passkeys: [],
    });
    expect(meResponseSchema.parse((await ana.get('/api/auth/me')).body).user.signIn.passkeys).toBe(
      0,
    );
  });
});
