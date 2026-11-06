import {
  irpfQuerySchema,
  type Irpf,
  markNotificationsReadRequestSchema,
  type MonthlyReport,
  monthQuerySchema,
  type MonthSummary,
  type NotificationsResponse,
} from '@facilitu/contracts';
import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { toCsv, toExportRecords } from '../finance/export.js';
import { InsightsService } from './insights.service.js';

type MonthQuery = z.infer<typeof monthQuerySchema>;
type IrpfQuery = z.infer<typeof irpfQuerySchema>;

interface DownloadResponse {
  setHeader(name: string, value: string): unknown;
}

@Controller('insights')
export class InsightsController {
  constructor(private readonly insights: InsightsService) {}

  /** Dashboard: one month's income, spending breakdowns and the 12-month trend. */
  @Get('summary')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  summary(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(monthQuerySchema)) query: MonthQuery,
  ): Promise<MonthSummary> {
    return this.insights.summary(auth, query.month);
  }

  @Get('report')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  report(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(monthQuerySchema)) query: MonthQuery,
  ): Promise<MonthlyReport> {
    return this.insights.report(auth, query.month);
  }

  /** IRPF helper: deductible expenses of a year (last year by default) and likely ones. */
  @Get('irpf')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  irpf(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(irpfQuerySchema)) query: IrpfQuery,
  ): Promise<Irpf> {
    return this.insights.irpf(auth, query.year);
  }

  @Get('irpf/export.csv')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async irpfCsv(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(irpfQuerySchema)) query: IrpfQuery,
    @Res({ passthrough: true }) response: DownloadResponse,
  ): Promise<string> {
    const rows = await this.insights.irpfExportRows(auth, query.year);
    const year = query.year ?? new Date().getFullYear() - 1;
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="facilitu-irpf-${String(year)}.csv"`,
    );
    return toCsv(toExportRecords(rows));
  }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly insights: InsightsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@CurrentAuth() auth: AuthContext): Promise<NotificationsResponse> {
    return this.insights.notifications(auth);
  }

  @Post('read')
  @HttpCode(HttpStatus.NO_CONTENT)
  markRead(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(markNotificationsReadRequestSchema))
    body: z.infer<typeof markNotificationsReadRequestSchema>,
  ): Promise<void> {
    return this.insights.markRead(auth, body.ids);
  }
}
