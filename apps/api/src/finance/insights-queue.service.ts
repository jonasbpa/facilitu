import {
  alertsJobId,
  type EvaluateAlertsJob,
  INSIGHTS_QUEUE,
  insightsJobs,
} from '@facilitu/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';

import { APP_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';

/** Edits come in bursts: alerts are evaluated once things settle for this long. */
const DEBOUNCE_MS = 30_000;

/** Producer side of the insights queue: asks the worker to re-evaluate a workspace's alerts. */
@Injectable()
export class InsightsQueue implements OnApplicationShutdown {
  private readonly logger = new Logger(InsightsQueue.name);
  private instance: Queue | undefined;

  constructor(@Inject(APP_CONFIG) private readonly config: Env) {}

  private get queue(): Queue {
    if (!this.instance) {
      this.instance = new Queue(INSIGHTS_QUEUE, {
        connection: {
          url: this.config.REDIS_URL,
          connectionName: 'facilitu-api-insights-queue',
          maxRetriesPerRequest: 1,
        },
      });
      this.instance.on('error', () => undefined);
    }
    return this.instance;
  }

  /**
   * Debounced: every call within the window pushes the evaluation back, so a bulk edit or an
   * import produces one evaluation. Never throws; alerts also run daily.
   */
  evaluateAlerts(workspaceId: string): void {
    const data: EvaluateAlertsJob = { workspaceId };
    this.queue
      .add(insightsJobs.evaluateAlerts, data, {
        delay: DEBOUNCE_MS,
        deduplication: {
          id: alertsJobId(workspaceId),
          ttl: DEBOUNCE_MS,
          extend: true,
          replace: true,
        },
        removeOnComplete: 100,
        removeOnFail: 100,
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not queue the alerts of a workspace: ${String(error)}`);
      });
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.instance) return;
    await Promise.race([
      this.instance.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
    ]);
  }
}
