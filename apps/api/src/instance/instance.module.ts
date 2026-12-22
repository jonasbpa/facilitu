import {
  instanceSettingsRequestSchema,
  type InstanceSettingsRequest,
  operationFiltersSchema,
  type OperationFilters,
  updateScheduleSchema,
  type UpdateSchedule,
} from '@facilitu/contracts';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Injectable,
  Module,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';

import { type AuthContext, CurrentAuth } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import type { ApiRequest } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { InstanceService } from './instance.service.js';

@Injectable()
class InstanceOwnerGuard implements CanActivate {
  constructor(private readonly service: InstanceService) {}

  async canActivate(context: ExecutionContext) {
    const { auth } = context.switchToHttp().getRequest<ApiRequest>();
    if (!auth) throw new ApiException('UNAUTHORIZED');
    await this.service.owner(auth);
    return true;
  }
}

@Controller('instance')
@UseGuards(InstanceOwnerGuard)
class InstanceController {
  constructor(private readonly instance: InstanceService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  status(@CurrentAuth() auth: AuthContext) {
    return this.instance.status(auth);
  }

  @Put('settings')
  @HttpCode(HttpStatus.NO_CONTENT)
  save(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(instanceSettingsRequestSchema)) body: InstanceSettingsRequest,
  ) {
    return this.instance.save(auth, body);
  }

  @Post('pluggy/test')
  testPluggy(@CurrentAuth() auth: AuthContext) {
    return this.instance.testPluggy(auth);
  }

  @Post('update')
  @HttpCode(HttpStatus.NO_CONTENT)
  requestUpdate(@CurrentAuth() auth: AuthContext) {
    return this.instance.requestUpdate(auth);
  }

  @Put('schedule')
  @HttpCode(HttpStatus.NO_CONTENT)
  schedule(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateScheduleSchema)) body: UpdateSchedule,
  ) {
    return this.instance.schedule(auth, body);
  }

  @Get('events')
  @Header('Cache-Control', 'no-store')
  events(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(operationFiltersSchema)) filters: OperationFilters,
  ) {
    return this.instance.events(auth, filters);
  }
}

@Module({
  controllers: [InstanceController],
  providers: [InstanceService, InstanceOwnerGuard],
  exports: [InstanceService],
})
export class InstanceModule {}
