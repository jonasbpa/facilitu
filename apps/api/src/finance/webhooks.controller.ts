import { Prisma } from '@facilitu/db';
import { Body, Controller, HttpCode, HttpStatus, Inject, Logger, Post, Req } from '@nestjs/common';
import { z } from 'zod';

import { type ApiRequest, Public } from '../auth/auth.context.js';
import { isUniqueViolation } from '../auth/auth.service.js';
import { safeEqual, sha256 } from '../auth/crypto.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { InstanceService } from '../instance/instance.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { SyncQueue } from './sync-queue.service.js';

/** Header that carries the secret configured on Pluggy's POST /webhooks. */
export const WEBHOOK_SECRET_HEADER = 'x-facilitu-webhook-secret';

const pluggyWebhookSchema = z.looseObject({
  event: z.string().min(1).max(100),
  eventId: z.string().max(200).optional(),
  id: z.string().max(200).optional(),
  itemId: z.string().max(200).optional(),
  clientId: z.string().max(200).optional(),
  transactionIds: z.array(z.string().max(200)).max(5000).optional(),
});

/**
 * Pluggy webhooks are unsigned (docs/architecture.md): they are authenticated by a secret
 * header and the clientId, stored once per eventId, and only queue a job; the data is read back
 * from the API by the worker. Answers within milliseconds, well under Pluggy's 10 s.
 */
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: SyncQueue,
    private readonly realtime: RealtimeService,
    private readonly instance: InstanceService,
    private readonly limiter: RateLimiterService,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  @Public()
  @Post('pluggy')
  @HttpCode(HttpStatus.OK)
  async pluggy(@Req() request: ApiRequest, @Body() body: unknown): Promise<{ status: string }> {
    const pluggy = await this.instance.pluggy();
    const useEnvironment = pluggy.source === 'environment' || pluggy.source === 'unset';
    const secret = useEnvironment ? this.config.PLUGGY_WEBHOOK_SECRET : pluggy.value?.webhookSecret;
    if (!secret) throw new ApiException('NOT_FOUND');
    const header = request.headers[WEBHOOK_SECRET_HEADER];
    if (typeof header !== 'string' || !safeEqual(header, secret)) {
      await this.recordRejection();
      throw new ApiException('UNAUTHORIZED');
    }
    const parsed = pluggyWebhookSchema.safeParse(body);
    if (!parsed.success) throw new ApiException('BAD_REQUEST');
    const payload = parsed.data;
    const clientId = useEnvironment ? this.config.PLUGGY_CLIENT_ID : pluggy.value?.clientId;
    if (clientId && payload.clientId !== clientId) {
      await this.recordRejection();
      throw new ApiException('UNAUTHORIZED');
    }

    const eventId = payload.eventId ?? payload.id ?? sha256(JSON.stringify(payload));
    let stored;
    try {
      stored = await this.prisma.webhookEvent.create({
        data: {
          eventId,
          event: payload.event,
          itemId: payload.itemId ?? null,
          payload: payload as Prisma.InputJsonValue,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) return { status: 'duplicate' };
      throw error;
    }

    // System lookup across workspaces: the item id is the only link back to a household.
    const connection = payload.itemId
      ? await this.prisma.connection.findFirst({
          where: { provider: 'pluggy', externalId: payload.itemId },
        })
      : null;
    if (connection) {
      if (payload.event === 'item/deleted') {
        // A deleted item never comes back: reconnecting the bank creates a new item, so keeping
        // the old accounts would count the same card and transactions twice, out of sight of the
        // accounts screen. Removed like "Remover conexão" does (accounts, rows and bills cascade).
        await this.prisma.connection.delete({ where: { id: connection.id } });
        this.realtime.emit(connection.workspaceId, 'transactions:changed', { reason: 'edit' });
      } else if (payload.event === 'transactions/deleted') {
        await this.queue.deleteTransactions(connection.id, payload.transactionIds ?? []);
      } else if (payload.event.startsWith('item/') || payload.event.startsWith('transactions/')) {
        await this.queue.syncConnection(connection.id, 'WEBHOOK');
      }
    } else {
      this.logger.warn(`Webhook ${payload.event} for an unknown item`);
    }
    await this.prisma.webhookEvent.update({
      where: { id: stored.id },
      data: { processedAt: new Date() },
    });
    await this.prisma.instanceEvent
      .create({
        data: { type: 'webhook', result: 'succeeded', code: 'pluggy_delivery' },
      })
      .catch(() => undefined);
    return { status: 'accepted' };
  }

  /**
   * A wrong secret is the usual setup mistake, so the owner sees it in the instance history. The
   * endpoint is public: one entry per 15 minutes keeps strangers from filling that history.
   */
  private async recordRejection(): Promise<void> {
    try {
      await this.limiter.consume('webhook-rejected', 1, 900);
      await this.prisma.instanceEvent.create({
        data: { type: 'webhook', result: 'failed', code: 'pluggy_rejected' },
      });
    } catch {
      // Already recorded in this window, or the history is unavailable.
    }
  }
}
