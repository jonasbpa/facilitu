import 'reflect-metadata';

import { ConsoleLogger, Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';

import { enabledLogLevels, parseEnv } from './config/env.js';
import { WorkerModule } from './worker.module.js';

async function bootstrap(): Promise<void> {
  const env = parseEnv(process.env);
  const app = await NestFactory.createApplicationContext(WorkerModule.forRoot(env), {
    logger: new ConsoleLogger({
      prefix: 'facilitoo-worker',
      json: env.LOG_FORMAT === 'json',
      colors: env.LOG_FORMAT === 'pretty',
      logLevels: enabledLogLevels(env.LOG_LEVEL),
    }),
  });
  // SIGTERM closes the BullMQ workers, letting active jobs finish, then exits.
  app.enableShutdownHooks();
  Logger.log('Worker started', 'Bootstrap');
}

bootstrap().catch((error: unknown) => {
  new ConsoleLogger({ json: true, prefix: 'facilitoo-worker' }).fatal(
    error instanceof Error ? error.message : String(error),
    'Bootstrap',
  );
  process.exit(1);
});
