import { describe, expect, it } from 'vitest';

import { enabledLogLevels, parseEnv } from './env.js';

const valid = {
  DATABASE_URL: 'postgresql://user:secret@localhost:5432/facilitoo',
  REDIS_URL: 'redis://localhost:6379',
  APP_ORIGIN: 'http://localhost:5173/',
};

describe('parseEnv', () => {
  it('applies defaults', () => {
    expect(parseEnv(valid)).toEqual({
      ...valid,
      APP_ORIGIN: 'http://localhost:5173',
      NODE_ENV: 'development',
      PORT: 3000,
      HOST: '0.0.0.0',
      TRUST_PROXY: 'loopback',
      LOG_LEVEL: 'log',
      LOG_FORMAT: 'json',
    });
  });

  it('coerces the port', () => {
    expect(parseEnv({ ...valid, PORT: '8080' }).PORT).toBe(8080);
  });

  it('lists every problem by name without printing values', () => {
    const run = () =>
      parseEnv({
        DATABASE_URL: 'mysql://user:secret@localhost/db',
        REDIS_URL: undefined,
        APP_ORIGIN: 'not a url',
        PORT: '99999',
      });
    expect(run).toThrow(/DATABASE_URL/);
    expect(run).toThrow(/REDIS_URL/);
    expect(run).toThrow(/APP_ORIGIN/);
    expect(run).toThrow(/PORT/);
    expect(run).not.toThrow(/secret/);
  });
});

describe('enabledLogLevels', () => {
  it('includes every level up to the minimum', () => {
    expect(enabledLogLevels('warn')).toEqual(['fatal', 'error', 'warn']);
    expect(enabledLogLevels('verbose')).toHaveLength(6);
  });
});
