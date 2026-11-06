import { Module } from '@nestjs/common';

import {
  InvitesController,
  WorkspaceController,
  WorkspacesController,
} from './workspace.controller.js';
import { WorkspaceService } from './workspace.service.js';

@Module({
  controllers: [WorkspaceController, WorkspacesController, InvitesController],
  providers: [WorkspaceService],
})
export class WorkspaceModule {}
