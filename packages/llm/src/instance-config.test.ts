import { describe, expect, it } from 'vitest';

import { resolveInstanceConfig, sealInstanceConfig } from './instance-config.js';

const key = 'test-only-key'.padEnd(32, '0');
const environment = { clientId: 'old', clientSecret: 'environment-only' };
const saved = { clientId: 'replacement', clientSecret: 'fixture-only' };

describe('sealed instance configuration', () => {
  it('uses environment when unset and a complete saved setting when present', () => {
    const sealed = sealInstanceConfig('pluggy', saved, key);
    expect(sealed).not.toContain(saved.clientSecret);
    expect(resolveInstanceConfig('pluggy', sealed, key, environment)).toEqual({
      source: 'saved',
      value: saved,
    });
    expect(resolveInstanceConfig('pluggy', null, key, environment)).toEqual({
      source: 'environment',
      value: environment,
    });
  });

  it('fails closed after key loss and when ciphertext is moved to another provider', () => {
    const sealed = sealInstanceConfig('pluggy', saved, key);
    expect(resolveInstanceConfig('pluggy', sealed, undefined, environment).source).toBe(
      'unreadable',
    );
    expect(resolveInstanceConfig('resend', sealed, key).source).toBe('unreadable');
  });
});
