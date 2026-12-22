import { Module } from '@nestjs/common';
import { InstanceModule } from '../instance/instance.module.js';

import { AccountsController, ConnectionsController } from './accounts.controller.js';
import { AccountsService } from './accounts.service.js';
import { CardsController } from './cards.controller.js';
import { CardsService } from './cards.service.js';
import { CategoriesController, CategoryRulesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { InsightsQueue } from './insights-queue.service.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';
import { SyncQueue } from './sync-queue.service.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';
import { WebhooksController } from './webhooks.controller.js';
import { WebPushTestController } from './web-push-test.controller.js';

/** Connections, accounts, categories, transactions, imports and provider webhooks. */
@Module({
  imports: [InstanceModule],
  controllers: [
    ConnectionsController,
    AccountsController,
    CardsController,
    CategoriesController,
    CategoryRulesController,
    TransactionsController,
    ImportsController,
    WebhooksController,
    WebPushTestController,
  ],
  providers: [
    AccountsService,
    CardsService,
    CategoriesService,
    TransactionsService,
    ImportsService,
    SyncQueue,
    InsightsQueue,
  ],
  exports: [
    AccountsService,
    CardsService,
    CategoriesService,
    TransactionsService,
    SyncQueue,
    InsightsQueue,
  ],
})
export class FinanceModule {}
