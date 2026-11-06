import { z } from 'zod';

/** WebAuthn options and responses travel as the standard JSON shapes, untouched. */
const webauthnJson = z.record(z.string(), z.unknown());

export const passkeyOptionsResponseSchema = z.object({ options: webauthnJson });

/** What `navigator.credentials` (or the native passkey API) returned, as JSON. */
export const passkeyCredentialSchema = z.looseObject({
  id: z.string().min(1).max(1500),
  rawId: z.string().min(1).max(1500),
  type: z.literal('public-key'),
  response: webauthnJson,
});

export const registerPasskeyRequestSchema = z.object({
  credential: passkeyCredentialSchema,
  /** Shown in Settings; the client suggests one from the device. */
  name: z.string().trim().min(1).max(60),
});

export const passkeyLoginRequestSchema = z.object({ credential: passkeyCredentialSchema });

export const passkeySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Synced by a password manager or the platform, so it works on the person's other devices. */
  synced: z.boolean(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
});
export type Passkey = z.infer<typeof passkeySchema>;
export const passkeyListSchema = z.object({ passkeys: z.array(passkeySchema) });
