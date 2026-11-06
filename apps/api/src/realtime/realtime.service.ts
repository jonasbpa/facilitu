import {
  REALTIME_CHANNEL,
  type RealtimeEnvelope,
  type ServerToClientEvents,
  workspaceRoom,
} from '@facilitoo/contracts';
import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import type { Redis } from 'ioredis';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { createRedisConnection } from '../redis/redis.service.js';
import { RealtimeGateway } from './realtime.gateway.js';

/**
 * Emits workspace events: directly for changes made through the api, and relayed from the
 * worker's Redis channel. Relayed events go to this instance's sockets only (`local`), because
 * every api instance receives the same message.
 */
@Injectable()
export class RealtimeService implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(RealtimeService.name);
  private subscriber: Redis | undefined;

  constructor(
    private readonly gateway: RealtimeGateway,
    @Inject(APP_CONFIG) private readonly config: Env,
  ) {}

  emit<Event extends keyof ServerToClientEvents>(
    workspaceId: string,
    event: Event,
    ...payload: Parameters<ServerToClientEvents[Event]>
  ): void {
    // Before the HTTP server listens (tests, boot) there is no socket server yet.
    if (!this.gateway.server) return;
    this.gateway.server.to(workspaceRoom(workspaceId)).emit(event, ...payload);
  }

  onModuleInit(): void {
    const subscriber = createRedisConnection(
      this.config.REDIS_URL,
      this.logger,
      'realtime-sub',
      null,
    );
    this.subscriber = subscriber;
    subscriber.on('message', (_channel: string, message: string) => {
      this.relay(message);
    });
    subscriber.subscribe(REALTIME_CHANNEL).catch((error: unknown) => {
      this.logger.warn(`Could not subscribe to worker events: ${String(error)}`);
    });
  }

  relay(message: string): void {
    let envelope: RealtimeEnvelope;
    try {
      envelope = JSON.parse(message) as RealtimeEnvelope;
    } catch {
      return;
    }
    if (typeof envelope.workspaceId !== 'string' || typeof envelope.event !== 'string') return;
    if (!this.gateway.server) return;
    const room = this.gateway.server.local.to(workspaceRoom(envelope.workspaceId));
    (room.emit as (event: string, payload: unknown) => boolean)(envelope.event, envelope.payload);
  }

  async onApplicationShutdown(): Promise<void> {
    const subscriber = this.subscriber;
    if (!subscriber) return;
    // QUIT would wait in the offline queue forever while Redis is unreachable.
    if (subscriber.status === 'ready') await subscriber.quit().catch(() => undefined);
    subscriber.disconnect();
  }
}
