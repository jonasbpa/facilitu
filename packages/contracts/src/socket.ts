import { z } from 'zod';

/**
 * socket.io event names. Later phases add workspace events here (`sync:progress`,
 * `transactions:changed`, `bill:updated`, `budget:alert`, `notification:new`).
 */
export const socketEvents = {
  ping: 'ping',
  pong: 'pong',
  syncProgress: 'sync:progress',
  transactionsChanged: 'transactions:changed',
  billUpdated: 'bill:updated',
  notificationNew: 'notification:new',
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

/**
 * A connection's sync started, finished or failed. Carries ids and counts only: members who
 * cannot see a private account still learn nothing about its data.
 */
export const syncProgressSchema = z.object({
  connectionId: z.uuid(),
  status: z.enum(['started', 'finished', 'failed']),
  transactionsUpserted: z.number().int().nonnegative().optional(),
});
export type SyncProgress = z.infer<typeof syncProgressSchema>;

/** Something changed in the workspace's transactions: refetch what is on screen. */
export const transactionsChangedSchema = z.object({
  reason: z.enum(['sync', 'import', 'edit', 'llm']),
});
export type TransactionsChanged = z.infer<typeof transactionsChangedSchema>;

/** A card's bills changed (provider bills synced): refetch the cards screens. */
export const billUpdatedSchema = z.object({ accountId: z.uuid() });
export type BillUpdated = z.infer<typeof billUpdatedSchema>;

/**
 * New notifications for one member. Carries only the member's id: the room is the whole
 * workspace, so the client refetches its own notifications when the id is its own.
 */
export const notificationNewSchema = z.object({ userId: z.uuid() });
export type NotificationNew = z.infer<typeof notificationNewSchema>;

/** Events the client emits. Typed for the `socket.io` and `socket.io-client` generics. */
export interface ClientToServerEvents {
  ping: (payload: PingPayload) => void;
}

/** Events the server emits. */
export interface ServerToClientEvents {
  pong: (payload: PongPayload) => void;
  'sync:progress': (payload: SyncProgress) => void;
  'transactions:changed': (payload: TransactionsChanged) => void;
  'bill:updated': (payload: BillUpdated) => void;
  'notification:new': (payload: NotificationNew) => void;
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
