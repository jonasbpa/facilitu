import { type DynamicModule, Module } from '@nestjs/common';

import { AssistantModule } from './assistant/assistant.module.js';
import { AuthModule } from './auth/auth.module.js';
import { AppConfigModule } from './config/config.module.js';
import type { Env } from './config/env.js';
import { FinanceModule } from './finance/finance.module.js';
import { InsightsModule } from './insights/insights.module.js';
import { PlanningModule } from './planning/planning.module.js';
import { HealthModule } from './health/health.module.js';
import { ImagesModule } from './images/images.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { RealtimeModule } from './realtime/realtime.module.js';
import { RedisModule } from './redis/redis.module.js';
import { WorkspaceModule } from './workspace/workspace.module.js';
import { InstanceModule } from './instance/instance.module.js';

@Module({})
export class AppModule {
  static forRoot(env: Env): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AppConfigModule.forRoot(env),
        PrismaModule,
        RedisModule,
        AuthModule,
        ImagesModule,
        FinanceModule,
        PlanningModule,
        InsightsModule,
        AssistantModule,
        HealthModule,
        RealtimeModule,
        WorkspaceModule,
        InstanceModule,
      ],
    };
  }
}
