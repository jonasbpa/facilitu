import { defaultMailFrom } from '@facilitu/mail';
import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
export type LogLevel = (typeof logLevels)[number];

/** Unset and empty (`KEY=` in an .env file) both mean "not configured". */
const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    REDIS_URL: z
      .url()
      .refine((value) => /^rediss?:\/\//.test(value), { message: 'must start with redis://' }),
    DATABASE_URL: z.url().refine((value) => /^postgres(ql)?:\/\//.test(value), {
      message: 'must start with postgresql://',
    }),
    LOG_LEVEL: z.enum(logLevels).default('log'),
    LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),
    /** How often the system heartbeat job runs; proves the queue pipeline end to end. */
    HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(1_000).default(60_000),
    /** Stamped after each heartbeat; read by the container healthcheck. */
    HEARTBEAT_FILE: z.string().min(1).default('/tmp/facilitu-worker-heartbeat'),
    /**
     * Pluggy application credentials (dashboard → Applications). Without them, syncs fail with
     * PROVIDER_NOT_CONFIGURED and the rest of the app keeps working.
     */
    PLUGGY_CLIENT_ID: optionalSecret,
    PLUGGY_CLIENT_SECRET: optionalSecret,
    PLUGGY_API_URL: z.url().default('https://api.pluggy.ai'),
    /** First sync of a connection reads this much history, once (docs/architecture.md). */
    SYNC_HISTORY_DAYS: z.coerce.number().int().min(1).max(365).default(365),
    /** Later syncs re-read this many days before the last sync, for late-posting transactions. */
    SYNC_OVERLAP_DAYS: z.coerce.number().int().min(0).max(60).default(7),
    /** Daily reconcile for missed webhooks, cron in America/Sao_Paulo. */
    RECONCILE_CRON: z.string().min(9).default('0 6 * * *'),
    /** Public origin of the web app, for links in alert and report emails. */
    APP_ORIGIN: z
      .url()
      .refine((value) => /^https?:\/\//.test(value), {
        message: 'must start with http:// or https://',
      })
      .default('http://localhost:5173')
      .transform((value) => new URL(value).origin),
    /** Same email settings as the api: log, mailpit or resend (needs RESEND_API_KEY). */
    MAIL_TRANSPORT: z.enum(['log', 'mailpit', 'resend']).default('log'),
    MAILPIT_URL: z.url().default('http://127.0.0.1:8025'),
    MAIL_FROM: z.preprocess((value) => (value === '' ? undefined : value), z.email().optional()),
    RESEND_API_KEY: optionalSecret,
    /** The api's AI_KEY_SECRET: opens the households' LLM keys. Without it nothing is categorized. */
    AI_KEY_SECRET: optionalSecret,
    /** Web push pair from `node scripts/generate-vapid-keys.mjs`. Without it, browsers get no push. */
    VAPID_PUBLIC_KEY: optionalSecret,
    VAPID_PRIVATE_KEY: optionalSecret,
    INSTANCE_CONFIG_KEY: optionalSecret.pipe(z.string().min(32).optional()),
  })
  .superRefine((env, context) => {
    if (env.MAIL_TRANSPORT === 'resend' && !env.RESEND_API_KEY) {
      context.addIssue({
        code: 'custom',
        path: ['RESEND_API_KEY'],
        message: 'required when MAIL_TRANSPORT=resend',
      });
    }
    if (Boolean(env.VAPID_PUBLIC_KEY) !== Boolean(env.VAPID_PRIVATE_KEY)) {
      context.addIssue({
        code: 'custom',
        path: ['VAPID_PRIVATE_KEY'],
        message: 'VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY go together',
      });
    }
  })
  .transform((env) => ({ ...env, MAIL_FROM: env.MAIL_FROM ?? defaultMailFrom(env.APP_ORIGIN) }));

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
