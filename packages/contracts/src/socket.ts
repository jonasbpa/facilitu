import { z } from 'zod';

/**
 * socket.io event names. Later phases add workspace events here (`sync:progress`,
 * `transactions:changed`, `bill:updated`, `budget:alert`, `notification:new`).
 */
export const socketEvents = {
  ping: 'ping',
  pong: 'pong',
} as const;
export type SocketEventName = (typeof socketEvents)[keyof typeof socketEvents];

export const pingPayloadSchema = z.object({
  /** Client clock in epoch milliseconds, echoed back to measure the round trip. */
  sentAt: z.number().int().nonnegative(),
});
export type PingPayload = z.infer<typeof pingPayloadSchema>;

export const pongPayloadSchema = z.object({
  sentAt: z.number().int().nonnegative(),
  /** Server clock in epoch milliseconds. */
  serverTime: z.number().int().nonnegative(),
});
export type PongPayload = z.infer<typeof pongPayloadSchema>;

/** Events the client emits. Typed for the `socket.io` and `socket.io-client` generics. */
export interface ClientToServerEvents {
  ping: (payload: PingPayload) => void;
}

/** Events the server emits. */
export interface ServerToClientEvents {
  pong: (payload: PongPayload) => void;
}

/** Events between API instances through the Redis adapter (none yet). */
export type InterServerEvents = Record<string, never>;

/** Per-connection data attached by the server after authenticating the handshake. */
export interface SocketData {
  userId: string;
  workspaceId: string | null;
}

/** Room shared by every member of a workspace (ADR 0004). */
export function workspaceRoom(workspaceId: string): `workspace:${string}` {
  return `workspace:${workspaceId}`;
}
