import {
  REALTIME_CHANNEL,
  type RealtimeEnvelope,
  type ServerToClientEvents,
} from '@facilitoo/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/**
 * Pushes socket events to a workspace room through Redis pub/sub; every api instance relays
 * them to its own sockets. Losing one is harmless: clients also refetch on reconnect.
 */
@Injectable()
export class RealtimePublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(RealtimePublisher.name);
  private readonly redis: Redis;

  constructor(@Inject(WORKER_CONFIG) config: Env) {
    this.redis = new Redis(config.REDIS_URL, {
      connectionName: 'facilitoo-worker-realtime',
      maxRetriesPerRequest: 1,
      lazyConnect: true,
    });
    // Failures surface in publish(); connection noise is already logged by BullMQ.
    this.redis.on('error', () => undefined);
  }

  async publish<Event extends keyof ServerToClientEvents>(
    workspaceId: string,
    event: Event,
    payload: RealtimeEnvelope<Event>['payload'],
  ): Promise<void> {
    const envelope: RealtimeEnvelope<Event> = { workspaceId, event, payload };
    try {
      await this.redis.publish(REALTIME_CHANNEL, JSON.stringify(envelope));
    } catch (error) {
      this.logger.warn(`Could not publish ${event}: ${String(error)}`);
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.redis.quit().catch(() => this.redis.disconnect());
  }
}
