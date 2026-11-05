import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
export type LogLevel = (typeof logLevels)[number];

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  REDIS_URL: z
    .url()
    .refine((value) => /^rediss?:\/\//.test(value), { message: 'must start with redis://' }),
  LOG_LEVEL: z.enum(logLevels).default('log'),
  LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),
  /** How often the system heartbeat job runs; proves the queue pipeline end to end. */
  HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
  /** Stamped after each heartbeat; read by the container healthcheck. */
  HEARTBEAT_FILE: z.string().min(1).default('/tmp/facilitoo-worker-heartbeat'),
});

export type Env = z.infer<typeof envSchema>;

/** Validates the environment once at boot, naming bad variables without printing values. */
export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${problems}`);
  }
  return result.data;
}

export function enabledLogLevels(minimum: LogLevel): LogLevel[] {
  return logLevels.slice(0, logLevels.indexOf(minimum) + 1);
}
