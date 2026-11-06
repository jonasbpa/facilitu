import { z } from 'zod';

import { emailSchema, imageIdSchema, roleSchema, workspaceNameSchema } from './auth.js';

export const memberSchema = z.object({
  userId: z.uuid(),
  name: z.string(),
  email: z.string(),
  avatarId: imageIdSchema,
  role: roleSchema,
  joinedAt: z.iso.datetime(),
});
export type Member = z.infer<typeof memberSchema>;

export const inviteSchema = z.object({
  id: z.uuid(),
  email: z.string(),
  role: roleSchema,
  invitedByName: z.string(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type Invite = z.infer<typeof inviteSchema>;

export const workspaceDetailSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  avatarId: imageIdSchema,
  coverId: imageIdSchema,
  members: z.array(memberSchema),
  /** Pending invites; only admins and owners see them, others get an empty list. */
  invites: z.array(inviteSchema),
});
export type WorkspaceDetail = z.infer<typeof workspaceDetailSchema>;

export const createWorkspaceRequestSchema = z.object({ name: workspaceNameSchema });
export const updateWorkspaceRequestSchema = z.object({ name: workspaceNameSchema });
export const updateMemberRequestSchema = z.object({ role: roleSchema });

export const createInviteRequestSchema = z.object({
  email: emailSchema,
  role: roleSchema,
});
export type CreateInviteRequest = z.infer<typeof createInviteRequestSchema>;

export const createInviteResponseSchema = z.object({
  invite: inviteSchema,
  /** Link to share (for example by message) in addition to the email. */
  url: z.url(),
});
export type CreateInviteResponse = z.infer<typeof createInviteResponseSchema>;

/** Public preview of an invite, shown before signing up or accepting. */
export const invitePreviewSchema = z.object({
  workspaceName: z.string(),
  workspaceAvatarId: imageIdSchema,
  workspaceCoverId: imageIdSchema,
  invitedByName: z.string(),
  email: z.string(),
  role: roleSchema,
  status: z.enum(['PENDING', 'ACCEPTED', 'EXPIRED', 'REVOKED']),
});
export type InvitePreview = z.infer<typeof invitePreviewSchema>;
