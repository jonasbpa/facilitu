import { type SyncTriggerName } from '@facilitu/contracts';
import {
  applyTransferMatching,
  centsToDb,
  type Enrichment,
  enrichTransaction,
  loadCategorizationContext,
  type PrismaClient,
  type Tx,
  withTenant,
} from '@facilitu/db';
import {
  addDays,
  type CategorizationContext,
  categoryFitsAmount,
  cleanDescription,
  type DateOnly,
  fromDateOnly,
  todayIn,
  toDateOnly,
} from '@facilitu/domain';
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
  /** Set when the sync succeeded, so the caller can queue the workspace's alerts. */
  workspaceId?: string;
  accountsUpserted: number;
  transactionsUpserted: number;
  errorCode?: string;
}

/** Days between a PENDING row and the POSTED row that replaced it. */
const STALE_PENDING_DAYS = 5;

/** Provider bills are read at most this often per card. */
const BILLS_REFRESH_HOURS = 20;

/** Long tenant transactions: a first sync writes up to a year of transactions per account. */
const WRITE_TIMEOUT_MS = 120_000;

/**
 * Reads a connection back from the provider (docs/architecture.md): item status and consent,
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
          async (tx) => {
            const upserted = await this.upsertTransactions(
              tx,
              connection.workspaceId,
              account.id,
              transactions,
            );
            await this.ignoreStalePending(tx, account.id, transactions, { from, to: today });
            return upserted;
          },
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

      const billAccounts = await this.syncBills(connection.workspaceId, accounts);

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
      for (const accountId of billAccounts) {
        await this.realtime.publish(connection.workspaceId, 'bill:updated', { accountId });
      }
      this.logger.log(
        `Synced connection ${connectionId} (${trigger}): ${String(accounts.length)} accounts, ${String(transactionsUpserted)} transactions`,
      );
      return {
        status: 'SUCCEEDED',
        workspaceId: connection.workspaceId,
        accountsUpserted: accounts.length,
        transactionsUpserted,
      };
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
   * Provider bills of the connection's cards, at most once per BILLS_REFRESH_HOURS: the Bills
   * product allows 30 calls a month per institution (docs/architecture.md). A failure here never
   * fails the sync, since bills are also derived from transactions. Returns the accounts whose
   * bills were read.
   */
  async syncBills(
    workspaceId: string,
    accounts: readonly {
      id: string;
      type: string;
      externalId: string | null;
      billsSyncedAt: Date | null;
    }[],
    now = new Date(),
  ): Promise<string[]> {
    const threshold = now.getTime() - BILLS_REFRESH_HOURS * 3_600_000;
    const due = accounts.filter(
      (account) =>
        account.type === 'CREDIT_CARD' &&
        account.externalId &&
        (!account.billsSyncedAt || account.billsSyncedAt.getTime() < threshold),
    );
    const synced: string[] = [];
    for (const account of due) {
      try {
        const bills = await this.provider.listBills(account.externalId ?? '');
        await withTenant(this.db, { workspaceId, userId: null }, async (tx) => {
          for (const bill of bills) {
            const data = {
              dueDate: fromDateOnly(bill.dueDate),
              totalCents: centsToDb(bill.totalCents),
              minimumPaymentCents: nullableCents(bill.minimumPaymentCents),
              financeChargesCents: centsToDb(
                bill.financeCharges.reduce((sum, charge) => sum + charge.amountCents, 0),
              ),
              financeCharges: bill.financeCharges,
            };
            await tx.creditCardBill.upsert({
              where: {
                accountId_externalId: { accountId: account.id, externalId: bill.externalId },
              },
              create: { workspaceId, accountId: account.id, externalId: bill.externalId, ...data },
              update: data,
            });
          }
          await tx.account.update({ where: { id: account.id }, data: { billsSyncedAt: now } });
        });
        synced.push(account.id);
      } catch (error) {
        this.logger.warn(`Bills of account ${account.id} not synced: ${String(error)}`);
      }
    }
    return synced;
  }

  /**
   * New transactions are enriched and categorized; known ones get the fields the bank may still
   * change (amount, date, status, and the text some cards only fill in once the purchase is
   * processed), so a person's edits always survive a resync.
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
      select: {
        id: true,
        externalId: true,
        amountCents: true,
        date: true,
        status: true,
        descriptionRaw: true,
        description: true,
        merchantName: true,
        providerCategory: true,
        operationType: true,
        categoryId: true,
        categorySource: true,
        transferPairId: true,
      },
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
              amountCents: row.amountCents,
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
            operationType: row.operationType,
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
      const textChanged =
        current.descriptionRaw !== row.descriptionRaw ||
        current.merchantName !== row.merchantName ||
        current.providerCategory !== row.providerCategory;
      // Money that changed direction may no longer fit its category (an income category on money
      // out): the category is derived again, and a person's choice that no longer fits goes.
      const flipped = Math.sign(Number(current.amountCents)) !== Math.sign(row.amountCents);
      if (
        !textChanged &&
        current.amountCents === amount &&
        toDateOnly(current.date) === row.date &&
        current.status === row.status &&
        current.operationType === row.operationType
      ) {
        continue;
      }
      await tx.transaction.update({
        where: { id: current.id },
        data: {
          amountCents: amount,
          date: fromDateOnly(row.date),
          status: row.status,
          operationType: row.operationType,
          providerBillId: row.providerBillId,
          ...(textChanged || flipped ? refreshedText(current, row, accountId, context) : {}),
        },
      });
      changed += 1;
    }
    return fresh.length + changed;
  }

  /**
   * Some banks (Inter, C6) settle a PENDING transaction as a new POSTED one with another id, and
   * the PENDING row would count twice. A PENDING row is ignored (kept, never deleted) only when
   * the provider no longer returns it for a range it was just read for, and a POSTED row with
   * the same amount within a few days took its place. If it was paired as a transfer, both legs
   * are unpaired so the next matching pairs the POSTED row instead. Returns how many it ignored.
   */
  async ignoreStalePending(
    tx: Tx,
    accountId: string,
    transactions: readonly ProviderTransaction[],
    range: { from: DateOnly; to: DateOnly },
  ): Promise<number> {
    // An empty answer is more likely a provider hiccup than every pending row settling at once.
    if (transactions.length === 0) return 0;
    const returned = new Set(transactions.map((row) => row.externalId));
    const pending = await tx.transaction.findMany({
      where: {
        accountId,
        source: 'PROVIDER',
        status: 'PENDING',
        ignored: false,
        externalId: { not: null },
        date: { gte: fromDateOnly(range.from), lte: fromDateOnly(range.to) },
      },
      select: { id: true, externalId: true, date: true, amountCents: true, transferPairId: true },
    });
    const gone = pending.filter((row) => !returned.has(row.externalId ?? ''));
    const replaced = new Set<string>();
    let ignored = 0;
    for (const row of gone) {
      const date = toDateOnly(row.date);
      const replacement = await tx.transaction.findFirst({
        where: {
          accountId,
          id: { notIn: [row.id, ...replaced] },
          status: 'POSTED',
          ignored: false,
          amountCents: row.amountCents,
          date: {
            gte: fromDateOnly(addDays(date, -STALE_PENDING_DAYS)),
            lte: fromDateOnly(addDays(date, STALE_PENDING_DAYS)),
          },
        },
        select: { id: true },
      });
      if (!replacement) continue;
      replaced.add(replacement.id);
      await tx.transaction.update({ where: { id: row.id }, data: { ignored: true } });
      if (row.transferPairId) {
        await tx.transaction.updateMany({
          where: { transferPairId: row.transferPairId },
          data: { transferPairId: null },
        });
      }
      ignored += 1;
    }
    return ignored;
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

interface StoredText {
  descriptionRaw: string;
  description: string;
  categoryId: string | null;
  categorySource: Enrichment['categorySource'];
  transferPairId: string | null;
}

/**
 * New provider text for a known transaction. Cards like C6 first report a generic text
 * ("Compra a Vista sem Juros MasterCard") and the merchant only days later, so the description,
 * merchant key and category are derived again. A renamed description, a category someone picked
 * and a transfer pair's category stay.
 */
function refreshedText(
  current: StoredText,
  row: ProviderTransaction,
  accountId: string,
  context: CategorizationContext,
) {
  const enrichment = enrichTransaction(
    {
      accountId,
      descriptionRaw: row.descriptionRaw,
      amountCents: row.amountCents,
      merchantName: row.merchantName,
      providerCategory: row.providerCategory,
    },
    context,
  );
  const renamed = current.description !== cleanDescription(current.descriptionRaw);
  const kept = current.categoryId ? context.kindById?.get(current.categoryId) : undefined;
  // A person's choice stays, unless the money changed direction and it no longer fits.
  const misfit = kept !== undefined && !categoryFitsAmount(kept, row.amountCents);
  const recategorize =
    (current.categorySource !== 'USER' && current.transferPairId === null) ||
    (current.categorySource === 'USER' && misfit);
  return {
    descriptionRaw: row.descriptionRaw,
    merchantName: row.merchantName,
    providerCategory: row.providerCategory,
    merchantKey: enrichment.merchantKey,
    ...(renamed ? {} : { description: enrichment.description }),
    ...(recategorize
      ? {
          categoryId: enrichment.categoryId,
          categorySource: enrichment.categorySource,
          // The household's LLM saw the old text; give it one more go if nothing else matches.
          llmCategorizedAt: null,
        }
      : {}),
  };
}

function nullableCents(value: number | null): bigint | null {
  return value === null ? null : centsToDb(value);
}
