import { describe, expect, it } from 'vitest';

import {
  hashPassword,
  needsRehash,
  randomToken,
  sha256,
  signJwt,
  verifyJwt,
  verifyPassword,
} from './crypto.js';

const secret = 'x'.repeat(32);

describe('passwords', () => {
  it('hashes with Argon2id in PHC format and verifies', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    await expect(verifyPassword('correct horse battery', hash)).resolves.toBe(true);
    await expect(verifyPassword('wrong horse battery', hash)).resolves.toBe(false);
    expect(needsRehash(hash)).toBe(false);
  });

  it('salts every hash', async () => {
    expect(await hashPassword('same')).not.toBe(await hashPassword('same'));
  });

  it('rejects malformed hashes and flags weak parameters', async () => {
    await expect(verifyPassword('x', 'plaintext')).resolves.toBe(false);
    expect(needsRehash('$argon2id$v=19$m=4096,t=1,p=1$c2FsdHNhbHQ$aGFzaA')).toBe(true);
  });
});

describe('tokens', () => {
  it('creates distinct url-safe tokens and stable hashes', () => {
    const token = randomToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(token).not.toBe(randomToken());
    expect(sha256('abc')).toBe(sha256('abc'));
  });
});

describe('jwt', () => {
  const exp = Math.floor(Date.now() / 1000) + 60;

  it('round-trips a payload', () => {
    const token = signJwt({ sub: 'u1', exp }, secret);
    expect(verifyJwt(token, secret)).toMatchObject({ sub: 'u1' });
  });

  it('rejects expired tokens, other keys and tampering', () => {
    expect(verifyJwt(signJwt({ sub: 'u1', exp: 1 }, secret), secret)).toBeNull();
    expect(verifyJwt(signJwt({ sub: 'u1', exp }, secret), 'y'.repeat(32))).toBeNull();
    const [header, , signature] = signJwt({ sub: 'u1', exp }, secret).split('.');
    const forged = Buffer.from(JSON.stringify({ sub: 'admin', exp })).toString('base64url');
    expect(verifyJwt(`${header ?? ''}.${forged}.${signature ?? ''}`, secret)).toBeNull();
  });

  it('rejects alg none', () => {
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify({ sub: 'u1', exp })).toString('base64url');
    expect(verifyJwt(`${none}.${body}.`, secret)).toBeNull();
  });
});
