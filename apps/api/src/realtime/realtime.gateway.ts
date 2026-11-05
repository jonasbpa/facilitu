import {
  type ClientToServerEvents,
  type InterServerEvents,
  pingPayloadSchema,
  type PongPayload,
  type ServerToClientEvents,
  type SocketData,
  socketEvents,
} from '@facilitoo/contracts';
import {
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
  type WsResponse,
} from '@nestjs/websockets';
import type { Server } from 'socket.io';

export type RealtimeServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

/**
 * Path, origin policy and the Redis adapter come from RedisIoAdapter. Workspace rooms and
 * authentication arrive in Phase 2.
 */
@WebSocketGateway()
export class RealtimeGateway {
  @WebSocketServer()
  server!: RealtimeServer;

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
