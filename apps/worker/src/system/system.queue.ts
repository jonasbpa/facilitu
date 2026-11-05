/** Queue for housekeeping jobs. Sync, enrichment, alerts and reports get their own queues. */
export const SYSTEM_QUEUE = 'system';

export const systemJobs = {
  heartbeat: 'heartbeat',
} as const;

export const HEARTBEAT_SCHEDULER_ID = 'system-heartbeat';

export interface HeartbeatResult {
  /** When the scheduler meant the job to run (creation time plus delay), epoch milliseconds. */
  scheduledFor: number;
  /** When this worker started processing it, epoch milliseconds. */
  startedAt: number;
  /** startedAt - scheduledFor: how late the queue picked the job up. */
  startDelayMs: number;
}

/** Scheduled run time of a (possibly delayed) job: creation time plus its delay. */
export function scheduledTimeOf(job: { timestamp: number; opts?: { delay?: number } }): number {
  return job.timestamp + (job.opts?.delay ?? 0);
}
