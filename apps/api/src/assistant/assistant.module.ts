import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { FinanceModule } from '../finance/finance.module.js';
import { InsightsModule } from '../insights/insights.module.js';
import { PlanningModule } from '../planning/planning.module.js';
import {
  AssistantSettingsService,
  defaultLlmClientFactory,
  LLM_CLIENT_FACTORY,
} from './assistant-settings.service.js';
import { AssistantActionsService } from './assistant-actions.service.js';
import { AssistantToolsService } from './assistant-tools.service.js';
import { AssistantController } from './assistant.controller.js';
import { AssistantService } from './assistant.service.js';

/** The household's AI: settings and sealed keys, conversations, data tools and proposed changes. */
@Module({
  imports: [AuthModule, FinanceModule, InsightsModule, PlanningModule],
  controllers: [AssistantController],
  providers: [
    AssistantService,
    AssistantActionsService,
    AssistantSettingsService,
    AssistantToolsService,
    { provide: LLM_CLIENT_FACTORY, useValue: defaultLlmClientFactory },
  ],
})
export class AssistantModule {}
