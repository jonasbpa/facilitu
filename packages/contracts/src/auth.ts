import { z } from 'zod';

export const roles = ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] as const;
export const roleSchema = z.enum(roles);
export type Role = z.infer<typeof roleSchema>;

/** Higher rank includes every permission of the lower ones. */
export const roleRank: Record<Role, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };

export function hasRole(role: Role | null | undefined, minimum: Role): boolean {
  return role !== null && role !== undefined && roleRank[role] >= roleRank[minimum];
}

/** Trimmed and lowercased, as stored. */
export const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

export const PASSWORD_MIN_LENGTH = 10;
export const passwordSchema = z.string().min(PASSWORD_MIN_LENGTH).max(128);

export const personNameSchema = z.string().trim().min(1).max(80);
export const workspaceNameSchema = z.string().trim().min(1).max(80);

/** Opaque one-time token from an email link or an invite URL. */
export const linkTokenSchema = z.string().min(20).max(200);
export const bootstrapTokenSchema = z.string().trim().min(32).max(128);

export const signupRequestSchema = z.object({
  name: personNameSchema,
  email: emailSchema,
  password: passwordSchema,
  /** Required unless joining through an invite. */
  workspaceName: workspaceNameSchema.optional(),
  inviteToken: linkTokenSchema.optional(),
  bootstrapToken: bootstrapTokenSchema.optional(),
});
export type SignupRequest = z.infer<typeof signupRequestSchema>;

export const signupStatusSchema = z.object({
  bootstrapRequired: z.boolean(),
  /** Whether the instance can currently accept signups without an invite. */
  signupOpen: z.boolean(),
});
export type SignupStatus = z.infer<typeof signupStatusSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshRequestSchema = z.object({
  /** Native apps send the refresh token in the body; the web app uses its httpOnly cookie. */
  refreshToken: z.string().min(1).max(300).optional(),
});

export const switchWorkspaceRequestSchema = z.object({ workspaceId: z.uuid() });

export const verifyEmailRequestSchema = z.object({ token: linkTokenSchema });
export const forgotPasswordRequestSchema = z.object({ email: emailSchema });
export const resetPasswordRequestSchema = z.object({
  token: linkTokenSchema,
  password: passwordSchema,
});
export const changePasswordRequestSchema = z.object({
  /** Required when the account already has a password. */
  currentPassword: z.string().min(1).max(128).optional(),
  newPassword: passwordSchema,
});

export const updateProfileRequestSchema = z.object({ name: personNameSchema });
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

/** Sends a confirmation link to the new address; the account moves only once it is opened. */
export const changeEmailRequestSchema = z.object({
  newEmail: emailSchema,
  /** Required when the account has a password. */
  password: z.string().min(1).max(128).optional(),
});
export type ChangeEmailRequest = z.infer<typeof changeEmailRequestSchema>;

export const confirmEmailChangeRequestSchema = z.object({ token: linkTokenSchema });

/** Photos are referenced by id; clients build the URL with `imagePath`. */
export const imageIdSchema = z.uuid().nullable();

export const workspaceSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: roleSchema,
  avatarId: imageIdSchema,
  coverId: imageIdSchema,
});
export type WorkspaceSummary = z.infer<typeof workspaceSummarySchema>;

export const meResponseSchema = z.object({
  instanceOwner: z.boolean().optional(),
  user: z.object({
    id: z.uuid(),
    name: z.string(),
    email: z.string(),
    emailVerified: z.boolean(),
    /** Address waiting for its confirmation link to be opened, if any. */
    pendingEmail: z.string().nullable(),
    avatarId: imageIdSchema,
    /** Second sign-in step with an authenticator app. */
    /** How this person can sign in; at least one stays on. */
    signIn: z.object({
      password: z.boolean(),
      /** Linked Google and GitHub accounts. */
      oauth: z.array(z.enum(['google', 'github'])),
      /** Registered passkeys. */
      passkeys: z.number().int().min(0),
    }),
    mfa: z.object({
      totp: z.boolean(),
      /** Unused recovery codes; 0 when the second step is off. */
      recoveryCodesLeft: z.number().int().min(0),
    }),
    /** Alerts by email too (in-app always). */
    notifyByEmail: z.boolean(),
    /** The monthly summary by email on the first day of the month. */
    monthlyReportEmail: z.boolean(),
    /** Alerts as push messages on this person's phones. */
    notifyByPush: z.boolean(),
  }),
  /** The workspace this session works in; null when the user belongs to none. */
  workspace: workspaceSummarySchema.nullable(),
  workspaces: z.array(workspaceSummarySchema),
});
export type MeResponse = z.infer<typeof meResponseSchema>;

/** Sent only to native clients (header `x-facilitu-client: native`); the web uses cookies. */
export const nativeTokensSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  accessTokenExpiresAt: z.iso.datetime(),
});
export type NativeTokens = z.infer<typeof nativeTokensSchema>;

export const authResponseSchema = meResponseSchema.extend({
  tokens: nativeTokensSchema.optional(),
});
export type AuthResponse = z.infer<typeof authResponseSchema>;

export const sessionInfoSchema = z.object({
  id: z.uuid(),
  userAgent: z.string().nullable(),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime(),
  current: z.boolean(),
});
export const sessionListSchema = z.object({ sessions: z.array(sessionInfoSchema) });
export type SessionInfo = z.infer<typeof sessionInfoSchema>;

/** Header native clients send to receive tokens in the body. */
export const NATIVE_CLIENT_HEADER = 'x-facilitu-client';
