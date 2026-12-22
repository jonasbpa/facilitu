import { bootstrapTokenSchema } from '@facilitu/contracts';
import { defaultMailFrom } from '@facilitu/mail';
import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose'] as const;
export type LogLevel = (typeof logLevels)[number];

const url = (protocols: readonly string[]) =>
  z.url().refine((value) => protocols.some((protocol) => value.startsWith(`${protocol}://`)), {
    message: `must start with ${protocols.map((p) => `${p}://`).join(' or ')}`,
  });

/** Unset and empty (`KEY=` in an .env file) both mean "not configured". */
const optionalSecret = z
  .string()
  .trim()
  .optional()
  .transform((value) => value || undefined);

/** MAIL_TRANSPORT=resend without a key would drop every email silently: refuse to boot. */
export function requireResendKey(
  env: { MAIL_TRANSPORT: string; RESEND_API_KEY?: string | undefined },
  context: z.RefinementCtx,
): void {
  if (env.MAIL_TRANSPORT === 'resend' && !env.RESEND_API_KEY) {
    context.addIssue({
      code: 'custom',
      path: ['RESEND_API_KEY'],
      message: 'required when MAIL_TRANSPORT=resend',
    });
  }
}

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    /** Interface to bind; 0.0.0.0 inside containers. */
    HOST: z.string().min(1).default('0.0.0.0'),
    DATABASE_URL: url(['postgres', 'postgresql']),
    REDIS_URL: url(['redis', 'rediss']),
    /** Public origin of the web app (scheme + host). Browser websocket handshakes must match it. */
    APP_ORIGIN: url(['http', 'https']).transform((value) => new URL(value).origin),
    /**
     * Proxies allowed to set X-Forwarded-For, in Express "trust proxy" terms: a number of hops
     * (`1`) or a list of addresses and names (`loopback`). The default fits an API behind a proxy
     * on the same host. In production the host nginx reaches the container through the Docker
     * bridge gateway, so compose sets `1`: nginx overwrites X-Forwarded-For with the single
     * client address, and the port is published on loopback only.
     */
    TRUST_PROXY: z
      .string()
      .trim()
      .min(1)
      .default('loopback')
      .transform((value) => (/^\d+$/.test(value) ? Number(value) : value)),
    LOG_LEVEL: z.enum(logLevels).default('log'),
    /** `json` for structured logs (default), `pretty` for local reading. */
    LOG_FORMAT: z.enum(['json', 'pretty']).default('json'),
    /** HMAC key for access tokens. At least 32 characters: openssl rand -hex 32. */
    AUTH_SECRET: z.string().min(32),
    /** Access token lifetime (ADR 0006: about 15 minutes). */
    ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    /** Sessions expire after this many days without a refresh. */
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    /**
     * After setup, signup requires an invite unless `open` is set explicitly.
     */
    SIGNUP_MODE: z.enum(['invite', 'open']).default('invite'),
    /** Required to create the first household. Generate with `openssl rand -hex 32`. */
    BOOTSTRAP_TOKEN: optionalSecret.pipe(bootstrapTokenSchema.optional()),
    /**
     * `resend` sends through Resend (needs RESEND_API_KEY), `mailpit` delivers to the local
     * Mailpit inbox, `log` only logs that an email was due.
     */
    MAIL_TRANSPORT: z.enum(['log', 'mailpit', 'resend']).default('log'),
    MAILPIT_URL: z.url().default('http://127.0.0.1:8025'),
    MAIL_FROM: z.preprocess((value) => (value === '' ? undefined : value), z.email().optional()),
    /** Resend API key (resend.com → API Keys, sending access only). */
    RESEND_API_KEY: optionalSecret,
    /**
     * Value of the custom header Pluggy sends on webhooks (set when registering POST /webhooks).
     * Without it the webhook endpoint answers 404 and connections sync only daily.
     */
    PLUGGY_WEBHOOK_SECRET: optionalSecret,
    /** Pluggy application id; webhooks for another clientId are refused. */
    PLUGGY_CLIENT_ID: optionalSecret,
    PLUGGY_CLIENT_SECRET: optionalSecret,
    /**
     * Seals the households' LLM API keys in the database: openssl rand -hex 32. Without it the
     * assistant is unavailable. Changing it makes every saved key unreadable, so they are entered
     * again. The worker needs the same value.
     */
    /**
     * Google sign-in (console.cloud.google.com → APIs & Services → Credentials → OAuth client,
     * type Web application). Redirect URI: <APP_ORIGIN>/api/auth/oauth/google/callback.
     * Without both, the Google button is hidden.
     */
    GOOGLE_CLIENT_ID: optionalSecret,
    GOOGLE_CLIENT_SECRET: optionalSecret,
    /**
     * GitHub sign-in (github.com/settings/developers → OAuth Apps). Callback URL:
     * <APP_ORIGIN>/api/auth/oauth/github/callback. Without both, the GitHub button is hidden.
     */
    GITHUB_CLIENT_ID: optionalSecret,
    GITHUB_CLIENT_SECRET: optionalSecret,
    /**
     * Origins of the Android app for passkeys, comma-separated:
     * `android:apk-key-hash:<base64url SHA-256 of the signing certificate>`. The site's own origin
     * (APP_ORIGIN) is always accepted. Empty: passkeys work on the web only.
     */
    PASSKEY_ANDROID_ORIGINS: z
      .string()
      .optional()
      .transform((value) =>
        (value ?? '')
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.startsWith('android:apk-key-hash:')),
      ),
    /** Web push: public half of the worker's VAPID pair. Empty: browsers cannot subscribe. */
    VAPID_PUBLIC_KEY: optionalSecret,
    INSTANCE_CONFIG_KEY: optionalSecret.pipe(z.string().min(32).optional()),
    FACILITU_VERSION: optionalSecret,
    AI_KEY_SECRET: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.string().min(32).optional(),
    ),
  })
  .superRefine(requireResendKey)
  .transform((env) => ({ ...env, MAIL_FROM: env.MAIL_FROM ?? defaultMailFrom(env.APP_ORIGIN) }));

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
