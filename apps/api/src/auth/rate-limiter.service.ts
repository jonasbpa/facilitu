import { Injectable, Logger } from '@nestjs/common';

import { ApiException } from '../errors/api.exception.js';
import { RedisService } from '../redis/redis.service.js';

/**
 * Fixed-window counters in Redis for login, signup and email endpoints (ADR 0006). When Redis
 * is down the limiter lets requests through and logs it: an outage must not lock everyone out.
 */
@Injectable()
export class RateLimiterService {
  private readonly logger = new Logger(RateLimiterService.name);

  constructor(private readonly redis: RedisService) {}

  /** Counts one hit on `key`; throws RATE_LIMITED once `limit` hits happen within the window. */
  async consume(key: string, limit: number, windowSeconds: number): Promise<void> {
    const redisKey = `facilitu:ratelimit:${key}`;
    let count: number;
    let ttl: number;
    try {
      const results = await this.redis.client
        .multi()
        .incr(redisKey)
        .expire(redisKey, windowSeconds, 'NX')
        .ttl(redisKey)
        .exec();
      count = Number(results?.[0]?.[1] ?? 0);
      ttl = Number(results?.[2]?.[1] ?? windowSeconds);
    } catch (error) {
      this.logger.warn(`Rate limiter unavailable, allowing request: ${String(error)}`);
      return;
    }
    if (count > limit) {
      throw new ApiException('RATE_LIMITED', { retryAfterSeconds: Math.max(ttl, 1) });
    }
  }

  /** True once per window. False when Redis is down, so it suits optional work only. */
  async oncePer(key: string, windowSeconds: number): Promise<boolean> {
    const redisKey = `facilitu:once:${key}`;
    const set = this.redis.client.set(redisKey, '1', 'EX', windowSeconds, 'NX');
    return (await set.catch(() => null)) === 'OK';
  }

  /** Clears a counter, e.g. the per-email login counter after a successful login. */
  async reset(key: string): Promise<void> {
    await this.redis.client.del(`facilitu:ratelimit:${key}`).catch(() => undefined);
  }
}
