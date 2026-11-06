import {
  bulkUpdateTransactionsRequestSchema,
  createTransactionRequestSchema,
  splitTransactionRequestSchema,
  type Transaction,
  type TransactionPage,
  transactionQuerySchema,
  updateTransactionRequestSchema,
} from '@facilitoo/contracts';
import { centsFromDb } from '@facilitoo/db';
import { toDateOnly } from '@facilitoo/domain';
import { createI18n } from '@facilitoo/i18n';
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
} from '@nestjs/common';
import type { z } from 'zod';

import { type AuthContext, CurrentAuth, MinRole } from '../auth/auth.context.js';
import { ZodValidationPipe } from '../errors/zod-validation.pipe.js';
import { TransactionsService } from './transactions.service.js';

const uuid = new ParseUUIDPipe();
type Query = z.output<typeof transactionQuerySchema>;

interface DownloadResponse {
  setHeader(name: string, value: string): unknown;
}

/** One CSV cell, quoted when needed; formula-looking text is defused for spreadsheets. */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) && !/^-?\d/.test(value) ? `'${value}` : value;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** "-1234,56": plain decimal with a comma, which pt-BR spreadsheets read as a number. */
export function csvAmount(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const magnitude = Math.abs(cents);
  return `${sign}${String(Math.floor(magnitude / 100))},${String(magnitude % 100).padStart(2, '0')}`;
}

@Controller('transactions')
export class TransactionsController {
  constructor(private readonly transactions: TransactionsService) {}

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
  async export(
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(transactionQuerySchema)) query: Query,
    @Res({ passthrough: true }) response: DownloadResponse,
  ): Promise<string> {
    const { cursor: _cursor, limit: _limit, ...filters } = query;
    const rows = await this.transactions.exportRows(auth, filters);
    const { t } = createI18n({ escapeValue: false });
    const header = [
      t('export.date'),
      t('export.account'),
      t('export.description'),
      t('export.category'),
      t('export.amount'),
      t('export.person'),
      t('export.tags'),
      t('export.notes'),
    ];
    const lines = rows.map((row) => {
      const [year, month, day] = toDateOnly(row.date).split('-');
      const category = row.category
        ? (row.category.name ??
          (row.category.key ? t(`categories:${row.category.key}` as never) : ''))
        : '';
      return [
        `${day ?? ''}/${month ?? ''}/${year ?? ''}`,
        row.account.name,
        row.description,
        String(category),
        csvAmount(centsFromDb(row.amountCents)),
        row.spentBy?.name ?? '',
        row.tags.join(', '),
        row.notes ?? '',
      ]
        .map(csvCell)
        .join(';');
    });
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="facilitoo-lancamentos-${toDateOnly(new Date())}.csv"`,
    );
    return `\uFEFF${[header.map(csvCell).join(';'), ...lines].join('\r\n')}\r\n`;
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
