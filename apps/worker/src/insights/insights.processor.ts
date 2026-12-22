import {
  alertsJobId,
  type CategorizeWithLlmJob,
  type EvaluateAlertsJob,
  INSIGHTS_QUEUE,
  insightsJobs,
  type TestWebPushJob,
} from '@facilitu/contracts';
import type { PrismaClient } from '@facilitu/db';
import { createI18n } from '@facilitu/i18n';
import { InjectQueue, OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { Job, Queue } from 'bullmq';

import { throttledErrorLog } from '../system/throttled-error-log.js';
import { AlertsService } from './alerts.service.js';
import { CategorizeService } from './categorize.service.js';
import { MonthlyReportService } from './monthly-report.service.js';
import { SnapshotService } from './snapshot.service.js';
import { createWebPushSender } from './web-push.js';
import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';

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
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(WORKER_CONFIG) private readonly config: Env,
  ) {
    super();
  }

  async process(job: Job): Promise<number> {
    switch (job.name) {
      case insightsJobs.testWebPush:
        return this.testWebPush(job.data as TestWebPushJob, job.timestamp);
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

  private async testWebPush(
    { deviceId, sessionId }: TestWebPushJob,
    timestamp: number,
  ): Promise<number> {
    const {
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      APP_ORIGIN: subject,
    } = this.config;
    if (!publicKey || !privateKey || Date.now() - timestamp >= 15_000) return 0;
    const target = await this.db.pushDevice.findFirst({
      where: {
        id: deviceId,
        sessionId,
        platform: 'web',
        session: { revokedAt: null, expiresAt: { gt: new Date() } },
      },
    });
    if (!target?.webP256dh || !target.webAuth) return 0;
    const { t } = createI18n();
    let accepted = false;
    const { invalidTokens } = await createWebPushSender(
      { publicKey, privateKey, subject },
      fetch,
      this.logger,
      (result) => {
        accepted = result;
      },
    ).send([
      {
        to: target.token,
        title: t('notifications.push.title'),
        body: t('settings.webPush.testBody'),
        url: '/notifications',
        webKeys: { p256dh: target.webP256dh, auth: target.webAuth },
      },
    ]);
    if (invalidTokens.length > 0)
      // Only what was tested: the browser may have registered again with new keys meanwhile.
      await this.db.pushDevice.deleteMany({
        where: { id: target.id, sessionId, webP256dh: target.webP256dh, webAuth: target.webAuth },
      });
    if (!accepted)
      await this.db.instanceEvent.create({
        data: { type: 'notification', result: 'failed', code: 'push_delivery' },
      });
    return accepted ? 1 : 0;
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
