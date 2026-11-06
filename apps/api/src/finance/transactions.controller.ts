import {
  bulkUpdateTransactionsRequestSchema,
  createTransactionRequestSchema,
  splitTransactionRequestSchema,
  type Transaction,
  type TransactionPage,
  transactionQuerySchema,
  updateTransactionRequestSchema,
} from '@facilitu/contracts';
import { toDateOnly } from '@facilitu/domain';
import { createI18n } from '@facilitu/i18n';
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
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { toCsv, toExportRecords, toXlsx } from './export.js';
import { TransactionsService } from './transactions.service.js';

const uuid = new ParseUUIDPipe();

function attachment(extension: 'csv' | 'xlsx'): string {
  return `attachment; filename="facilitu-lancamentos-${toDateOnly(new Date())}.${extension}"`;
}
type Query = z.output<typeof transactionQuerySchema>;

interface DownloadResponse {
  setHeader(name: string, value: string): unknown;
}

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@Controller('transactions')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

  private async records(auth: AuthContext, query: Query) {
    const { cursor: _cursor, limit: _limit, ...filters } = query;
    return toExportRecords(await this.transactions.exportRows(auth, filters));
  }

  @Get()
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  list(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(transactionQuerySchema)) query: Query,
  ): Promise<TransactionPage> {
    const { cursor, limit, ...filters } = query;
    return this.transactions.list(auth, filters, cursor, limit);
  }

  /** Same filters as the list; semicolon-separated with a BOM so Excel in pt-BR opens it. */
  @Get('export.csv')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  async exportCsv(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(transactionQuerySchema)) query: Query,
    @Res({ passthrough: true }) response: DownloadResponse,
  ): Promise<string> {
    const records = await this.records(auth, query);
    response.setHeader('Content-Disposition', attachment('csv'));
    return toCsv(records);
  }

  /** Same rows as the CSV, as a spreadsheet with real dates and numbers. */
  @Get('export.xlsx')
  @MinRole('VIEWER')
  @Header('Cache-Control', 'no-store')
  @Header('Content-Type', XLSX_TYPE)
  async exportXlsx(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(transactionQuerySchema)) query: Query,
    @Res({ passthrough: true }) response: DownloadResponse,
  ): Promise<StreamableFile> {
    const records = await this.records(auth, query);
    const { t } = createI18n({ escapeValue: false });
    response.setHeader('Content-Disposition', attachment('xlsx'));
    return new StreamableFile(await toXlsx(records, t('transactions.title')));
  }

  @Post()
  @MinRole('MEMBER')
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createTransactionRequestSchema))
    body: z.infer<typeof createTransactionRequestSchema>,
  ): Promise<Transaction> {
    return this.transactions.create(auth, body);
  }

  @Post('bulk')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.OK)
  async bulk(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(bulkUpdateTransactionsRequestSchema))
    body: z.infer<typeof bulkUpdateTransactionsRequestSchema>,
  ): Promise<{ updated: number }> {
    return { updated: await this.transactions.bulkUpdate(auth, body) };
  }

  @Patch(':id')
  @MinRole('MEMBER')
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(updateTransactionRequestSchema))
    body: z.infer<typeof updateTransactionRequestSchema>,
  ): Promise<Transaction> {
    return this.transactions.update(auth, id, body);
  }

  @Delete(':id')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.transactions.remove(auth, id);
  }

  @Post(':id/split')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.OK)
  split(
    @CurrentAuth() auth: AuthContext,
    @Param('id', uuid) id: string,
    @Body(new ZodValidationPipe(splitTransactionRequestSchema))
    body: z.infer<typeof splitTransactionRequestSchema>,
  ): Promise<Transaction[]> {
    return this.transactions.split(auth, id, body);
  }

  @Delete(':id/split')
  @MinRole('MEMBER')
  unsplit(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<Transaction> {
    return this.transactions.unsplit(auth, id);
  }

  @Delete(':id/transfer')
  @MinRole('MEMBER')
  @HttpCode(HttpStatus.NO_CONTENT)
  unlinkTransfer(@CurrentAuth() auth: AuthContext, @Param('id', uuid) id: string): Promise<void> {
    return this.transactions.unlinkTransfer(auth, id);
  }
}
