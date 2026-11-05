import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

const ERROR_LOG_INTERVAL_MS = 30_000;

/**
 * Creates a Redis connection that reconnects forever but logs failures at most every 30 s.
 *
 * @param maxRetriesPerRequest `1` fails commands quickly while disconnected (health checks);
 *   `null` queues them until Redis is back (pub/sub).
 */
export function createRedisConnection(
  url: string,
  logger: Logger,
  name: string,
  maxRetriesPerRequest: number | null = 1,
): Redis {
  const client = new Redis(url, {
    connectionName: `facilitoo-api-${name}`,
    maxRetriesPerRequest,
    // Without a queue, health checks fail at once while Redis is down instead of waiting.
    enableOfflineQueue: maxRetriesPerRequest === null,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
  });
  let lastErrorAt = 0;
  client.on('error', (error: Error) => {
    const now = Date.now();
    if (now - lastErrorAt >= ERROR_LOG_INTERVAL_MS) {
      lastErrorAt = now;
      logger.warn(`Redis (${name}) unavailable: ${error.message}`);
    }
  });
  return client;
}

@Injectable()
export class RedisService implements OnApplicationShutdown {
  private readonly logger = new Logger(RedisService.name);
  readonly client: Redis;

  constructor(@Inject(APP_CONFIG) config: Env) {
    this.client = createRedisConnection(config.REDIS_URL, this.logger, 'commands');
  }

  /** Round trip used by readiness. */
  async ping(): Promise<void> {
    await this.client.ping();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.client.quit().catch(() => this.client.disconnect());
  }
}
