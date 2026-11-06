import {
  alertsJobId,
  type CategorizeWithLlmJob,
  type EvaluateAlertsJob,
  INSIGHTS_QUEUE,
  insightsJobs,
} from '@facilitu/contracts';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { throttledErrorLog } from '../system/throttled-error-log.js';
import { AlertsService } from './alerts.service.js';
import { CategorizeService } from './categorize.service.js';
import { MonthlyReportService } from './monthly-report.service.js';
import { SnapshotService } from './snapshot.service.js';

/** Daily planning and insight jobs: balance snapshots, alerts and monthly reports. */
@Processor(INSIGHTS_QUEUE, { concurrency: 1 })
export class InsightsProcessor extends WorkerHost {
  private readonly logger = new Logger(InsightsProcessor.name);
  private readonly logConnectionError = throttledErrorLog(
    this.logger,
    'Insights worker connection',
  );

  constructor(
    private readonly snapshots: SnapshotService,
    private readonly alerts: AlertsService,
    private readonly reports: MonthlyReportService,
    private readonly categorizer: CategorizeService,
    @InjectQueue(INSIGHTS_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async process(job: Job): Promise<number> {
    switch (job.name) {
      case insightsJobs.snapshotBalances:
        return this.snapshots.snapshotBalances();
      case insightsJobs.evaluateAlerts:
        return this.alerts.evaluate((job.data as EvaluateAlertsJob).workspaceId);
      case insightsJobs.evaluateAllAlerts: {
        const ids = await this.alerts.workspaceIds();
        for (const workspaceId of ids) {
          const data: EvaluateAlertsJob = { workspaceId };
          await this.queue.add(insightsJobs.evaluateAlerts, data, {
            deduplication: { id: alertsJobId(workspaceId) },
            removeOnComplete: 100,
            removeOnFail: 100,
          });
        }
        return ids.length;
      }
      case insightsJobs.monthlyReports:
        return this.reports.sendAll();
      case insightsJobs.categorizeWithLlm: {
        const { workspaceId } = job.data as CategorizeWithLlmJob;
        const categorized = await this.categorizer.categorize(workspaceId);
        // New categories can cross a budget.
        if (categorized > 0) {
          const data: EvaluateAlertsJob = { workspaceId };
          await this.queue.add(insightsJobs.evaluateAlerts, data, {
            deduplication: { id: alertsJobId(workspaceId) },
            removeOnComplete: 100,
            removeOnFail: 100,
          });
        }
        return categorized;
      }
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
