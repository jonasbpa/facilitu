import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { type HeartbeatResult, SYSTEM_QUEUE, systemJobs } from './system.queue';
import { throttledErrorLog } from './throttled-error-log';

@Processor(SYSTEM_QUEUE)
export class SystemProcessor extends WorkerHost {
  private readonly logger = new Logger(SystemProcessor.name);
  private readonly logConnectionError = throttledErrorLog(this.logger, 'Worker connection');

  process(job: Job): Promise<HeartbeatResult> {
    switch (job.name) {
      case systemJobs.heartbeat: {
        const result = { enqueuedAt: job.timestamp, processedAt: Date.now() };
        this.logger.log(
          `Heartbeat processed (job ${job.id ?? '?'}, ${String(result.processedAt - result.enqueuedAt)} ms after it was created)`,
        );
        return Promise.resolve(result);
      }
      default:
        // Unknown jobs fail loudly instead of being acknowledged and lost.
        return Promise.reject(new Error(`Unknown ${SYSTEM_QUEUE} job: ${job.name}`));
    }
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
