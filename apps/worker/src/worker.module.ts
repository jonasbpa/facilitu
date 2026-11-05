import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule, Module } from '@nestjs/common';

import { WorkerConfigModule } from './config/config.module';
import type { Env } from './config/env';
import { HeartbeatScheduler } from './system/heartbeat.scheduler';
import { SystemProcessor } from './system/system.processor';
import { SYSTEM_QUEUE } from './system/system.queue';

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
            connectionName: 'facilitoo-worker',
            // BullMQ requires blocking connections to retry forever.
            maxRetriesPerRequest: null,
          },
        }),
        BullModule.registerQueue({ name: SYSTEM_QUEUE }),
      ],
      providers: [SystemProcessor, HeartbeatScheduler],
    };
  }
}
