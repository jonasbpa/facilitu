import { readFile, statfs } from 'node:fs/promises';

import type {
  InstanceSettingsRequest,
  OperationFilters,
  UpdateSchedule,
} from '@facilitu/contracts';
import { updaterStatusSchema } from '@facilitu/contracts';
import type { InstanceSettings, Prisma } from '@facilitu/db';
import { resolveInstanceConfig, sealInstanceConfig } from '@facilitu/llm';
import { Inject, Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';

const within = (seen: Date | null, ms: number) => seen !== null && Date.now() - seen.getTime() < ms;
/** The host agent reports every minute, and less often while a step of an update runs. */
const AGENT_FRESH_MS = 180_000;
const UPDATE_STEP_MS = 3_600_000;
const releaseVersion = readFile(new URL('../../release-version', import.meta.url), 'utf8')
  .then((value) => value.trim())
  .catch(() => null);

@Injectable()
export class InstanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    @Inject(APP_CONFIG) private readonly env: Env,
  ) {}

  async owner(auth: AuthContext) {
    const settings = await this.prisma.instanceSettings.findFirst({
      where: { id: 1, ownerUserId: auth.userId },
    });
    if (!settings) throw new ApiException('FORBIDDEN');
    return settings;
  }

  private resend(sealed: string | null) {
    return resolveInstanceConfig(
      'resend',
      sealed,
      this.env.INSTANCE_CONFIG_KEY,
      this.env.MAIL_TRANSPORT === 'resend' && this.env.RESEND_API_KEY
        ? { apiKey: this.env.RESEND_API_KEY, from: this.env.MAIL_FROM }
        : undefined,
    );
  }

  async pluggy(sealed?: string | null) {
    const value =
      sealed === undefined
        ? (
            await this.prisma.instanceSettings.findUnique({
              where: { id: 1 },
              select: { pluggy: true },
            })
          )?.pluggy
        : sealed;
    const {
      PLUGGY_CLIENT_ID: clientId,
      PLUGGY_CLIENT_SECRET: clientSecret,
      PLUGGY_WEBHOOK_SECRET: webhookSecret,
    } = this.env;
    return resolveInstanceConfig(
      'pluggy',
      value,
      this.env.INSTANCE_CONFIG_KEY,
      clientId && clientSecret
        ? { clientId, clientSecret, ...(webhookSecret ? { webhookSecret } : {}) }
        : undefined,
    );
  }

  async status(auth: AuthContext) {
    const settings = await this.owner(auth);
    const pluggy = await this.pluggy(settings.pluggy);
    const resend = this.resend(settings.resend);
    // From the instance's own history: which household synced is not the owner's business here.
    const sync = await this.prisma.instanceEvent.aggregate({
      where: { type: 'sync', result: 'succeeded' },
      _max: { createdAt: true },
    });
    const updater = updaterStatusSchema.safeParse(settings.updaterStatus);
    const disk = await statfs('/').catch(() => null);
    return {
      version: updater.data?.version ?? this.env.FACILITU_VERSION ?? (await releaseVersion),
      diskFreeBytes: updater.data?.diskFreeBytes ?? (disk ? disk.bavail * disk.bsize : null),
      lastSync: sync._max.createdAt?.toISOString() ?? null,
      canSaveSecrets: Boolean(this.env.INSTANCE_CONFIG_KEY),
      pluggy:
        pluggy.source === 'unset' && this.env.PLUGGY_CLIENT_ID ? 'environment' : pluggy.source,
      resend: resend.source,
      webhookUrl: `${this.env.APP_ORIGIN}/api/webhooks/pluggy`,
      webhookConfigured: Boolean(
        pluggy.source === 'unset' ? this.env.PLUGGY_WEBHOOK_SECRET : pluggy.value?.webhookSecret,
      ),
      schedule: this.updaterPresent(settings)
        ? { autoUpdate: settings.autoUpdate, time: settings.updateTime }
        : null,
      updateRequested: settings.updateRequest !== null,
      updater: updater.data ?? null,
    };
  }

  /** One rule for showing the update controls and for accepting what they send. */
  private updaterPresent({ updaterSeenAt, updaterStatus }: InstanceSettings) {
    const working = updaterStatusSchema.safeParse(updaterStatus).data?.result === 'started';
    return within(updaterSeenAt, working ? UPDATE_STEP_MS : AGENT_FRESH_MS);
  }

  private requireUpdater(settings: InstanceSettings) {
    if (!this.updaterPresent(settings)) throw new ApiException('SERVICE_UNAVAILABLE');
  }

  private async change(
    auth: AuthContext,
    code: string,
    data: Prisma.InstanceSettingsUpdateManyMutationInput,
    only: Prisma.InstanceSettingsWhereInput = {},
  ) {
    return this.prisma.$transaction(async (tx) => {
      const owned = { id: 1, ownerUserId: auth.userId };
      const result = await tx.instanceSettings.updateMany({ where: { ...only, ...owned }, data });
      if (result.count !== 1) {
        // Someone else made the same change first, or this person is no longer the owner.
        if (await tx.instanceSettings.count({ where: owned })) return;
        throw new ApiException('FORBIDDEN');
      }
      await tx.instanceEvent.create({
        data: { actorId: auth.userId, type: 'admin', result: 'succeeded', code },
      });
    });
  }

  async save(auth: AuthContext, input: InstanceSettingsRequest) {
    await this.owner(auth);
    const key = this.env.INSTANCE_CONFIG_KEY;
    if (!key) throw new ApiException('FORBIDDEN');
    await this.change(auth, 'settings_saved', {
      ...(input.pluggy !== undefined && {
        pluggy: input.pluggy === null ? null : sealInstanceConfig('pluggy', input.pluggy, key),
      }),
      ...(input.resend !== undefined && {
        resend: input.resend === null ? null : sealInstanceConfig('resend', input.resend, key),
      }),
    });
  }

  async testPluggy(auth: AuthContext) {
    const settings = await this.owner(auth);
    await this.limiter.consume(`instance:pluggy:${auth.userId}`, 5, 60);
    const { value } = await this.pluggy(settings.pluggy);
    if (!value) throw new ApiException('BAD_REQUEST');
    let ok = false;
    try {
      const response = await fetch('https://api.pluggy.ai/auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ clientId: value.clientId, clientSecret: value.clientSecret }),
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (response.ok) {
        const result = (await response.json()) as { apiKey?: unknown };
        ok = typeof result.apiKey === 'string' && result.apiKey.length > 0;
      }
    } catch {
      // The provider error may contain credentials.
    }
    await this.prisma.instanceEvent.create({
      data: {
        actorId: auth.userId,
        type: 'admin',
        result: ok ? 'succeeded' : 'failed',
        code: 'pluggy_test',
      },
    });
    return { ok };
  }

  async requestUpdate(auth: AuthContext) {
    const settings = await this.owner(auth);
    // A second click asks for what is already queued.
    if (settings.updateRequest) return;
    this.requireUpdater(settings);
    await this.change(
      auth,
      'update_request',
      { updateRequest: new Date() },
      { updateRequest: null },
    );
  }

  async schedule(auth: AuthContext, schedule: UpdateSchedule) {
    this.requireUpdater(await this.owner(auth));
    await this.change(auth, 'update_schedule', {
      autoUpdate: schedule.autoUpdate,
      updateTime: schedule.time,
    });
  }

  async events(auth: AuthContext, filters: OperationFilters) {
    await this.owner(auth);
    const rows = await this.prisma.instanceEvent.findMany({
      where: {
        ...(filters.type ? { type: filters.type } : {}),
        ...(filters.result ? { result: filters.result } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
      select: {
        id: true,
        type: true,
        result: true,
        code: true,
        createdAt: true,
        fromVersion: true,
        toVersion: true,
        trigger: true,
      },
    });
    return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
  }
}
