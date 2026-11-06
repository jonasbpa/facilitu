import { API_PREFIX } from '@facilitoo/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';

import type { Env } from './config/env.js';
import { originCheckMiddleware } from './auth/origin-check.middleware.js';
import { AllExceptionsFilter } from './errors/all-exceptions.filter.js';
import { httpLogMiddleware } from './http-log.middleware.js';
import { RedisIoAdapter } from './realtime/redis-io.adapter.js';

export interface ConfigureAppOptions {
  /** Skip the Redis adapter (tests); production always fans out through Redis. */
  inMemorySockets?: boolean;
}

/** Shared by main.ts and the tests so both run the same HTTP and socket setup. */
export function configureApp(
  app: NestExpressApplication,
  env: Pick<Env, 'APP_ORIGIN' | 'REDIS_URL' | 'TRUST_PROXY'>,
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
  // nginx (behind Cloudflare) proxies every request and sends the real client IP; only the
  // configured hops may set X-Forwarded-For, so req.ip cannot be spoofed by clients.
  app.set('trust proxy', env.TRUST_PROXY);
  app.use(httpLogMiddleware());
  app.use(originCheckMiddleware(env.APP_ORIGIN));
  app.disable('x-powered-by');
  app.enableShutdownHooks();
}
