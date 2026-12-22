import {
  alertsJobId,
  categorizeJobId,
  type CategorizeWithLlmJob,
  type DeleteTransactionsJob,
  type EvaluateAlertsJob,
  INSIGHTS_QUEUE,
  insightsJobs,
  SYNC_QUEUE,
  type SyncConnectionJob,
  syncJobId,
  syncJobs,
} from '@facilitu/contracts';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import type { PrismaClient } from '@facilitu/db';
import { Inject, Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { throttledErrorLog } from '../system/throttled-error-log.js';
import { type SyncOutcome, SyncService } from './sync.service.js';
import { DB } from '../db/db.module.js';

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
    @InjectQueue(INSIGHTS_QUEUE) private readonly insights: Queue,
    @Inject(DB) private readonly db: PrismaClient,
  ) {
    super();
  }

  async process(job: Job): Promise<SyncOutcome | number> {
    switch (job.name) {
      case syncJobs.connection: {
        const data = job.data as SyncConnectionJob;
        let outcome: SyncOutcome;
        try {
          outcome = await this.sync.syncConnection(data.connectionId, data.trigger);
        } catch (error) {
          await this.recordSync('failed');
          throw error;
        }
        if (outcome.status !== 'SKIPPED') {
          await this.recordSync(outcome.status === 'SUCCEEDED' ? 'succeeded' : 'failed');
        }
        if (outcome.workspaceId) {
          await this.queueAlerts(outcome.workspaceId);
          await this.queueCategorization(outcome.workspaceId);
        }
        return outcome;
      }
      case syncJobs.deleteTransactions: {
        const data = job.data as DeleteTransactionsJob;
        return this.sync.deleteTransactions(data.connectionId, data.transactionIds);
      }
      case syncJobs.reconcile: {
        // After an update every connection is read again. Any reconcile run answers the request, and
        // it stays pending until all of them are queued.
        const settings = await this.db.instanceSettings.findUnique({
          where: { id: 1 },
          select: { reconcileAt: true },
        });
        const reconcileAt = settings?.reconcileAt ?? null;
        const ids = await this.sync.staleConnectionIds(reconcileAt !== null);
        for (const connectionId of ids) {
          const payload: SyncConnectionJob = { connectionId, trigger: 'SCHEDULED' };
          await this.queue.add(syncJobs.connection, payload, {
            ...syncJobOptions,
            // Collapses with a sync already waiting for this connection (webhook, manual).
            deduplication: { id: syncJobId(connectionId) },
          });
        }
        if (reconcileAt) {
          await this.db.instanceSettings.updateMany({
            where: { id: 1, reconcileAt },
            data: { reconcileAt: null },
          });
        }
        return ids.length;
      }
      default:
        throw new Error(`Unknown ${SYNC_QUEUE} job: ${job.name}`);
    }
  }

  /** The instance owner's history: the result only, never which bank or household. */
  private async recordSync(result: 'succeeded' | 'failed'): Promise<void> {
    await this.db.instanceEvent
      .create({ data: { type: 'sync', result, code: 'pluggy_sync' } })
      .catch(() => undefined);
  }

  /** New data may cross a budget or bring a duplicate: evaluate once the syncs settle. */
  private async queueAlerts(workspaceId: string): Promise<void> {
    const data: EvaluateAlertsJob = { workspaceId };
    await this.insights
      .add(insightsJobs.evaluateAlerts, data, {
        delay: 30_000,
        deduplication: { id: alertsJobId(workspaceId), ttl: 30_000, extend: true, replace: true },
        removeOnComplete: 100,
        removeOnFail: 100,
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not queue alerts after a sync: ${String(error)}`);
      });
  }

  /** Whatever the bank left uncategorized goes to the household's LLM, when it opted in. */
  private async queueCategorization(workspaceId: string): Promise<void> {
    const data: CategorizeWithLlmJob = { workspaceId };
    await this.insights
      .add(insightsJobs.categorizeWithLlm, data, {
        delay: 30_000,
        deduplication: {
          id: categorizeJobId(workspaceId),
          ttl: 30_000,
          extend: true,
          replace: true,
        },
        removeOnComplete: 100,
        removeOnFail: 100,
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not queue categorization after a sync: ${String(error)}`);
      });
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
