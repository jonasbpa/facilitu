import { INSIGHTS_QUEUE, SYNC_QUEUE } from '@facilitu/contracts';
import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule, Module } from '@nestjs/common';
import { Redis } from 'ioredis';

import { WORKER_CONFIG, WorkerConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { DbModule } from './db/db.module.js';
import { AlertsService } from './insights/alerts.service.js';
import {
  CategorizeService,
  defaultLlmClientFactory,
  LLM_CLIENT_FACTORY,
} from './insights/categorize.service.js';
import { InsightsProcessor } from './insights/insights.processor.js';
import { InsightsScheduler } from './insights/insights.scheduler.js';
import { mailerProvider } from './insights/mailer.js';
import { pushSenderProvider } from './insights/push.js';
import { MonthlyReportService } from './insights/monthly-report.service.js';
import { SnapshotService } from './insights/snapshot.service.js';
import { ConnectorRegistry } from './provider/connector-registry.js';
import { PluggyConnector } from './provider/pluggy.connector.js';
import { RealtimePublisher } from './realtime/realtime.publisher.js';
import { ReconcileScheduler } from './sync/reconcile.scheduler.js';
import { SyncProcessor } from './sync/sync.processor.js';
import { SyncService } from './sync/sync.service.js';
import { HeartbeatScheduler } from './system/heartbeat.scheduler.js';
import { SystemProcessor } from './system/system.processor.js';
import { SYSTEM_QUEUE } from './system/system.queue.js';

@Module({})
export class WorkerModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        WorkerConfigModule.forRoot(env),
        BullModule.forRoot({
          connection: {
            url: env.REDIS_URL,
            connectionName: 'facilitu-worker',
            // BullMQ requires blocking connections to retry forever.
            maxRetriesPerRequest: null,
          },
        }),
        BullModule.registerQueue(
          { name: SYSTEM_QUEUE },
          { name: SYNC_QUEUE },
          { name: INSIGHTS_QUEUE },
        ),
        DbModule,
      ],
      providers: [
        SystemProcessor,
        HeartbeatScheduler,
        RealtimePublisher,
        SyncService,
        SyncProcessor,
        ReconcileScheduler,
        SnapshotService,
        AlertsService,
        pushSenderProvider,
        CategorizeService,
        { provide: LLM_CLIENT_FACTORY, useValue: defaultLlmClientFactory },
        MonthlyReportService,
        mailerProvider,
        InsightsProcessor,
        InsightsScheduler,
        {
          // One connector per `Connection.provider` (docs/connectors.md).
          provide: ConnectorRegistry,
          inject: [WORKER_CONFIG],
          useFactory: (config: Env) =>
            new ConnectorRegistry([
              new PluggyConnector({
                clientId: config.PLUGGY_CLIENT_ID,
                clientSecret: config.PLUGGY_CLIENT_SECRET,
                baseUrl: config.PLUGGY_API_URL,
                redis: new Redis(config.REDIS_URL, {
                  connectionName: 'facilitu-worker-pluggy',
                  maxRetriesPerRequest: 1,
                }),
              }),
            ]),
        },
      ],
    };
  }
}
