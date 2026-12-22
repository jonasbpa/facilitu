import { SYNC_QUEUE, syncJobs } from '@facilitu/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';
import type { PrismaClient } from '@facilitu/db';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';

export const RECONCILE_SCHEDULER_ID = 'sync-reconcile';

/** Registers the daily reconcile job. Idempotent across workers and restarts. */
@Injectable()
export class ReconcileScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(ReconcileScheduler.name);

  constructor(
    @InjectQueue(SYNC_QUEUE) private readonly queue: Queue,
    @Inject(WORKER_CONFIG) private readonly config: Env,
    @Inject(DB) private readonly db: PrismaClient,
  ) {}

  onApplicationBootstrap(): void {
    // Not awaited: with Redis down the call waits for it, and boot must not hang on that.
    this.schedule().catch((error: unknown) => {
      this.logger.error(`Could not schedule the reconcile job: ${String(error)}`);
    });
  }

  async schedule(): Promise<void> {
    await this.queue.upsertJobScheduler(
      RECONCILE_SCHEDULER_ID,
      { pattern: this.config.RECONCILE_CRON, tz: 'America/Sao_Paulo' },
      { name: syncJobs.reconcile, opts: { removeOnComplete: 30, removeOnFail: 30 } },
    );
    const pending = await this.db.instanceSettings.findUnique({
      where: { id: 1 },
      select: { reconcileAt: true },
    });
    if (pending?.reconcileAt) {
      await this.queue.add(
        syncJobs.reconcile,
        { afterMaintenance: true },
        {
          jobId: `reconcile-maintenance-${pending.reconcileAt.getTime()}`,
          removeOnComplete: 30,
          removeOnFail: 30,
        },
      );
      await this.db.instanceSettings.updateMany({
        where: { id: 1, reconcileAt: pending.reconcileAt },
        data: { reconcileAt: null },
      });
    }
  }
}
