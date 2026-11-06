import { INSIGHTS_QUEUE, insightsJobs } from '@facilitu/contracts';
import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Queue } from 'bullmq';

/** Cron schedules of the insights queue, in the household's time zone. */
export const insightsSchedules = [
  { id: 'insights-snapshot-balances', name: insightsJobs.snapshotBalances, pattern: '30 23 * * *' },
  // After the 06:00 reconcile, so bills due and consents are checked on fresh data.
  { id: 'insights-alerts', name: insightsJobs.evaluateAllAlerts, pattern: '0 7 * * *' },
  { id: 'insights-monthly-reports', name: insightsJobs.monthlyReports, pattern: '0 8 1 * *' },
] as const;

/** Registers the daily insight jobs. Idempotent across workers and restarts. */
@Injectable()
export class InsightsScheduler implements OnApplicationBootstrap {
  private readonly logger = new Logger(InsightsScheduler.name);

  constructor(@InjectQueue(INSIGHTS_QUEUE) private readonly queue: Queue) {}

  onApplicationBootstrap(): void {
    // Not awaited: with Redis down the call waits for it, and boot must not hang on that.
    this.schedule().catch((error: unknown) => {
      this.logger.error(`Could not schedule the insight jobs: ${String(error)}`);
    });
  }

  async schedule(): Promise<void> {
    for (const schedule of insightsSchedules) {
      await this.queue.upsertJobScheduler(
        schedule.id,
        { pattern: schedule.pattern, tz: 'America/Sao_Paulo' },
        { name: schedule.name, opts: { removeOnComplete: 30, removeOnFail: 30 } },
      );
    }
  }
}
