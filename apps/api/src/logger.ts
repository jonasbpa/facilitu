import { ConsoleLogger } from '@nestjs/common';

import { enabledLogLevels, type Env } from './config/env.js';

/**
 * Nest's built-in logger with one JSON object per line (no extra logging dependency). Never log
 * personal or financial data (docs/architecture.md).
 */
export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'LOG_FORMAT'>): ConsoleLogger {
  return new ConsoleLogger({
    prefix: 'facilitu-api',
    json: env.LOG_FORMAT === 'json',
    colors: env.LOG_FORMAT === 'pretty',
    logLevels: enabledLogLevels(env.LOG_LEVEL),
  });
}
