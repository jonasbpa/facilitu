import { API_PREFIX } from '@facilitoo/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';

import type { Env } from './config/env';
import { AllExceptionsFilter } from './errors/all-exceptions.filter';
import { RedisIoAdapter } from './realtime/redis-io.adapter';

export interface ConfigureAppOptions {
  /** Skip the Redis adapter (tests); production always fans out through Redis. */
  inMemorySockets?: boolean;
}

/** Shared by main.ts and the tests so both run the same HTTP and socket setup. */
export function configureApp(
  app: NestExpressApplication,
  env: Pick<Env, 'APP_ORIGIN' | 'REDIS_URL'>,
  { inMemorySockets = false }: ConfigureAppOptions = {},
): void {
  app.setGlobalPrefix(API_PREFIX.replace(/^\//, ''));
  app.useGlobalFilters(new AllExceptionsFilter());
  app.useWebSocketAdapter(
    new RedisIoAdapter(app, {
      appOrigin: env.APP_ORIGIN,
      redisUrl: inMemorySockets ? null : env.REDIS_URL,
    }),
  );
  // Caddy (and Cloudflare in front of it) proxy every request; trust only private hops.
  app.set('trust proxy', 'loopback, linklocal, uniquelocal');
  app.disable('x-powered-by');
  app.enableShutdownHooks();
}
