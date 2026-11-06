import {
  type DeleteTransactionsJob,
  SYNC_QUEUE,
  type SyncConnectionJob,
  syncJobId,
  syncJobs,
  type SyncTriggerName,
} from '@facilitoo/contracts';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/** Same retry policy as the worker's own enqueues (apps/worker/src/sync/sync.processor.ts). */
const jobOptions = {
  attempts: 4,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: 200,
  removeOnFail: 500,
} as const;

/** Producer side of the sync queue; the worker consumes it. */
@Injectable()
export class SyncQueue implements OnApplicationShutdown {
  private instance: Queue | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: Env) {}

  /** Created on first use, so an api that never enqueues never holds a Redis connection. */
  private get queue(): Queue {
    if (!this.instance) {
      this.instance = new Queue(SYNC_QUEUE, {
        connection: {
          url: this.config.REDIS_URL,
          connectionName: 'facilitoo-api-queue',
          maxRetriesPerRequest: 1,
        },
      });
      // Failed adds reject on their own; connection noise is not worth a log line each time.
      this.instance.on('error', () => undefined);
    }
    return this.instance;
  }

  /** Repeated requests for the same connection collapse while one is waiting. */
  async syncConnection(connectionId: string, trigger: SyncTriggerName): Promise<void> {
    const data: SyncConnectionJob = { connectionId, trigger };
    await this.queue.add(syncJobs.connection, data, {
      ...jobOptions,
      deduplication: { id: syncJobId(connectionId) },
    });
  }

  async deleteTransactions(connectionId: string, transactionIds: string[]): Promise<void> {
    const data: DeleteTransactionsJob = { connectionId, transactionIds };
    await this.queue.add(syncJobs.deleteTransactions, data, jobOptions);
  }

  /** Closing waits for Redis; when it is unreachable, give up after a moment instead of hanging. */
  async onApplicationShutdown(): Promise<void> {
    if (!this.instance) return;
    await Promise.race([
      this.instance.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
    ]);
  }
}
