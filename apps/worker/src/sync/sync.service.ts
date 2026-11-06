import { type SyncTriggerName } from '@facilitoo/contracts';
import {
  applyTransferMatching,
  centsToDb,
  enrichTransaction,
  loadCategorizationContext,
  type PrismaClient,
  type Tx,
  withTenant,
} from '@facilitoo/db';
import { addDays, type DateOnly, fromDateOnly, todayIn, toDateOnly } from '@facilitoo/domain';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';
import {
  FINANCIAL_DATA_PROVIDER,
  type FinancialDataProvider,
  ProviderError,
  type ProviderTransaction,
} from '../provider/financial-data-provider.js';
import { RealtimePublisher } from '../realtime/realtime.publisher.js';

export interface SyncOutcome {
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  accountsUpserted: number;
  transactionsUpserted: number;
  errorCode?: string;
}

/** Long tenant transactions: a first sync writes up to a year of transactions per account. */
const WRITE_TIMEOUT_MS = 120_000;

/**
 * Reads a connection back from the provider (docs/PLAN.md section 6): item status and consent,
 * accounts, transactions (12 months the first time, then incremental with an overlap), then
 * enrichment and transfer matching. Webhooks only trigger it; the data always comes from the API.
 */
@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(FINANCIAL_DATA_PROVIDER) private readonly provider: FinancialDataProvider,
    @Inject(WORKER_CONFIG) private readonly config: Env,
    private readonly realtime: RealtimePublisher,
  ) {}

  async syncConnection(connectionId: string, trigger: SyncTriggerName): Promise<SyncOutcome> {
    // System lookup: the job carries only an id, the workspace comes from the row.
    const connection = await this.db.connection.findUnique({ where: { id: connectionId } });
    if (!connection || connection.status === 'DELETED') {
      return { status: 'SKIPPED', accountsUpserted: 0, transactionsUpserted: 0 };
    }
    const scope = { workspaceId: connection.workspaceId, userId: null };
    const run = await withTenant(this.db, scope, (tx) =>
      tx.syncRun.create({
        data: { workspaceId: connection.workspaceId, connectionId, trigger },
      }),
    );
    await this.realtime.publish(connection.workspaceId, 'sync:progress', {
      connectionId,
      status: 'started',
    });

    try {
      const item = await this.provider.getItem(connection.externalId);
      const providerAccounts = await this.provider.listAccounts(connection.externalId);

      const today = todayIn();
      const from: DateOnly =
        connection.historySyncedAt && connection.lastSyncAt
          ? addDays(toDateOnly(connection.lastSyncAt), -this.config.SYNC_OVERLAP_DAYS)
          : addDays(today, -this.config.SYNC_HISTORY_DAYS);

      const accounts = await withTenant(this.db, scope, (tx) =>
        Promise.all(
          providerAccounts.map((account) =>
            tx.account.upsert({
              where: {
                connectionId_externalId: { connectionId, externalId: account.externalId },
              },
              create: {
                workspaceId: connection.workspaceId,
                ownerId: connection.ownerId,
                connectionId,
                externalId: account.externalId,
                source: 'PROVIDER',
                type: account.type,
                name: account.name,
                institutionName: item.institutionName,
                number: account.number,
                balanceCents: centsToDb(account.balanceCents),
                balanceUpdatedAt: new Date(),
                creditLimitCents: nullableCents(account.creditLimitCents),
                availableCreditCents: nullableCents(account.availableCreditCents),
                closingDay: account.closingDay,
                dueDay: account.dueDay,
              },
              // Names and days the household edited are kept; balances follow the bank.
              update: {
                balanceCents: centsToDb(account.balanceCents),
                balanceUpdatedAt: new Date(),
                creditLimitCents: nullableCents(account.creditLimitCents),
                availableCreditCents: nullableCents(account.availableCreditCents),
                number: account.number,
              },
            }),
          ),
        ),
      );

      let transactionsUpserted = 0;
      for (const account of accounts) {
        const transactions = await this.provider.listTransactions(
          { externalId: account.externalId ?? '', type: account.type },
          { from, to: today },
        );
        transactionsUpserted += await withTenant(
          this.db,
          scope,
          (tx) => this.upsertTransactions(tx, connection.workspaceId, account.id, transactions),
          { timeout: WRITE_TIMEOUT_MS },
        );
        if (!account.closingDay || !account.dueDay) {
          const fresh = providerAccounts.find(
            (candidate) => candidate.externalId === account.externalId,
          );
          if (fresh && (fresh.closingDay || fresh.dueDay)) {
            await withTenant(this.db, scope, (tx) =>
              tx.account.update({
                where: { id: account.id },
                data: {
                  closingDay: account.closingDay ?? fresh.closingDay,
                  dueDay: account.dueDay ?? fresh.dueDay,
                },
              }),
            );
          }
        }
      }

      await withTenant(
        this.db,
        scope,
        (tx) => applyTransferMatching(tx, connection.workspaceId, from, today),
        { timeout: WRITE_TIMEOUT_MS },
      );

      const now = new Date();
      await withTenant(this.db, scope, async (tx) => {
        await tx.connection.update({
          where: { id: connectionId },
          data: {
            status: item.status,
            statusDetail: item.statusDetail,
            institutionName: item.institutionName,
            institutionImageUrl: item.institutionImageUrl,
            consentExpiresAt: item.consentExpiresAt,
            lastSyncAt: now,
            historySyncedAt: connection.historySyncedAt ?? now,
          },
        });
        await tx.syncRun.update({
          where: { id: run.id },
          data: {
            status: 'SUCCEEDED',
            finishedAt: now,
            accountsUpserted: accounts.length,
            transactionsUpserted,
          },
        });
      });

      await this.realtime.publish(connection.workspaceId, 'sync:progress', {
        connectionId,
        status: 'finished',
        transactionsUpserted,
      });
      await this.realtime.publish(connection.workspaceId, 'transactions:changed', {
        reason: 'sync',
      });
      this.logger.log(
        `Synced connection ${connectionId} (${trigger}): ${String(accounts.length)} accounts, ${String(transactionsUpserted)} transactions`,
      );
      return { status: 'SUCCEEDED', accountsUpserted: accounts.length, transactionsUpserted };
    } catch (error) {
      const errorCode = error instanceof ProviderError ? error.code : 'SYNC_FAILED';
      this.logger.error(
        `Sync of connection ${connectionId} failed (${errorCode}): ${String(error)}`,
      );
      await withTenant(this.db, scope, async (tx) => {
        await tx.syncRun.update({
          where: { id: run.id },
          data: { status: 'FAILED', finishedAt: new Date(), errorCode },
        });
        if (error instanceof ProviderError && !error.retryable) {
          await tx.connection.update({
            where: { id: connectionId },
            data: { status: 'ERROR', statusDetail: errorCode },
          });
        }
      });
      await this.realtime.publish(connection.workspaceId, 'sync:progress', {
        connectionId,
        status: 'failed',
      });
      if (error instanceof ProviderError && !error.retryable) {
        return { status: 'FAILED', accountsUpserted: 0, transactionsUpserted: 0, errorCode };
      }
      // Retryable: BullMQ tries again with backoff.
      throw error;
    }
  }

  /**
   * New transactions are enriched and categorized; known ones only get the fields the bank may
   * still change (amount, date, status), so a person's edits always survive a resync.
   */
  async upsertTransactions(
    tx: Tx,
    workspaceId: string,
    accountId: string,
    transactions: readonly ProviderTransaction[],
  ): Promise<number> {
    if (transactions.length === 0) return 0;
    const existing = await tx.transaction.findMany({
      where: { accountId, externalId: { in: transactions.map((row) => row.externalId) } },
      select: { id: true, externalId: true, amountCents: true, date: true, status: true },
    });
    const known = new Map(existing.map((row) => [row.externalId ?? '', row]));
    const context = await loadCategorizationContext(tx, workspaceId);

    const fresh = transactions.filter((row) => !known.has(row.externalId));
    if (fresh.length > 0) {
      await tx.transaction.createMany({
        data: fresh.map((row) => {
          const enrichment = enrichTransaction(
            {
              accountId,
              descriptionRaw: row.descriptionRaw,
              merchantName: row.merchantName,
              providerCategory: row.providerCategory,
            },
            context,
          );
          return {
            workspaceId,
            accountId,
            externalId: row.externalId,
            source: 'PROVIDER' as const,
            date: fromDateOnly(row.date),
            amountCents: centsToDb(row.amountCents),
            status: row.status,
            descriptionRaw: row.descriptionRaw,
            merchantName: row.merchantName,
            providerCategory: row.providerCategory,
            installmentNumber: row.installmentNumber,
            totalInstallments: row.totalInstallments,
            providerBillId: row.providerBillId,
            ...enrichment,
          };
        }),
        skipDuplicates: true,
      });
    }

    let changed = 0;
    for (const row of transactions) {
      const current = known.get(row.externalId);
      if (!current) continue;
      const amount = centsToDb(row.amountCents);
      if (
        current.amountCents === amount &&
        toDateOnly(current.date) === row.date &&
        current.status === row.status
      ) {
        continue;
      }
      await tx.transaction.update({
        where: { id: current.id },
        data: {
          amountCents: amount,
          date: fromDateOnly(row.date),
          status: row.status,
          providerBillId: row.providerBillId,
        },
      });
      changed += 1;
    }
    return fresh.length + changed;
  }

  /** Removes transactions the provider deleted (webhook `transactions/deleted`). */
  async deleteTransactions(connectionId: string, externalIds: readonly string[]): Promise<number> {
    const connection = await this.db.connection.findUnique({ where: { id: connectionId } });
    if (!connection || externalIds.length === 0) return 0;
    const deleted = await withTenant(
      this.db,
      { workspaceId: connection.workspaceId, userId: null },
      (tx) =>
        tx.transaction.deleteMany({
          where: { account: { connectionId }, externalId: { in: [...externalIds] } },
        }),
    );
    if (deleted.count > 0) {
      await this.realtime.publish(connection.workspaceId, 'transactions:changed', {
        reason: 'sync',
      });
    }
    return deleted.count;
  }

  /** Connections that have not synced for 20 hours: the daily safety net for missed webhooks. */
  async staleConnectionIds(now = new Date()): Promise<string[]> {
    const threshold = new Date(now.getTime() - 20 * 3_600_000);
    const rows = await this.db.connection.findMany({
      where: {
        status: { not: 'DELETED' },
        OR: [{ lastSyncAt: null }, { lastSyncAt: { lt: threshold } }],
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }
}

function nullableCents(value: number | null): bigint | null {
  return value === null ? null : centsToDb(value);
}
