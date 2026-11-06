import { INSIGHTS_QUEUE, insightsJobs } from '@facilitu/contracts';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job } from 'bullmq';

import { throttledErrorLog } from '../system/throttled-error-log.js';
import { SnapshotService } from './snapshot.service.js';

/** Daily planning and insight jobs: balance snapshots, alerts and monthly reports. */
@Processor(INSIGHTS_QUEUE, { concurrency: 1 })
export class InsightsProcessor extends WorkerHost {
  private readonly logger = new Logger(InsightsProcessor.name);
  private readonly logConnectionError = throttledErrorLog(
    this.logger,
    'Insights worker connection',
  );

  constructor(private readonly snapshots: SnapshotService) {
    super();
  }

  async process(job: Job): Promise<number> {
    switch (job.name) {
      case insightsJobs.snapshotBalances:
        return this.snapshots.snapshotBalances();
      default:
        throw new Error(`Unknown ${INSIGHTS_QUEUE} job: ${job.name}`);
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
