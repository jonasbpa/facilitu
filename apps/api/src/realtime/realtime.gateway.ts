import {
  type ClientToServerEvents,
  type InterServerEvents,
  pingPayloadSchema,
  type PongPayload,
  type ServerToClientEvents,
  type SocketData,
  socketEvents,
  workspaceRoom,
} from '@facilitoo/contracts';
import { Logger } from '@nestjs/common';
import {
  MessageBody,
  type OnGatewayConnection,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
  type WsResponse,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';

import { readAccessToken } from '../auth/auth.guard.js';
import { TokenService } from '../auth/token.service.js';

export type RealtimeServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;
export type RealtimeSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

/**
 * Path, origin policy and the Redis adapter come from RedisIoAdapter. Every connection needs
 * an access token (the httpOnly cookie on web, `auth.token` on native) and joins the room of its
 * session's workspace. A socket keeps the workspace it connected with; clients reconnect after
 * switching households or refreshing tokens.
 */
@WebSocketGateway()
export class RealtimeGateway implements OnGatewayConnection {
  private readonly logger = new Logger(RealtimeGateway.name);

  @WebSocketServer()
  server!: RealtimeServer;

  constructor(private readonly tokens: TokenService) {}

  async handleConnection(socket: RealtimeSocket): Promise<void> {
    const { auth, headers } = socket.handshake as {
      auth?: { token?: unknown };
      headers: Record<string, string | string[] | undefined>;
    };
    const token = typeof auth?.token === 'string' ? auth.token : readAccessToken(headers);
    const context = token ? this.tokens.verifyAccess(token) : null;
    if (!context) {
      // The client sees a server-side disconnect and refreshes its session before retrying.
      socket.disconnect(true);
      return;
    }
    socket.data = { userId: context.userId, workspaceId: context.workspaceId };
    if (context.workspaceId) await socket.join(workspaceRoom(context.workspaceId));
    this.logger.debug(`Socket connected for session ${context.sessionId}`);
  }

  @SubscribeMessage(socketEvents.ping)
  handlePing(@MessageBody() payload: unknown): WsResponse<PongPayload> {
    const parsed = pingPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new WsException({ code: 'VALIDATION_FAILED' });
    }
    return {
      event: socketEvents.pong,
      data: { sentAt: parsed.data.sentAt, serverTime: Date.now() },
    };
  }
}
