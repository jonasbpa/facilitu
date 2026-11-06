import { describe, expect, it } from 'vitest';

import {
  base32Decode,
  base32Encode,
  hotp,
  newRecoveryCode,
  newTotpSecret,
  normalizeRecoveryCode,
  openTotpSecret,
  otpauthUrl,
  sealTotpSecret,
  totpStep,
  verifyTotp,
} from './totp.js';

// RFC 6238 appendix B: the ASCII secret "12345678901234567890", SHA-1, 8 digits; the last 6 are
// what a 6-digit generator shows.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));
const rfcVectors: [number, string][] = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
];

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors', () => {
    for (const [seconds, code] of rfcVectors) {
      expect(hotp(base32Decode(RFC_SECRET), totpStep(seconds * 1000))).toBe(code);
    }
  });

  it('round-trips base32 and makes 160-bit secrets', () => {
    const bytes = Buffer.from([0, 1, 2, 250, 251, 252, 253]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
    expect(base32Decode(newTotpSecret())).toHaveLength(20);
  });

  it('accepts one step of clock drift and never the same step twice', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    const secret = newTotpSecret();
    const code = (offset: number) => hotp(base32Decode(secret), step + offset);
    expect(verifyTotp(secret, code(0), null, now)).toBe(step);
    expect(verifyTotp(secret, code(-1), null, now)).toBe(step - 1);
    expect(verifyTotp(secret, code(1), null, now)).toBe(step + 1);
    expect(verifyTotp(secret, code(2), null, now)).toBeNull();
    expect(verifyTotp(secret, code(0), step, now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', null, now)).toBeNull();
  });

  it('builds the otpauth link authenticator apps read', () => {
    expect(otpauthUrl('ABC', 'ana@example.com')).toBe(
      'otpauth://totp/Facilitu%3Aana%40example.com?secret=ABC&issuer=Facilitu&algorithm=SHA1&digits=6&period=30',
    );
  });

  it('makes readable recovery codes and normalizes typed ones', () => {
    const code = newRecoveryCode();
    expect(code).toMatch(/^[a-z2-7]{5}-[a-z2-7]{5}$/);
    expect(normalizeRecoveryCode(` ${code.toUpperCase()} `)).toBe(code.replace('-', ''));
  });

  it('seals the secret so it only opens for the same account and key', () => {
    const key = 'k'.repeat(32);
    const sealed = sealTotpSecret('SECRET', key, 'user-1');
    expect(sealed).not.toContain('SECRET');
    expect(openTotpSecret(sealed, key, 'user-1')).toBe('SECRET');
    expect(() => openTotpSecret(sealed, key, 'user-2')).toThrow();
    expect(() => openTotpSecret(sealed, 'x'.repeat(32), 'user-1')).toThrow();
  });
});
