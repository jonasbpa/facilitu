import {
  type BudgetOverview,
  budgetQuerySchema,
  createGoalRequestSchema,
  createRecurringEntryRequestSchema,
  type Forecast,
  forecastQuerySchema,
  type Goal,
  type GoalsResponse,
  type NetWorth,
  type RecurringEntry,
  setBudgetRequestSchema,
  updateGoalRequestSchema,
  updateRecurringEntryRequestSchema,
} from '@facilitu/contracts';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { PlanningService } from './planning.service.js';

const uuid = new ParseUUIDPipe();

@Controller('budgets')
export class BudgetsController {
  constructor(private readonly planning: PlanningService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(budgetQuerySchema)) query: z.infer<typeof budgetQuerySchema>,
  ): Promise<BudgetOverview> {
    return this.planning.budgets(auth, query.month);
  }

  @Put(':categoryId')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  set(
    @CurrentAuth() auth: AuthContext,
    @Param('categoryId', uuid) categoryId: string,
    @Body(new ZodValidationPipe(setBudgetRequestSchema))
    body: z.infer<typeof setBudgetRequestSchema>,
  ): Promise<void> {
    return this.planning.setBudget(auth, categoryId, body);
  }

  @Delete(':categoryId')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(
    @CurrentAuth() auth: AuthContext,
    @Param('categoryId', uuid) categoryId: string,
  ): Promise<void> {
    return this.planning.removeBudget(auth, categoryId);
  }
}

@Controller('goals')
export class GoalsController {
  constructor(private readonly planning: PlanningService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<GoalsResponse> {
    return this.planning.goals(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createGoalRequestSchema))
    body: z.infer<typeof createGoalRequestSchema>,
  ): Promise<Goal> {
    return this.planning.createGoal(auth, body);
  }

  @Patch(':id')
  @MinRole('MEMBER')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateGoalRequestSchema))
    body: z.infer<typeof updateGoalRequestSchema>,
  ): Promise<Goal> {
    return this.planning.updateGoal(auth, id, body);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.planning.removeGoal(auth, id);
  }
}

@Controller('recurring')
export class RecurringController {
  constructor(private readonly planning: PlanningService) {}

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<RecurringEntry[]> {
    return this.planning.recurring(auth);
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createRecurringEntryRequestSchema))
    body: z.infer<typeof createRecurringEntryRequestSchema>,
  ): Promise<RecurringEntry> {
    return this.planning.createRecurring(auth, body);
  }

  @Patch(':id')
  @MinRole('MEMBER')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateRecurringEntryRequestSchema))
    body: z.infer<typeof updateRecurringEntryRequestSchema>,
  ): Promise<RecurringEntry> {
    return this.planning.updateRecurring(auth, id, body);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.planning.removeRecurring(auth, id);
  }
}

@Controller()
export class OutlookController {
  constructor(private readonly planning: PlanningService) {}

  @Get('forecast')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  forecast(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(forecastQuerySchema)) query: z.infer<typeof forecastQuerySchema>,
  ): Promise<Forecast> {
    return this.planning.forecast(auth, query.days);
  }

  @Get('net-worth')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  netWorth(@CurrentAuth() auth: AuthContext): Promise<NetWorth> {
    return this.planning.netWorth(auth);
  }
}
