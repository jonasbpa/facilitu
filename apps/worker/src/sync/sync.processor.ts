import {
  type DeleteTransactionsJob,
  SYNC_QUEUE,
  type SyncConnectionJob,
  syncJobId,
  syncJobs,
} from '@facilitoo/contracts';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { throttledErrorLog } from '../system/throttled-error-log.js';
import { type SyncOutcome, SyncService } from './sync.service.js';

/** Options for every sync job: retried with backoff, short history. Same values as the api. */
export const syncJobOptions = {
  attempts: 4,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: 200,
  removeOnFail: 500,
} as const;

@Processor(SYNC_QUEUE, { concurrency: 2 })
export class SyncProcessor extends WorkerHost {
  private readonly logger = new Logger(SyncProcessor.name);
  private readonly logConnectionError = throttledErrorLog(this.logger, 'Sync worker connection');

  constructor(
    private readonly sync: SyncService,
    @InjectQueue(SYNC_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async process(job: Job): Promise<SyncOutcome | number> {
    switch (job.name) {
      case syncJobs.connection: {
        const data = job.data as SyncConnectionJob;
        return this.sync.syncConnection(data.connectionId, data.trigger);
      }
      case syncJobs.deleteTransactions: {
        const data = job.data as DeleteTransactionsJob;
        return this.sync.deleteTransactions(data.connectionId, data.transactionIds);
      }
      case syncJobs.reconcile: {
        const ids = await this.sync.staleConnectionIds();
        for (const connectionId of ids) {
          const payload: SyncConnectionJob = { connectionId, trigger: 'SCHEDULED' };
          await this.queue.add(syncJobs.connection, payload, {
            ...syncJobOptions,
            // Collapses with a sync already waiting for this connection (webhook, manual).
            deduplication: { id: syncJobId(connectionId) },
          });
        }
        return ids.length;
      }
      default:
        throw new Error(`Unknown ${SYNC_QUEUE} job: ${job.name}`);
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
