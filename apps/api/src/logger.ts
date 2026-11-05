import { ConsoleLogger } from '@nestjs/common';

import { enabledLogLevels, type Env } from './config/env.js';

/**
 * Nest's built-in logger with one JSON object per line (no extra logging dependency). Never log
 * personal or financial data (PLAN section 12).
 */
export function createLogger(env: Pick<Env, 'LOG_LEVEL' | 'LOG_FORMAT'>): ConsoleLogger {
  return new ConsoleLogger({
    prefix: 'facilitoo-api',
    json: env.LOG_FORMAT === 'json',
    colors: env.LOG_FORMAT === 'pretty',
    logLevels: enabledLogLevels(env.LOG_LEVEL),
  });
}
