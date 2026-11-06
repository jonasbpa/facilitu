import { Module } from '@nestjs/common';

import { AccountsController, ConnectionsController } from './accounts.controller.js';
import { AccountsService } from './accounts.service.js';
import { CategoriesController, CategoryRulesController } from './categories.controller.js';
import { CategoriesService } from './categories.service.js';
import { ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';
import { SyncQueue } from './sync-queue.service.js';
import { TransactionsController } from './transactions.controller.js';
import { TransactionsService } from './transactions.service.js';
import { WebhooksController } from './webhooks.controller.js';

/** Connections, accounts, categories, transactions, imports and provider webhooks. */
@Module({
  controllers: [
    ConnectionsController,
    AccountsController,
    CategoriesController,
    CategoryRulesController,
    TransactionsController,
    ImportsController,
    WebhooksController,
  ],
  providers: [AccountsService, CategoriesService, TransactionsService, ImportsService, SyncQueue],
  exports: [SyncQueue],
})
export class FinanceModule {}
