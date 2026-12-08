import { describe, expect, it } from 'vitest';

import { enabledLogLevels, parseEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://user:secret@localhost:5432/facilitu',
  REDIS_URL: 'redis://localhost:6379',
  APP_ORIGIN: 'https://app.example.com:8443/',
  AUTH_SECRET: 'a'.repeat(32),
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    expect(parseEnv(valid)).toEqual({
      ...valid,
      APP_ORIGIN: 'https://app.example.com:8443',
      NODE_ENV: 'development',
      PORT: 3000,
      HOST: '0.0.0.0',
      TRUST_PROXY: 'loopback',
      LOG_LEVEL: 'log',
      LOG_FORMAT: 'json',
      ACCESS_TOKEN_TTL_SECONDS: 900,
      SESSION_TTL_DAYS: 30,
      SIGNUP_MODE: 'invite',
      MAIL_TRANSPORT: 'log',
      MAILPIT_URL: 'http://127.0.0.1:8025',
      MAIL_FROM: 'nao-responda@app.example.com',
      PASSKEY_ANDROID_ORIGINS: [],
    });
  });

  it('keeps only Android app origins for passkeys', () => {
    expect(
      parseEnv({
        ...valid,
        PASSKEY_ANDROID_ORIGINS: ' android:apk-key-hash:abc , https://evil.example,',
      }).PASSKEY_ANDROID_ORIGINS,
    ).toEqual(['android:apk-key-hash:abc']);
  });

  it('needs a Resend key to send through Resend', () => {
    expect(() => parseEnv({ ...valid, MAIL_TRANSPORT: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(
      parseEnv({ ...valid, MAIL_TRANSPORT: 'resend', RESEND_API_KEY: 're_x' }).RESEND_API_KEY,
    ).toBe('re_x');
  });

  it('uses a configured sender or derives it from the public host', () => {
    expect(parseEnv({ ...valid, MAIL_FROM: '' }).MAIL_FROM).toBe('nao-responda@app.example.com');
    expect(parseEnv({ ...valid, MAIL_FROM: 'no-reply@example.com' }).MAIL_FROM).toBe(
      'no-reply@example.com',
    );
  });

  it('coerces the port', () => {
    expect(parseEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it.each([32, 128])('trims the setup code before checking its %i-character length', (length) => {
    const code = 'x'.repeat(length);
    expect(parseEnv({ ...valid, BOOTSTRAP_TOKEN: `  ${code}\t` }).BOOTSTRAP_TOKEN).toBe(code);
  });

  it('treats a blank setup code as unset and rejects a padded short code', () => {
    expect(parseEnv({ ...valid, BOOTSTRAP_TOKEN: ' \t ' }).BOOTSTRAP_TOKEN).toBeUndefined();
    expect(() => parseEnv({ ...valid, BOOTSTRAP_TOKEN: ` ${'x'.repeat(31)} ` })).toThrow(
      /BOOTSTRAP_TOKEN/,
    );
    expect(() => parseEnv({ ...valid, BOOTSTRAP_TOKEN: 'x'.repeat(129) })).toThrow(
      /BOOTSTRAP_TOKEN/,
    );
  });

  it('lists every problem by name without printing values', () => {
    const run = () =>
      parseEnv({
        DATABASE_URL: 'mysql://user:secret@localhost/db',
        REDIS_URL: undefined,
        APP_ORIGIN: 'not a url',
        PORT: '99999',
        AUTH_SECRET: 'short-secret',
      });
    expect(run).toThrow(/DATABASE_URL/);
    expect(run).toThrow(/REDIS_URL/);
    expect(run).toThrow(/APP_ORIGIN/);
    expect(run).toThrow(/PORT/);
    expect(run).toThrow(/AUTH_SECRET/);
    expect(run).not.toThrow(/secret@/);
    expect(run).not.toThrow(/short-secret/);
  });
});

describe('enabledLogLevels', () => {
  it('includes every level up to the minimum', () => {
    expect(enabledLogLevels('warn')).toEqual(['fatal', 'error', 'warn']);
    expect(enabledLogLevels('verbose')).toHaveLength(6);
  });
});
