import { writeFile } from 'node:fs/promises';

import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { type HeartbeatResult, scheduledTimeOf, SYSTEM_QUEUE, systemJobs } from './system.queue.js';
import { throttledErrorLog } from './throttled-error-log.js';

@Processor(SYSTEM_QUEUE)
export class SystemProcessor extends WorkerHost {
  private readonly logger = new Logger(SystemProcessor.name);
  private readonly logConnectionError = throttledErrorLog(this.logger, 'Worker connection');

  constructor(@Inject(WORKER_CONFIG) private readonly config: Env) {
    super();
  }

  async process(job: Job): Promise<HeartbeatResult> {
    switch (job.name) {
      case systemJobs.heartbeat:
        return this.heartbeat(job);
      default:
        // Unknown jobs fail loudly instead of being acknowledged and lost.
        throw new Error(`Unknown ${SYSTEM_QUEUE} job: ${job.name}`);
    }
  }

  private async heartbeat(job: Job): Promise<HeartbeatResult> {
    const startedAt = job.processedOn ?? Date.now();
    const scheduledFor = scheduledTimeOf(job);
    const result = { scheduledFor, startedAt, startDelayMs: Math.max(0, startedAt - scheduledFor) };
    // Proof of life for the container healthcheck (dist/healthcheck.js): Redis answered and this
    // worker is consuming jobs.
    await writeFile(this.config.HEARTBEAT_FILE, String(startedAt));
    this.logger.log(
      `Heartbeat processed (job ${job.id ?? '?'}, started ${String(result.startDelayMs)} ms after its scheduled time)`,
    );
    return result;
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logConnectionError(error);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error): void {
    this.logger.error(`Job ${job?.name ?? '?'} (${job?.id ?? '?'}) failed: ${error.message}`);
  }
}
