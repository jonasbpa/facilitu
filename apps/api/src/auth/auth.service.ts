import { randomUUID } from 'node:crypto';

import type {
  LoginRequest,
  MeResponse,
  MfaChallenge,
  Role,
  SessionInfo,
  SignupRequest,
  SignupStatus,
  WorkspaceSummary,
  PushDeviceRequest,
  WebPushSubscriptionRequest,
} from '@facilitu/contracts';
import { type EmailTokenPurpose, Prisma } from '@facilitu/db';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { ImagesService, type UploadedImage } from '../images/images.service.js';
import { MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthContext, ClientMeta } from './auth.context.js';
import {
  hashPassword,
  needsRehash,
  randomToken,
  safeEqual,
  sha256,
  verifyPassword,
} from './crypto.js';
import { MfaService } from './mfa.service.js';
import { RateLimiterService } from './rate-limiter.service.js';
import { type AccessToken, TokenService } from './token.service.js';

const DAY_MS = 86_400_000;
const VERIFY_EMAIL_TTL_MS = DAY_MS;
const RESET_PASSWORD_TTL_MS = 3_600_000;
const CHANGE_EMAIL_TTL_MS = DAY_MS;
/**
 * A refresh token that was just rotated is answered with 401 instead of revoking the session:
 * two tabs refreshing at once is normal, not theft. Older reuse revokes the session.
 */
export const REFRESH_GRACE_MS = 30_000;

