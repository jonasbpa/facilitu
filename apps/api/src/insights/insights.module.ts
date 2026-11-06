import { Module } from '@nestjs/common';

import { InsightsController, NotificationsController } from './insights.controller.js';
import { InsightsService } from './insights.service.js';

/** Dashboard, monthly report, IRPF helper and notifications (Phase 7). */
@Module({
  controllers: [InsightsController, NotificationsController],
  providers: [InsightsService],
  exports: [InsightsService],
})
export class InsightsModule {}
