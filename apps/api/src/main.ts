import 'reflect-metadata';

import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module.js';
import { parseEnv } from './config/env.js';
import { configureApp } from './configure-app.js';
import { createLogger } from './logger.js';

async function bootstrap(): Promise<void> {
  const env = parseEnv(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(env), {
    logger: createLogger(env),
    // Close idle keep-alive sockets on shutdown so SIGTERM does not wait for clients.
    forceCloseConnections: true,
  });
  configureApp(app, env);
  await app.listen(env.PORT, env.HOST);
  Logger.log(`Listening on ${env.HOST}:${String(env.PORT)}`, 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  new ConsoleLogger({ json: true, prefix: 'facilitoo-api' }).fatal(
    error instanceof Error ? error.message : String(error),
    'Bootstrap',
  );
  process.exit(1);
});
