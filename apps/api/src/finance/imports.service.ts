import type { ImportResult } from '@facilitu/contracts';
import {
  applyTransferMatching,
  centsToDb,
  enrichTransaction,
  loadCategorizationContext,
  lockTransferPairs,
} from '@facilitu/db';
import { fromDateOnly, ImportFormatError, parseStatement } from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { InsightsQueue } from './insights-queue.service.js';
import { scopeOf, toImportBatch } from './serializers.js';

/**
 * Statement files from Brazilian banks are often Windows-1252 (OFX `CHARSET:1252`). UTF-8 is
 * tried first and strictly; anything that is not valid UTF-8 is read as Windows-1252.
 */
export function decodeStatement(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.slice(0, 400));
  if (/CHARSET:\s*(1252|ISO-8859-1)|encoding="(windows-1252|iso-8859-1)"/i.test(head)) {
    return new TextDecoder('windows-1252').decode(bytes);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export interface UploadedStatement {
  originalname: string;
  buffer: Buffer;
}

@Injectable()
export class ImportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly insights: InsightsQueue,
  ) {}

  /**
   * Imports an OFX or CSV statement into an account without a bank connection. Rows already
   * imported (same file id, or same date, amount and description) are skipped, so importing
   * overlapping statements is safe.
   */
  async importStatement(
    auth: AuthContext,
    accountId: string,
    file: UploadedStatement,
    invertAmounts: boolean | undefined,
  ): Promise<ImportResult> {
    const scope = scopeOf(auth);
    const result = await this.prisma.tenant(
      scope,
      async (tx) => {
        const account = await tx.account.findFirst({
          where: { id: accountId, workspaceId: scope.workspaceId },
        });
        if (!account) throw new ApiException('NOT_FOUND');
        if (account.source === 'PROVIDER') throw new ApiException('NOT_EDITABLE');

        let parsed;
        try {
          parsed = parseStatement(decodeStatement(file.buffer), {
            // Card CSVs list purchases as positive amounts.
            invertAmounts: invertAmounts ?? account.type === 'CREDIT_CARD',
          });
        } catch (error) {
          if (error instanceof ImportFormatError) {
            throw new ApiException('IMPORT_UNREADABLE', { reason: error.code });
          }
          throw error;
        }

        const existing = await tx.transaction.findMany({
          where: {
            accountId: account.id,
            externalId: { in: parsed.rows.map((row) => row.externalId) },
          },
          select: { externalId: true },
        });
        const known = new Set(existing.map((row) => row.externalId));
        const fresh = parsed.rows.filter((row) => !known.has(row.externalId));

        const batch = await tx.importBatch.create({
          data: {
            workspaceId: scope.workspaceId,
            accountId: account.id,
            createdById: auth.userId,
            fileName: file.originalname.slice(0, 200),
            format: parsed.format,
            totalRows: parsed.rows.length,
            importedRows: fresh.length,
            duplicateRows: parsed.rows.length - fresh.length,
          },
        });
        if (fresh.length > 0) {
          // The transfer-pair lock before any category or row write, as sync takes it: creating
          // the system categories and then waiting for the lock in matching would deadlock with
          // a sync that holds the lock and waits for those categories.
          await lockTransferPairs(tx, scope.workspaceId);
          const context = await loadCategorizationContext(tx, scope.workspaceId);
          await tx.transaction.createMany({
            data: fresh.map((row) => ({
              workspaceId: scope.workspaceId,
              accountId: account.id,
              externalId: row.externalId,
              source: 'IMPORT' as const,
              importBatchId: batch.id,
              date: fromDateOnly(row.date),
              amountCents: centsToDb(row.amountCents),
              descriptionRaw: row.description,
              ...enrichTransaction(
                {
                  accountId: account.id,
                  descriptionRaw: row.description,
                  amountCents: row.amountCents,
                },
                context,
              ),
            })),
            skipDuplicates: true,
          });
          const dates = fresh.map((row) => row.date).sort();
          await applyTransferMatching(tx, scope.workspaceId, dates[0] ?? '', dates.at(-1) ?? '');
        }
        return { batch, problems: parsed.problems };
      },
      { timeout: 120_000 },
    );
    if (result.batch.importedRows > 0) {
      this.realtime.emit(scope.workspaceId, 'transactions:changed', { reason: 'import' });
      this.insights.evaluateAlerts(scope.workspaceId);
      this.insights.categorizeWithLlm(scope.workspaceId);
    }
    return { batch: toImportBatch(result.batch), problems: result.problems };
  }

  async list(auth: AuthContext) {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.importBatch.findMany({
        where: { workspaceId: scope.workspaceId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
    return rows.map(toImportBatch);
  }
}
