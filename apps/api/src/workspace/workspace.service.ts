import type {
  CreateInviteResponse,
  Invite,
  InvitePreview,
  MeResponse,
  Role,
  WorkspaceDetail,
  WorkspacePhotoSlot,
  WorkspaceSummary,
} from '@facilitu/contracts';
import { hasRole } from '@facilitu/contracts';
import type { Prisma } from '@facilitu/db';
import { Inject, Injectable } from '@nestjs/common';

import type { AuthContext, WorkspaceAuth } from '../auth/auth.context.js';
import { AuthService } from '../auth/auth.service.js';
import { randomToken, sha256 } from '../auth/crypto.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import type { AccessToken } from '../auth/token.service.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { ImagesService, type UploadedImage } from '../images/images.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

const INVITE_TTL_MS = 7 * 86_400_000;

type InviteRow = Prisma.InviteGetPayload<{ include: { invitedBy: { select: { name: true } } } }>;

function toInvite(row: InviteRow): Invite {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    invitedByName: row.invitedBy.name,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
  };
}

/** Narrows an AuthContext after `@MinRole`, which guarantees a workspace and a role. */
export function requireWorkspace(auth: AuthContext): WorkspaceAuth {
  if (!auth.workspaceId || !auth.role) throw new ApiException('NO_WORKSPACE');
  return auth as WorkspaceAuth;
}

