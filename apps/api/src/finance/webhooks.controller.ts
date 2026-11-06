import { Prisma } from '@facilitoo/db';
import { Body, Controller, HttpCode, HttpStatus, Inject, Logger, Post, Req } from '@nestjs/common';
import { z } from 'zod';

import { type ApiRequest, Public } from '../auth/auth.context.js';
import { isUniqueViolation } from '../auth/auth.service.js';
import { safeEqual, sha256 } from '../auth/crypto.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SyncQueue } from './sync-queue.service.js';

/** Header that carries the secret configured on Pluggy's POST /webhooks. */
export const WEBHOOK_SECRET_HEADER = 'x-facilitoo-webhook-secret';

const pluggyWebhookSchema = z.looseObject({
  event: z.string().min(1).max(100),
  eventId: z.string().max(200).optional(),
  id: z.string().max(200).optional(),
  itemId: z.string().max(200).optional(),
  clientId: z.string().max(200).optional(),
  transactionIds: z.array(z.string().max(200)).max(5000).optional(),
});

/**
 * Pluggy webhooks are unsigned (PLAN section 3): they are authenticated by a secret header and
 * the clientId, stored once per eventId, and only queue a job; the data is read back from the
 * API by the worker. Answers within milliseconds, well under Pluggy's 10 s.
 */
@Controller('webhooks')
export class WebhooksController {
  private readonly logger = new Logger(WebhooksController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: SyncQueue,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  @Public()
  @Post('pluggy')
  @HttpCode(HttpStatus.OK)
  async pluggy(@Req() request: ApiRequest, @Body() body: unknown): Promise<{ status: string }> {
    const secret = this.config.PLUGGY_WEBHOOK_SECRET;
    if (!secret) throw new ApiException('NOT_FOUND');
    const header = request.headers[WEBHOOK_SECRET_HEADER];
    if (typeof header !== 'string' || !safeEqual(header, secret)) {
      throw new ApiException('UNAUTHORIZED');
    }
    const parsed = pluggyWebhookSchema.safeParse(body);
    if (!parsed.success) throw new ApiException('BAD_REQUEST');
    const payload = parsed.data;
    if (this.config.PLUGGY_CLIENT_ID && payload.clientId !== this.config.PLUGGY_CLIENT_ID) {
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
        await this.prisma.connection.update({
          where: { id: connection.id },
          data: { status: 'DELETED', statusDetail: 'ITEM_DELETED' },
        });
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
    return { status: 'accepted' };
  }
}
