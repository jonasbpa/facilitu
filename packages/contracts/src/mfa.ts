import { z } from 'zod';

import { authResponseSchema } from './auth.js';

/** A 6-digit authenticator code, or a recovery code (`xxxxx-xxxxx`). Spaces are ignored. */
export const mfaCodeSchema = z
  .string()
  .transform((value) => value.replace(/\s+/g, '').toLowerCase())
  .pipe(z.string().regex(/^(\d{6}|[a-z2-7]{5}-?[a-z2-7]{5})$/));

export const RECOVERY_CODE_COUNT = 10;

/** Login answer when the password was right but the account also asks for a code. */
export const mfaChallengeSchema = z.object({
  mfaRequired: z.literal(true),
  /** Short-lived proof that the first step passed; sent back with the code. */
  mfaToken: z.string(),
});
export type MfaChallenge = z.infer<typeof mfaChallengeSchema>;

export const loginResponseSchema = z.union([authResponseSchema, mfaChallengeSchema]);
export type LoginResponse = z.infer<typeof loginResponseSchema>;

export function isMfaChallenge(response: LoginResponse): response is MfaChallenge {
  return 'mfaRequired' in response;
}

export const verifyMfaRequestSchema = z.object({
  mfaToken: z.string().min(20).max(2000),
  code: mfaCodeSchema,
});

/** Starts linking an authenticator app; nothing changes for sign-in until it is confirmed. */
export const totpSetupResponseSchema = z.object({
  /** Base32, for typing into the app by hand. */
  secret: z.string(),
  /** `otpauth://` link: shown as a QR code, or opened directly on the phone. */
  otpauthUrl: z.string(),
});
export type TotpSetupResponse = z.infer<typeof totpSetupResponseSchema>;

export const enableTotpRequestSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/),
});

export const recoveryCodesResponseSchema = z.object({
  /** Shown once; only their hashes are kept. */
  recoveryCodes: z.array(z.string()),
});
export type RecoveryCodesResponse = z.infer<typeof recoveryCodesResponseSchema>;

/** Turning the second step off, or new recovery codes, asks for a current code. */
export const mfaConfirmRequestSchema = z.object({ code: mfaCodeSchema });