@Injectable()
export class WorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly mail: MailService,
    @Inject(APP_CONFIG) private readonly config: Env,
    private readonly images: ImagesService,
    private readonly limiter: RateLimiterService,
  ) {}

  async detail(auth: WorkspaceAuth): Promise<WorkspaceDetail> {
    const workspace = await this.prisma.workspace.findUniqueOrThrow({
      where: { id: auth.workspaceId },
      include: {
        memberships: { include: { user: true }, orderBy: { createdAt: 'asc' } },
      },
    });
    const invites = hasRole(auth.role, 'ADMIN') ? await this.pendingInvites(auth.workspaceId) : [];
    return {
      id: workspace.id,
      name: workspace.name,
      avatarId: workspace.avatarImageId,
      coverId: workspace.coverImageId,
      members: workspace.memberships.map((membership) => ({
        userId: membership.userId,
        name: membership.user.name,
        email: membership.user.email,
        avatarId: membership.user.avatarImageId,
        role: membership.role,
        joinedAt: membership.createdAt.toISOString(),
      })),
      invites,
    };
  }

  async rename(auth: WorkspaceAuth, name: string): Promise<WorkspaceDetail> {
    await this.prisma.workspace.update({ where: { id: auth.workspaceId }, data: { name } });
    return this.detail(auth);
  }

  /** Replaces the household's photo or banner, or removes it with null. */
  async setPhoto(
    auth: WorkspaceAuth,
    slot: WorkspacePhotoSlot,
    file: UploadedImage | null,
  ): Promise<WorkspaceDetail> {
    await this.limiter.consume(`image:workspace:${auth.workspaceId}`, 30, 3600);
    await this.images.replace(
      {
        owner: 'workspace',
        id: auth.workspaceId,
        kind: slot === 'avatar' ? 'WORKSPACE_AVATAR' : 'WORKSPACE_COVER',
      },
      file,
    );
    return this.detail(auth);
  }

  /** A new household owned by the caller. The session keeps its current workspace. */
  async create(auth: AuthContext, name: string): Promise<WorkspaceSummary> {
    const workspace = await this.prisma.workspace.create({
      data: { name, memberships: { create: { userId: auth.userId, role: 'OWNER' } } },
    });
    return { id: workspace.id, name: workspace.name, role: 'OWNER', avatarId: null, coverId: null };
  }

  /**
   * Admins manage members and admins; only owners grant, change or remove the OWNER role. The
   * last owner can never be demoted.
   */
  async updateMemberRole(auth: WorkspaceAuth, userId: string, role: Role): Promise<void> {
    const target = await this.membership(auth.workspaceId, userId);
    if ((target.role === 'OWNER' || role === 'OWNER') && auth.role !== 'OWNER') {
      throw new ApiException('FORBIDDEN');
    }
    if (target.role === role) return;
    await this.prisma.$transaction(async (tx) => {
      if (target.role === 'OWNER') await this.assertAnotherOwner(tx, auth.workspaceId, userId);
      await tx.membership.update({ where: { id: target.id }, data: { role } });
    });
  }

  /** Removes a member, or lets the caller leave. Their private data stays theirs (Phase 3). */
  async removeMember(auth: WorkspaceAuth, userId: string): Promise<void> {
    const target = await this.membership(auth.workspaceId, userId);
    const self = userId === auth.userId;
    if (!self) {
      if (!hasRole(auth.role, 'ADMIN')) throw new ApiException('FORBIDDEN');
      if (target.role === 'OWNER' && auth.role !== 'OWNER') throw new ApiException('FORBIDDEN');
    }
    await this.prisma.$transaction(async (tx) => {
      if (target.role === 'OWNER') await this.assertAnotherOwner(tx, auth.workspaceId, userId);
      await tx.membership.delete({ where: { id: target.id } });
    });
  }

  async createInvite(
    auth: WorkspaceAuth,
    email: string,
    role: Role,
  ): Promise<CreateInviteResponse> {
    if (role === 'OWNER' && auth.role !== 'OWNER') throw new ApiException('FORBIDDEN');
    const existing = await this.prisma.membership.findFirst({
      where: { workspaceId: auth.workspaceId, user: { email } },
    });
    if (existing) throw new ApiException('ALREADY_MEMBER');

    const token = randomToken();
    const now = new Date();
    const [, row] = await this.prisma.$transaction([
      // One live invite per address: a new one replaces the old link.
      this.prisma.invite.updateMany({
        where: { workspaceId: auth.workspaceId, email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: now },
      }),
      this.prisma.invite.create({
        data: {
          workspaceId: auth.workspaceId,
          email,
          role,
          tokenHash: sha256(token),
          invitedById: auth.userId,
          expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
        },
        include: { invitedBy: { select: { name: true } }, workspace: true },
      }),
    ]);
    const url = `${this.config.APP_ORIGIN}/invite/${token}`;
    await this.mail.send({
      template: 'invite',
      to: email,
      inviter: row.invitedBy.name,
      workspace: row.workspace.name,
      url,
    });
    return { invite: toInvite(row), url };
  }

  pendingInvites(workspaceId: string): Promise<Invite[]> {
    return this.prisma.invite
      .findMany({
        where: { workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        include: { invitedBy: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
      })
      .then((rows) => rows.map(toInvite));
  }

  async revokeInvite(auth: WorkspaceAuth, inviteId: string): Promise<void> {
    const result = await this.prisma.invite.updateMany({
      where: { id: inviteId, workspaceId: auth.workspaceId, acceptedAt: null, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new ApiException('NOT_FOUND');
  }

  async previewInvite(token: string): Promise<InvitePreview> {
    const invite = await this.prisma.invite.findUnique({
      where: { tokenHash: sha256(token) },
      include: { invitedBy: { select: { name: true } }, workspace: true },
    });
    if (!invite) throw new ApiException('NOT_FOUND');
    const status = invite.acceptedAt
      ? 'ACCEPTED'
      : invite.revokedAt
        ? 'REVOKED'
        : invite.expiresAt <= new Date()
          ? 'EXPIRED'
          : 'PENDING';
    return {
      workspaceName: invite.workspace.name,
      workspaceAvatarId: invite.workspace.avatarImageId,
      workspaceCoverId: invite.workspace.coverImageId,
      invitedByName: invite.invitedBy.name,
      email: invite.email,
      role: invite.role,
      status,
    };
  }

  /** Joins the invite's workspace and makes it the session's active one. */
  async acceptInvite(
    auth: AuthContext,
    token: string,
  ): Promise<{ me: MeResponse; access: AccessToken }> {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: sha256(token) } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
      throw new ApiException('INVALID_TOKEN');
    }
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (user.email !== invite.email) throw new ApiException('INVITE_EMAIL_MISMATCH');

    await this.prisma.$transaction(async (tx) => {
      const accepted = await tx.invite.updateMany({
        where: { id: invite.id, acceptedAt: null, revokedAt: null },
        data: { acceptedAt: new Date() },
      });
      if (accepted.count === 0) throw new ApiException('INVALID_TOKEN');
      const existing = await tx.membership.findUnique({
        where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: user.id } },
      });
      if (existing) throw new ApiException('ALREADY_MEMBER');
      await tx.membership.create({
        data: { workspaceId: invite.workspaceId, userId: user.id, role: invite.role },
      });
      if (!user.emailVerifiedAt) {
        await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: new Date() } });
      }
    });
    return this.auth.activateWorkspace(auth, invite.workspaceId);
  }

  private async membership(workspaceId: string, userId: string) {
    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) throw new ApiException('NOT_FOUND');
    return membership;
  }

  private async assertAnotherOwner(
    tx: Prisma.TransactionClient,
    workspaceId: string,
    exceptUserId: string,
  ): Promise<void> {
    const owners = await tx.membership.count({
      where: { workspaceId, role: 'OWNER', userId: { not: exceptUserId } },
    });
    if (owners === 0) throw new ApiException('LAST_OWNER');
  }
}
