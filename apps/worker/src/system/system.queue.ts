/** Queue for housekeeping jobs. Sync, enrichment, alerts and reports get their own queues. */
export const SYSTEM_QUEUE = 'system';

export const systemJobs = {
  heartbeat: 'heartbeat',
} as const;

export const HEARTBEAT_SCHEDULER_ID = 'system-heartbeat';

export interface HeartbeatResult {
  /** When the job was enqueued, epoch milliseconds. */
  enqueuedAt: number;
  /** When this worker processed it, epoch milliseconds. */
  processedAt: number;
}