/** Everything a successful sign-in hands to the controller. */
export interface IssuedSession {
  me: MeResponse;
  access: AccessToken;
  refreshToken: string;
  sessionExpiresAt: Date;
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  /** Verified against for unknown emails, so login takes as long whether the account exists. */
  private dummyHash: Promise<string> | undefined;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: Env,
    private readonly tokens: TokenService,
    private readonly mail: MailService,
    private readonly limiter: RateLimiterService,
    private readonly images: ImagesService,
    private readonly mfa: MfaService,
  ) {}

  // --- Sign-up and sign-in ---------------------------------------------------------------------

  async signupStatus(
    db: Pick<Prisma.TransactionClient, 'workspace' | 'user'> = this.prisma,
  ): Promise<SignupStatus> {
    const bootstrapRequired =
      !(await db.workspace.findFirst({ select: { id: true } })) &&
      !(await db.user.findFirst({ select: { id: true } }));
    return {
      bootstrapRequired,
      signupOpen: bootstrapRequired
        ? Boolean(this.config.BOOTSTRAP_TOKEN)
        : this.config.SIGNUP_MODE === 'open',
    };
  }

  async assertSignupAllowed(
    tx: Prisma.TransactionClient,
    bootstrapToken?: string,
  ): Promise<boolean> {
    // With ReadCommitted, the check sees the household created by the previous lock holder.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('facilitu:signup'))`;
    const status = await this.signupStatus(tx);
    this.checkSignupPolicy(status, bootstrapToken);
    return status.bootstrapRequired;
  }

  private checkSignupPolicy(
    { bootstrapRequired, signupOpen }: SignupStatus,
    bootstrapToken?: string,
  ) {
    if (bootstrapRequired) {
      const expected = this.config.BOOTSTRAP_TOKEN;
      if (!expected || !bootstrapToken || !safeEqual(bootstrapToken, expected)) {
        throw new ApiException('BOOTSTRAP_TOKEN_REQUIRED');
      }
    } else if (!signupOpen) {
      throw new ApiException('SIGNUP_CLOSED');
    }
  }

  async signup(input: SignupRequest, client: ClientMeta): Promise<IssuedSession> {
    await this.limiter.consume(`signup:ip:${client.ip}`, 10, 3600);

    const invite = input.inviteToken ? await this.findPendingInvite(input.inviteToken) : null;
    if (input.inviteToken && !invite) throw new ApiException('INVALID_TOKEN');
    if (invite && invite.email !== input.email) throw new ApiException('INVITE_EMAIL_MISMATCH');
    if (!invite) this.checkSignupPolicy(await this.signupStatus(), input.bootstrapToken);
    const passwordHash = await hashPassword(input.password);
    let created: { userId: string; workspaceId: string };
    try {
      created = await this.prisma.$transaction(
        async (tx) => {
          let claimInstance = false;
          if (!invite) {
            claimInstance = await this.assertSignupAllowed(tx, input.bootstrapToken);
            if (!input.workspaceName) {
              throw new ApiException('VALIDATION_FAILED', undefined, [
                { path: ['workspaceName'], code: 'REQUIRED' },
              ]);
            }
          }
          const user = await tx.user.create({
            data: {
              email: input.email,
              name: input.name,
              passwordHash,
              // Opening the invite link proves the address.
              emailVerifiedAt: invite ? new Date() : null,
            },
          });
          if (invite) {
            const now = new Date();
            const accepted = await tx.invite.updateMany({
              where: { id: invite.id, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
              data: { acceptedAt: now },
            });
            if (accepted.count === 0) throw new ApiException('INVALID_TOKEN');
            await tx.membership.create({
              data: { workspaceId: invite.workspaceId, userId: user.id, role: invite.role },
            });
            return { userId: user.id, workspaceId: invite.workspaceId };
          }
          const workspace = await tx.workspace.create({
            data: {
              name: input.workspaceName ?? '',
              memberships: { create: { userId: user.id, role: 'OWNER' } },
            },
          });
          if (claimInstance) {
            await tx.instanceSettings.upsert({
              where: { id: 1 },
              create: { ownerUserId: user.id },
              update: { ownerUserId: user.id },
            });
            await tx.instanceEvent.create({
              data: { actorId: user.id, type: 'admin', result: 'succeeded', code: 'bootstrap' },
            });
          }
          return { userId: user.id, workspaceId: workspace.id };
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException('EMAIL_TAKEN');
      throw error;
    }

    if (!invite) await this.sendVerification(created.userId);
    return this.createSession(created.userId, created.workspaceId, client);
  }

  async login(input: LoginRequest, client: ClientMeta): Promise<IssuedSession | MfaChallenge> {
    await this.limiter.consume(`login:ip:${client.ip}`, 30, 900);
    await this.limiter.consume(`login:email:${input.email}`, 10, 900);

    const user = await this.prisma.user.findUnique({ where: { email: input.email } });
    // Accounts without a password (Google, GitHub, passkey) take the same time to refuse.
    const valid = user?.passwordHash
      ? await verifyPassword(input.password, user.passwordHash)
      : await verifyPassword(input.password, await this.getDummyHash()).then(() => false);
    if (!user?.passwordHash || !valid) throw new ApiException('INVALID_CREDENTIALS');

    await this.limiter.reset(`login:email:${input.email}`);
    if (needsRehash(user.passwordHash)) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(input.password) },
      });
    }
    return this.signIn(user.id, client);
  }

  /**
   * The last step of every sign-in once the person is identified (password, Google, GitHub):
   * a session, or a second-step challenge when the account has an authenticator app.
   */
  async signIn(
    userId: string,
    client: ClientMeta,
    options: { skipMfa?: boolean } = {},
  ): Promise<IssuedSession | MfaChallenge> {
    const workspaceId = await this.lastWorkspaceId(userId);
    if (!options.skipMfa && (await this.mfa.isEnabled(userId))) {
      return { mfaRequired: true, mfaToken: this.tokens.issueMfa(userId, workspaceId) };
    }
    return this.createSession(userId, workspaceId, client);
  }

  /** Second step: the code from the authenticator app, or a recovery code. */
  async verifyMfaLogin(mfaToken: string, code: string, client: ClientMeta): Promise<IssuedSession> {
    await this.limiter.consume(`mfa:ip:${client.ip}`, 30, 900);
    const pending = this.tokens.verifyMfa(mfaToken);
    if (!pending) throw new ApiException('INVALID_TOKEN');
    await this.mfa.verify(pending.userId, code);
    return this.createSession(pending.userId, pending.workspaceId, client);
  }

  /** Resume in the workspace of the most recent session, if the user still belongs to it. */
  private async lastWorkspaceId(userId: string): Promise<string | null> {
    const last = await this.prisma.session.findFirst({
      where: { userId, activeWorkspaceId: { not: null } },
      orderBy: { lastUsedAt: 'desc' },
      select: { activeWorkspaceId: true },
    });
    return last?.activeWorkspaceId ?? null;
  }

  /** Rotates the refresh token (ADR 0006). Reuse of an old token revokes the whole session. */
  async refresh(refreshToken: string): Promise<IssuedSession> {
    const parsed = this.tokens.parseRefresh(refreshToken);
    if (!parsed) throw new ApiException('UNAUTHORIZED');
    const session = await this.prisma.session.findUnique({ where: { id: parsed.sessionId } });
    const now = new Date();
    if (!session || session.revokedAt || session.expiresAt <= now) {
      throw new ApiException('UNAUTHORIZED');
    }

    if (!safeEqual(parsed.hash, session.refreshTokenHash)) {
      const justRotated =
        session.previousRefreshTokenHash !== null &&
        safeEqual(parsed.hash, session.previousRefreshTokenHash) &&
        session.rotatedAt !== null &&
        now.getTime() - session.rotatedAt.getTime() < REFRESH_GRACE_MS;
      if (!justRotated) {
        await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: now } });
        this.logger.warn(`Refresh token reuse detected; session ${session.id} revoked`);
      }
      throw new ApiException('UNAUTHORIZED');
    }

    const next = this.tokens.newRefreshToken(session.id);
    const sessionExpiresAt = new Date(now.getTime() + this.config.SESSION_TTL_DAYS * DAY_MS);
    // Compare-and-swap: a concurrent refresh with the same token loses and gets a 401.
    const rotated = await this.prisma.session.updateMany({
      where: { id: session.id, refreshTokenHash: session.refreshTokenHash, revokedAt: null },
      data: {
        refreshTokenHash: next.hash,
        previousRefreshTokenHash: session.refreshTokenHash,
        rotatedAt: now,
        lastUsedAt: now,
        expiresAt: sessionExpiresAt,
      },
    });
    if (rotated.count === 0) throw new ApiException('UNAUTHORIZED');

    const me = await this.buildMe(session.userId, session.activeWorkspaceId);
    if ((me.workspace?.id ?? null) !== session.activeWorkspaceId) {
      await this.prisma.session.update({
        where: { id: session.id },
        data: { activeWorkspaceId: me.workspace?.id ?? null },
      });
    }
    return {
      me,
      access: this.issueAccess(session.userId, session.id, me.workspace),
      refreshToken: next.token,
      sessionExpiresAt,
    };
  }

  async logout(sessionId: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  /** Session id carried by a refresh token, for logging out with only the refresh cookie. */
  sessionIdOf(refreshToken: string): string | null {
    return this.tokens.parseRefresh(refreshToken)?.sessionId ?? null;
  }

  async me(auth: AuthContext): Promise<MeResponse> {
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  /** This phone receives this person's alerts from now on, under this session. */
  async registerPushDevice(auth: AuthContext, device: PushDeviceRequest): Promise<void> {
    const owner = { userId: auth.userId, sessionId: auth.sessionId, platform: device.platform };
    await this.prisma.pushDevice.upsert({
      where: { token: device.token },
      create: { token: device.token, ...owner },
      update: owner,
    });
  }

  /** This browser receives this person's alerts from now on, under this session. */
  async registerWebPushDevice(
    auth: AuthContext,
    { endpoint, keys }: WebPushSubscriptionRequest,
  ): Promise<void> {
    const owner = {
      userId: auth.userId,
      sessionId: auth.sessionId,
      platform: 'web',
      webP256dh: keys.p256dh,
      webAuth: keys.auth,
    };
    await this.prisma.pushDevice.upsert({
      where: { token: endpoint },
      create: { token: endpoint, ...owner },
      update: owner,
    });
  }

  /** The key browsers subscribe with. */
  webPushKey(): { publicKey: string | null } {
    return { publicKey: this.config.VAPID_PUBLIC_KEY ?? null };
  }

  /** Stops a phone's alerts. Only its owner can, so a guessed token does nothing. */
  async removePushDevice(auth: AuthContext, token: string): Promise<void> {
    await this.prisma.pushDevice.deleteMany({ where: { token, userId: auth.userId } });
  }

  /** Delivery preferences: alerts by email and push, and the monthly summary. */
  async updatePreferences(
    auth: AuthContext,
    input: {
      notifyByEmail?: boolean | undefined;
      monthlyReportEmail?: boolean | undefined;
      notifyByPush?: boolean | undefined;
    },
  ): Promise<MeResponse> {
    await this.prisma.user.update({
      where: { id: auth.userId },
      data: {
        ...(input.notifyByEmail !== undefined ? { notifyByEmail: input.notifyByEmail } : {}),
        ...(input.monthlyReportEmail !== undefined
          ? { monthlyReportEmail: input.monthlyReportEmail }
          : {}),
        ...(input.notifyByPush !== undefined ? { notifyByPush: input.notifyByPush } : {}),
      },
    });
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  /** Points the session at another workspace the user belongs to and reissues the access token. */
  async switchWorkspace(
    auth: AuthContext,
    workspaceId: string,
  ): Promise<{ me: MeResponse; access: AccessToken }> {
    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: auth.userId } },
    });
    if (!membership) throw new ApiException('NOT_FOUND');
    return this.activateWorkspace(auth, workspaceId);
  }

  /** Shared by switching and by accepting an invite. */
  async activateWorkspace(
    auth: AuthContext,
    workspaceId: string,
  ): Promise<{ me: MeResponse; access: AccessToken }> {
    await this.prisma.session.update({
      where: { id: auth.sessionId },
      data: { activeWorkspaceId: workspaceId },
    });
    const me = await this.buildMe(auth.userId, workspaceId);
    return { me, access: this.issueAccess(auth.userId, auth.sessionId, me.workspace) };
  }

  // --- Profile ---------------------------------------------------------------------------------

  async updateProfile(auth: AuthContext, input: { name: string }): Promise<MeResponse> {
    await this.prisma.user.update({ where: { id: auth.userId }, data: { name: input.name } });
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  /** Replaces the profile photo, or removes it with null. */
  async setAvatar(auth: AuthContext, file: UploadedImage | null): Promise<MeResponse> {
    await this.limiter.consume(`image:user:${auth.userId}`, 30, 3600);
    await this.images.replace({ owner: 'user', id: auth.userId }, file);
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  /**
   * Emails a confirmation link to the new address. The account keeps its current email until
   * the link is opened, so a typo never locks anyone out.
   */
  async requestEmailChange(
    auth: AuthContext,
    input: { newEmail: string; password?: string | undefined },
  ): Promise<MeResponse> {
    await this.limiter.consume(`email-change:user:${auth.userId}`, 5, 3600);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (user.passwordHash) {
      const valid = input.password
        ? await verifyPassword(input.password, user.passwordHash)
        : false;
      if (!valid) throw new ApiException('INVALID_CREDENTIALS');
    }
    if (input.newEmail === user.email) throw new ApiException('EMAIL_UNCHANGED');
    const taken = await this.prisma.user.findUnique({ where: { email: input.newEmail } });
    if (taken) throw new ApiException('EMAIL_TAKEN');
    const token = await this.createEmailToken(
      user.id,
      'CHANGE_EMAIL',
      CHANGE_EMAIL_TTL_MS,
      input.newEmail,
    );
    await this.mail.send({
      template: 'changeEmail',
      to: input.newEmail,
      name: user.name,
      url: this.link('/confirm-email', token),
    });
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  async cancelEmailChange(auth: AuthContext): Promise<MeResponse> {
    await this.prisma.emailToken.updateMany({
      where: { userId: auth.userId, purpose: 'CHANGE_EMAIL', usedAt: null },
      data: { usedAt: new Date() },
    });
    return this.buildMe(auth.userId, auth.workspaceId);
  }

  /** Opening the link proves the new address; the old one gets a notice. */
  async confirmEmailChange(token: string): Promise<void> {
    const record = await this.consumeEmailToken(token, 'CHANGE_EMAIL');
    if (!record.newEmail) throw new ApiException('INVALID_TOKEN');
    const before = await this.prisma.user.findUniqueOrThrow({ where: { id: record.userId } });
    try {
      await this.prisma.user.update({
        where: { id: record.userId },
        data: { email: record.newEmail, emailVerifiedAt: new Date() },
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw new ApiException('EMAIL_TAKEN');
      throw error;
    }
    await this.mail.send({
      template: 'emailChanged',
      to: before.email,
      name: before.name,
      newEmail: record.newEmail,
    });
  }

  // --- Sessions --------------------------------------------------------------------------------

  async listSessions(auth: AuthContext): Promise<SessionInfo[]> {
    const sessions = await this.prisma.session.findMany({
      where: { userId: auth.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
    });
    return sessions.map((session) => ({
      id: session.id,
      userAgent: session.userAgent,
      createdAt: session.createdAt.toISOString(),
      lastUsedAt: session.lastUsedAt.toISOString(),
      current: session.id === auth.sessionId,
    }));
  }

  async revokeSession(auth: AuthContext, sessionId: string): Promise<void> {
    const result = await this.prisma.session.updateMany({
      where: { id: sessionId, userId: auth.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    if (result.count === 0) throw new ApiException('NOT_FOUND');
  }

  // --- Email verification and passwords --------------------------------------------------------

  async verifyEmail(token: string): Promise<void> {
    const record = await this.consumeEmailToken(token, 'VERIFY_EMAIL');
    await this.prisma.user.update({
      where: { id: record.userId },
      data: { emailVerifiedAt: new Date() },
    });
  }

  async resendVerification(auth: AuthContext): Promise<void> {
    await this.limiter.consume(`verify:user:${auth.userId}`, 3, 3600);
    await this.sendVerification(auth.userId);
  }

  /** Always succeeds, so the response does not reveal whether an account exists. */
  async forgotPassword(email: string, client: ClientMeta): Promise<void> {
    await this.limiter.consume(`forgot:ip:${client.ip}`, 10, 3600);
    await this.limiter.consume(`forgot:email:${email}`, 3, 3600);
    const user = await this.prisma.user.findUnique({ where: { email } });
    if (!user) return;
    const token = await this.createEmailToken(user.id, 'RESET_PASSWORD', RESET_PASSWORD_TTL_MS);
    await this.mail.send({
      template: 'resetPassword',
      to: user.email,
      name: user.name,
      url: this.link('/reset-password', token),
    });
  }

  /** Sets a new password and signs out every device. */
  async resetPassword(token: string, password: string): Promise<void> {
    const record = await this.consumeEmailToken(token, 'RESET_PASSWORD');
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        // Following the emailed link also proves the address.
        data: { passwordHash: await hashPassword(password), emailVerifiedAt: now },
      }),
      this.prisma.session.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);
  }

  /**
   * Changes the password and signs out every other device. An account created with Google,
   * GitHub or a passkey has none yet: it sets one without a current password.
   */
  async changePassword(
    auth: AuthContext,
    current: string | undefined,
    next: string,
  ): Promise<void> {
    await this.limiter.consume(`password:user:${auth.userId}`, 10, 900);
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (user.passwordHash && !(current && (await verifyPassword(current, user.passwordHash)))) {
      throw new ApiException('INVALID_CREDENTIALS');
    }
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { passwordHash: await hashPassword(next) },
      }),
      this.prisma.session.updateMany({
        where: { userId: user.id, revokedAt: null, id: { not: auth.sessionId } },
        data: { revokedAt: new Date() },
      }),
    ]);
  }

  // --- Helpers ---------------------------------------------------------------------------------

  async createSession(
    userId: string,
    preferredWorkspaceId: string | null,
    client: ClientMeta,
  ): Promise<IssuedSession> {
    const me = await this.buildMe(userId, preferredWorkspaceId);
    const sessionExpiresAt = new Date(Date.now() + this.config.SESSION_TTL_DAYS * DAY_MS);
    const id = randomUUID();
    const refresh = this.tokens.newRefreshToken(id);
    await this.prisma.session.create({
      data: {
        id,
        userId,
        refreshTokenHash: refresh.hash,
        activeWorkspaceId: me.workspace?.id ?? null,
        userAgent: client.userAgent,
        expiresAt: sessionExpiresAt,
      },
    });
    return {
      me,
      access: this.issueAccess(userId, id, me.workspace),
      refreshToken: refresh.token,
      sessionExpiresAt,
    };
  }

  /** The user, their workspaces, and the active one: the preferred one, else the oldest. */
  async buildMe(userId: string, preferredWorkspaceId: string | null): Promise<MeResponse> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        memberships: { include: { workspace: true }, orderBy: { createdAt: 'asc' } },
        instanceOwnership: { select: { id: true } },
      },
    });
    if (!user) throw new ApiException('UNAUTHORIZED');
    const workspaces: WorkspaceSummary[] = user.memberships.map((membership) => ({
      id: membership.workspaceId,
      name: membership.workspace.name,
      role: membership.role,
      avatarId: membership.workspace.avatarImageId,
      coverId: membership.workspace.coverImageId,
    }));
    const workspace =
      workspaces.find((candidate) => candidate.id === preferredWorkspaceId) ??
      workspaces[0] ??
      null;
    const pendingChange = await this.prisma.emailToken.findFirst({
      where: { userId, purpose: 'CHANGE_EMAIL', usedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      select: { newEmail: true },
    });
    return {
      instanceOwner: user.instanceOwnership !== null,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        emailVerified: user.emailVerifiedAt !== null,
        pendingEmail: pendingChange?.newEmail ?? null,
        avatarId: user.avatarImageId,
        signIn: {
          password: user.passwordHash !== null,
          oauth: (
            await this.prisma.oAuthAccount.findMany({
              where: { userId: user.id },
              select: { provider: true },
              orderBy: { createdAt: 'asc' },
            })
          ).map((row) => (row.provider === 'GOOGLE' ? 'google' : 'github')),
          passkeys: await this.prisma.passkey.count({ where: { userId: user.id } }),
        },
        mfa: await this.mfa.status(user.id),
        notifyByEmail: user.notifyByEmail,
        monthlyReportEmail: user.monthlyReportEmail,
        notifyByPush: user.notifyByPush,
      },
      workspace,
      workspaces,
    };
  }

  issueAccess(
    userId: string,
    sessionId: string,
    workspace: { id: string; role: Role } | null,
  ): AccessToken {
    return this.tokens.issueAccess({
      userId,
      sessionId,
      workspaceId: workspace?.id ?? null,
      role: workspace?.role ?? null,
    });
  }

  link(path: string, token: string): string {
    return `${this.config.APP_ORIGIN}${path}?token=${encodeURIComponent(token)}`;
  }

  private async findPendingInvite(token: string) {
    const invite = await this.prisma.invite.findUnique({ where: { tokenHash: sha256(token) } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
      return null;
    }
    return invite;
  }

  private async sendVerification(userId: string): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.emailVerifiedAt) return;
    const token = await this.createEmailToken(user.id, 'VERIFY_EMAIL', VERIFY_EMAIL_TTL_MS);
    await this.mail.send({
      template: 'verifyEmail',
      to: user.email,
      name: user.name,
      url: this.link('/verify-email', token),
    });
  }

  /** Issues a one-time token and invalidates the user's earlier ones for the same purpose. */
  private async createEmailToken(
    userId: string,
    purpose: EmailTokenPurpose,
    ttlMs: number,
    newEmail?: string,
  ): Promise<string> {
    const token = randomToken();
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.emailToken.updateMany({
        where: { userId, purpose, usedAt: null },
        data: { usedAt: now },
      }),
      this.prisma.emailToken.create({
        data: {
          userId,
          purpose,
          tokenHash: sha256(token),
          expiresAt: new Date(now.getTime() + ttlMs),
          newEmail: newEmail ?? null,
        },
      }),
    ]);
    return token;
  }

  private async consumeEmailToken(token: string, purpose: EmailTokenPurpose) {
    const tokenHash = sha256(token);
    const now = new Date();
    // Single statement: two concurrent uses of the same link cannot both succeed.
    const used = await this.prisma.emailToken.updateMany({
      where: { tokenHash, purpose, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (used.count === 0) throw new ApiException('INVALID_TOKEN');
    return this.prisma.emailToken.findUniqueOrThrow({ where: { tokenHash } });
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword(randomToken());
    return this.dummyHash;
  }
}
