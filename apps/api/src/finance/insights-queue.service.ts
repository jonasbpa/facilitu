import {
  alertsJobId,
  categorizeJobId,
  type CategorizeWithLlmJob,
  type EvaluateAlertsJob,
  INSIGHTS_QUEUE,
  insightsJobs,
  type TestWebPushJob,
} from '@facilitu/contracts';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Queue, QueueEvents } from 'bullmq';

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

  /**
   * Debounced like the alerts. The worker checks whether the household opted in, so calling this
   * costs nothing when it did not. Never throws; the next sync queues it again.
   */
  categorizeWithLlm(workspaceId: string): void {
    const data: CategorizeWithLlmJob = { workspaceId };
    this.queue
      .add(insightsJobs.categorizeWithLlm, data, {
        delay: DEBOUNCE_MS,
        deduplication: {
          id: categorizeJobId(workspaceId),
          ttl: DEBOUNCE_MS,
          extend: true,
          replace: true,
        },
        removeOnComplete: 100,
        removeOnFail: 100,
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not queue the categorization of a workspace: ${String(error)}`);
      });
  }

  async onApplicationShutdown(): Promise<void> {
    if (!this.instance) return;
    await Promise.race([
      this.instance.close().catch(() => undefined),
      new Promise((resolve) => setTimeout(resolve, 2_000).unref()),
    ]);
  }

  /** Whether the push service took the message. Answers within the limit even with Redis down. */
  async testWebPush(data: TestWebPushJob, limitMs = 15_000): Promise<boolean> {
    const events = new QueueEvents(INSIGHTS_QUEUE, { connection: { url: this.config.REDIS_URL } });
    events.on('error', () => undefined);
    const send = async () => {
      const job = await this.queue.add(insightsJobs.testWebPush, data, {
        timestamp: Date.now(),
        removeOnComplete: { age: 120, count: 100 },
        removeOnFail: { age: 120, count: 100 },
      });
      return (await job.waitUntilFinished(events, limitMs)) === 1;
    };
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), limitMs);
    });
    try {
      return await Promise.race([send(), expired]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
      // Not awaited: closing waits for a connection that may never come.
      void events.close().catch(() => undefined);
    }
  }
}
