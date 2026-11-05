import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { HEARTBEAT_SCHEDULER_ID, SYSTEM_QUEUE, systemJobs } from './system.queue.js';
import { throttledErrorLog } from './throttled-error-log.js';

/** Registers the repeating heartbeat job. Idempotent: every worker upserts the same scheduler. */
@Injectable()
export class HeartbeatScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(HeartbeatScheduler.name);

  constructor(
    @InjectQueue(SYSTEM_QUEUE) private readonly queue: Queue,
    @Inject(WORKER_CONFIG) private readonly config: Env,
  ) {
    queue.on('error', throttledErrorLog(this.logger, 'Queue connection'));
  }

  onApplicationBootstrap(): void {
    // Not awaited: with Redis down the call waits for it, and boot must not hang on that.
    this.schedule().catch((error: unknown) => {
      this.logger.error(`Could not schedule the heartbeat: ${String(error)}`);
    });
  }

  async schedule(): Promise<void> {
    await this.queue.upsertJobScheduler(
      HEARTBEAT_SCHEDULER_ID,
      { every: this.config.HEARTBEAT_INTERVAL_MS },
      {
        name: systemJobs.heartbeat,
        opts: { removeOnComplete: 100, removeOnFail: 100 },
      },
    );
    this.logger.log(`Heartbeat scheduled every ${String(this.config.HEARTBEAT_INTERVAL_MS)} ms`);
  }
}
