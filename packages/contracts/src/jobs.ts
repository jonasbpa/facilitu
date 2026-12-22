/**
 * Server-side contracts between the api and the worker: BullMQ queues and the Redis channel the
 * worker uses to push socket events through the api. Not used by clients.
 */
import type { ServerToClientEvents } from './socket.js';

export const SYNC_QUEUE = 'sync';

export const syncJobs = {
  /** Read a connection's item, accounts and transactions back from the provider. */
  connection: 'sync-connection',
  /** Remove transactions the provider reported as deleted. */
  deleteTransactions: 'delete-transactions',
  /** Daily safety net for missed webhooks. */
  reconcile: 'reconcile',
} as const;

export type SyncTriggerName = 'INITIAL' | 'WEBHOOK' | 'SCHEDULED' | 'MANUAL';

export interface SyncConnectionJob {
  connectionId: string;
  trigger: SyncTriggerName;
}

export interface DeleteTransactionsJob {
  connectionId: string;
  /** Provider transaction ids. */
  transactionIds: string[];
}

/** One sync per connection at a time; repeated webhooks collapse into the waiting job. */
export function syncJobId(connectionId: string): string {
  return `sync-${connectionId}`;
}

export const INSIGHTS_QUEUE = 'insights';

export const insightsJobs = {
  /** Daily: each account's balance for the current month (net worth history). */
  snapshotBalances: 'snapshot-balances',
  /** Budgets, anomalies, bills due and consent: notifications for one workspace's members. */
  evaluateAlerts: 'evaluate-alerts',
  /** Daily: queues evaluate-alerts for every workspace (catches bills coming due). */
  evaluateAllAlerts: 'evaluate-all-alerts',
  /** First day of the month: last month's summary by email. */
  monthlyReports: 'monthly-reports',
  /** Uncategorized transactions of one workspace go to its LLM, when the household opted in. */
  categorizeWithLlm: 'categorize-with-llm',
  testWebPush: 'test-web-push',
} as const;

export interface TestWebPushJob {
  deviceId: string;
  sessionId: string;
}

export interface EvaluateAlertsJob {
  workspaceId: string;
}

/** Edits, imports and syncs in a burst collapse into one evaluation per workspace. */
export function alertsJobId(workspaceId: string): string {
  return `alerts-${workspaceId}`;
}

export interface CategorizeWithLlmJob {
  workspaceId: string;
}

/** Syncs and imports in a burst collapse into one run per workspace. */
export function categorizeJobId(workspaceId: string): string {
  return `categorize-${workspaceId}`;
}

/** Redis pub/sub channel: the worker publishes, every api instance emits to its sockets. */
export const REALTIME_CHANNEL = 'facilitu:realtime';

export interface RealtimeEnvelope<
  Event extends keyof ServerToClientEvents = keyof ServerToClientEvents,
> {
  workspaceId: string;
  event: Event;
  payload: Parameters<ServerToClientEvents[Event]>[0];
}
