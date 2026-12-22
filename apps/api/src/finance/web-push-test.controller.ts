import { webPushSubscriptionRequestSchema } from '@facilitu/contracts';
import { Body, Controller, Inject, Post } from '@nestjs/common';

import { type AuthContext, CurrentAuth } from '../auth/auth.context.js';
import { RateLimiterService } from '../auth/rate-limiter.service.js';
import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { InsightsQueue } from './insights-queue.service.js';

const endpointSchema = webPushSubscriptionRequestSchema.pick({ endpoint: true });

@Controller('auth/push-devices/web')
export class WebPushTestController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: RateLimiterService,
    private readonly insights: InsightsQueue,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  @Post('status')
  async status(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(endpointSchema)) body: { endpoint: string },
  ) {
    return { active: Boolean(await this.device(auth, body.endpoint)) };
  }

  @Post('test')
  async test(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(endpointSchema)) body: { endpoint: string },
  ) {
    await this.limiter.consume(`web-push-test:${auth.userId}`, 3, 300);
    const device = await this.device(auth, body.endpoint);
    return {
      accepted: Boolean(
        this.config.VAPID_PUBLIC_KEY &&
        device &&
        (await this.insights.testWebPush({ deviceId: device.id, sessionId: auth.sessionId })),
      ),
    };
  }

  private device(auth: AuthContext, endpoint: string) {
    return this.prisma.pushDevice.findFirst({
      where: { userId: auth.userId, sessionId: auth.sessionId, platform: 'web', token: endpoint },
      select: { id: true },
    });
  }
}
