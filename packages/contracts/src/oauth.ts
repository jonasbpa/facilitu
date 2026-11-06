import { z } from 'zod';

/** Sign-in with another account. Each one appears only when the server has its credentials. */
export const oauthProviders = ['google', 'github'] as const;
export const oauthProviderSchema = z.enum(oauthProviders);
export type OAuthProviderName = z.infer<typeof oauthProviderSchema>;

export const oauthProvidersResponseSchema = z.object({
  providers: z.array(oauthProviderSchema),
});

/**
 * `login` signs in (or creates the account); `link` adds the provider to the signed-in account.
 * `native` makes the provider's answer come back to the app (`facilitu://oauth-callback`).
 */
export const oauthStartRequestSchema = z.object({
  client: z.enum(['web', 'native']),
  intent: z.enum(['login', 'link']),
  /** Path inside the app to land on after a web login. */
  redirect: z
    .string()
    .max(500)
    .regex(/^\/(?!\/)/)
    .optional(),
});
export type OAuthStartRequest = z.infer<typeof oauthStartRequestSchema>;

/** Open this URL in the browser (or the system browser on the phone). */
export const oauthStartResponseSchema = z.object({ url: z.url() });

/** The `code` the callback page received; answered like a login. */
export const oauthExchangeRequestSchema = z.object({ code: z.string().min(20).max(2000) });

/** Where the provider's answer lands, on the web and in the app. */
export const OAUTH_CALLBACK_PATH = '/oauth-callback';
export const NATIVE_OAUTH_CALLBACK = 'facilitu://oauth-callback';
