import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
export type LogLevel = (typeof logLevels)[number];

const url = (protocols: readonly string[]) =>
  z.url().refine((value) => protocols.some((protocol) => value.startsWith(`${protocol}://`)), {
    message: `must start with ${protocols.map((p) => `${p}://`).join(' or ')}`,
  });

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
  /** Interface to bind; 0.0.0.0 inside containers. */
  HOST: z.string().min(1).default('0.0.0.0'),
  DATABASE_URL: url(['postgres', 'postgresql']),
  REDIS_URL: url(['redis', 'rediss']),
  /** Public origin of the web app (scheme + host). Browser websocket handshakes must match it. */
  APP_ORIGIN: z.url().transform((value) => new URL(value).origin),
  /**
   * Hops allowed to set X-Forwarded-For, in Express "trust proxy" syntax. The default trusts only
   * a reverse proxy on the same host. In Docker the host nginx reaches the container through the
   * bridge gateway, a private address, so production sets `loopback, uniquelocal`.
   */
  TRUST_PROXY: z.string().trim().min(1).default('loopback'),
  LOG_LEVEL: z.enum(logLevels).default('log'),
  /** `json` for structured logs (default), `pretty` for local reading. */
  LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),
});

export type Env = z.infer<typeof envSchema>;

/**
 * Validates the environment once at boot. The error lists the offending variable names and
 * the reasons, never their values, since several of them hold credentials.
 */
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

/** Log levels enabled for a minimum level, in Nest's terms. */
export function enabledLogLevels(minimum: LogLevel): LogLevel[] {
  return logLevels.slice(0, logLevels.indexOf(minimum) + 1);
}
