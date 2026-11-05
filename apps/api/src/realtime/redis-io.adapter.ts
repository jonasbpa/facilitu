import type { IncomingMessage } from 'node:http';

import { SOCKET_PATH } from '@facilitoo/contracts';
import { type INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

import { createRedisConnection } from '../redis/redis.service';

export interface SocketAdapterOptions {
  /** Public origin of the web app; browser handshakes from any other origin are refused. */
  appOrigin: string;
  /** Redis for fan-out between API instances; `null` keeps everything in memory (tests). */
  redisUrl: string | null;
}

/**
 * Accepts handshakes without an Origin header (native apps, server clients) or from the web
 * app's own origin. Browsers always send Origin on WebSocket upgrades, so this blocks
 * cross-site WebSocket hijacking, which CORS alone does not cover.
 */
export function isAllowedOrigin(origin: string | undefined, appOrigin: string): boolean {
  return origin === undefined || origin === appOrigin;
}

/**
 * socket.io on the API's HTTP server at /socket.io, same-origin only (no CORS headers), with
 * the Redis adapter so events reach clients connected to any API instance.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly socketLogger = new Logger(RedisIoAdapter.name);
  private readonly connections: Redis[] = [];

  constructor(
    app: INestApplicationContext,
    private readonly options: SocketAdapterOptions,
  ) {
    super(app);
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...options,
      path: SOCKET_PATH,
      serveClient: false,
      cors: undefined,
      allowRequest: (request: IncomingMessage, callback) => {
        const allowed = isAllowedOrigin(request.headers.origin, this.options.appOrigin);
        if (!allowed) this.socketLogger.warn('Refused socket handshake from a foreign origin');
        callback(null, allowed);
      },
    } satisfies Partial<ServerOptions>) as Server;

    if (this.options.redisUrl) {
      // Pub/sub clients queue commands while Redis is down so subscriptions survive restarts.
      const pub = createRedisConnection(
        this.options.redisUrl,
        this.socketLogger,
        'socket-pub',
        null,
      );
      const sub = createRedisConnection(
        this.options.redisUrl,
        this.socketLogger,
        'socket-sub',
        null,
      );
      this.connections.push(pub, sub);
      server.adapter(createAdapter(pub, sub));
    }
    return server;
  }

  override async close(server: Server): Promise<void> {
    await super.close(server);
    await Promise.allSettled(this.connections.map((connection) => connection.quit()));
    this.connections.length = 0;
  }
}
