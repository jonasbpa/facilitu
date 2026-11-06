import { Module } from '@nestjs/common';

import {
  BudgetsController,
  GoalsController,
  OutlookController,
  RecurringController,
} from './planning.controller.js';
import { PlanningService } from './planning.service.js';

/** Budgets, goals, recurring entries, the cash flow forecast and net worth (Phase 6). */
@Module({
  controllers: [BudgetsController, GoalsController, RecurringController, OutlookController],
  providers: [PlanningService],
  exports: [PlanningService],
})
export class PlanningModule {}
