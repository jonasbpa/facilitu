import { describe, expect, it } from 'vitest';

import type { RedisService } from '../redis/redis.service.js';
import { RateLimiterService } from './rate-limiter.service.js';

const limiter = (set: () => Promise<unknown>) =>
  new RateLimiterService({ client: { set } } as unknown as RedisService);

describe('oncePer', () => {
  it('allows the first call only, and none while Redis is down', async () => {
    expect(await limiter(() => Promise.resolve('OK')).oncePer('x', 1)).toBe(true);
    expect(await limiter(() => Promise.resolve(null)).oncePer('x', 1)).toBe(false);
    expect(await limiter(() => Promise.reject(new Error('down'))).oncePer('x', 1)).toBe(false);
  });
});
