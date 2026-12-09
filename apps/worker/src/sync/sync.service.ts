import { type SyncTriggerName } from '@facilitu/contracts';
import {
  applyTransferMatching,
  lockTransferPairs,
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
  daysBetween,
  cardCreditKind,
  isBillPaymentOutflow,
  isTransferLikeOutflow,
  type CategorizationContext,
  categoryFitsAmount,
  cleanDescription,
  type DateOnly,
  foldText,
  fromDateOnly,
  isMeaningfulText,
  minCostMaxMatching,
  todayIn,
  toDateOnly,
} from '@facilitu/domain';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';
import {
  type ConnectionReader,
  type ConnectorCapabilities,
  ProviderError,
  type ProviderAccountRef,
  type ProviderTransaction,
  readsTransactions,
  type SyncRequest,
} from '../provider/connector.js';
import { ConnectorRegistry } from '../provider/connector-registry.js';
import { RealtimePublisher } from '../realtime/realtime.publisher.js';

export interface SyncOutcome {
  status: 'SUCCEEDED' | 'FAILED' | 'SKIPPED';
  /**
   * Set when data was written (a full success, or a run that refused some accounts' reads), so
   * the caller can queue the workspace's alerts.
   */
  workspaceId?: string;
  accountsUpserted: number;
  transactionsUpserted: number;
  errorCode?: string;
}

/** Days between a PENDING row and the POSTED row that replaced it. */
const STALE_PENDING_DAYS = 5;

/** A guard against a provider whose page tokens never end. */
const MAX_PAGES = 1000;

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
    @Inject(ConnectorRegistry) private readonly connectors: ConnectorRegistry,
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
      const { reader, capabilities } = this.connectors.reader(connection);
      const item = await reader.getItem();
      const providerAccounts = await reader.listAccounts();

      const today = todayIn();
      const historyDays = Math.min(
        this.config.SYNC_HISTORY_DAYS,
        capabilities.maxHistoryDays ?? Number.POSITIVE_INFINITY,
      );
      const from: DateOnly =
        connection.historySyncedAt && connection.lastSyncAt
          ? addDays(toDateOnly(connection.lastSyncAt), -this.config.SYNC_OVERLAP_DAYS)
          : addDays(today, -historyDays);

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
                ...balanceData(account.balance),
                creditLimitCents: nullableCents(account.creditLimitCents),
                availableCreditCents: nullableCents(account.availableCreditCents),
                closingDay: account.closingDay,
                dueDay: account.dueDay,
              },
              // Names and days the household edited are kept; balances follow the bank.
              // A missing balance keeps the stored one and its time.
              update: {
                ...balanceData(account.balance),
                creditLimitCents: nullableCents(account.creditLimitCents),
                availableCreditCents: nullableCents(account.availableCreditCents),
                number: account.number,
              },
            }),
          ),
        ),
      );

      let transactionsUpserted = 0;
      /** Accounts whose transaction read was refused as incomplete: nothing written for them. */
      const refused: string[] = [];
      for (const account of accounts) {
        if (readsTransactions(capabilities, account.type)) {
          const transactions = await readAllTransactions(
            reader,
            { externalId: account.externalId ?? '', type: account.type },
            { from, to: today },
          ).catch((error: unknown) => {
            if (!(error instanceof IncompleteReadError)) throw error;
            return null;
          });
          if (transactions) {
            transactionsUpserted += await withTenant(
              this.db,
              scope,
              async (tx) => {
                // Before any row lock: matching in another job takes this lock first too, so
                // taking it here first can never deadlock with it.
                await lockTransferPairs(tx, connection.workspaceId);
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
          } else {
            // The other accounts, bills and transfer matching still run; the run fails at the end.
            this.logger.warn(`Transactions of account ${account.id} refused: paging did not end`);
            refused.push(account.id);
          }
        }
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

      const billAccounts = await this.syncBills(
        reader,
        capabilities,
        connection.workspaceId,
        accounts,
      );

      await withTenant(
        this.db,
        scope,
        (tx) => applyTransferMatching(tx, connection.workspaceId, from, today),
        { timeout: WRITE_TIMEOUT_MS },
      );

      const now = new Date();
      const complete = refused.length === 0;
      const errorCode = complete ? undefined : IncompleteReadError.CODE;
      await withTenant(this.db, scope, async (tx) => {
        await tx.connection.update({
          where: { id: connectionId },
          data: {
            institutionName: item.institutionName,
            institutionImageUrl: item.institutionImageUrl,
            consentExpiresAt: item.consentExpiresAt,
            // An incomplete run does not move the window: the refused history is read again.
            ...(complete
              ? {
                  status: item.status,
                  statusDetail: item.statusDetail,
                  lastSyncAt: now,
                  historySyncedAt: connection.historySyncedAt ?? now,
                }
              : { status: 'ERROR' as const, statusDetail: errorCode }),
          },
        });
        await tx.syncRun.update({
          where: { id: run.id },
          data: {
            status: complete ? 'SUCCEEDED' : 'FAILED',
            finishedAt: now,
            accountsUpserted: accounts.length,
            transactionsUpserted,
            ...(complete ? {} : { errorCode }),
          },
        });
      });

      await this.realtime.publish(connection.workspaceId, 'sync:progress', {
        connectionId,
        ...(complete ? { status: 'finished', transactionsUpserted } : { status: 'failed' }),
      });
      await this.realtime.publish(connection.workspaceId, 'transactions:changed', {
        reason: 'sync',
      });
      for (const accountId of billAccounts) {
        await this.realtime.publish(connection.workspaceId, 'bill:updated', { accountId });
      }
      if (!complete) {
        this.logger.error(
          `Sync of connection ${connectionId} (${trigger}) incomplete: ${String(refused.length)} accounts refused`,
        );
        // Not retried by BullMQ: the reconcile job tries again, since lastSyncAt did not move.
        return {
          status: 'FAILED',
          workspaceId: connection.workspaceId,
          accountsUpserted: accounts.length,
          transactionsUpserted,
          errorCode,
        };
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
   * Provider bills of the connection's cards, at most once per the connector's refresh window
   * (Pluggy's Bills product allows 30 calls a month per institution, docs/architecture.md). A
   * failure here never fails the sync, since bills are also derived from transactions. Returns
   * the accounts whose bills were read.
   */
  private async syncBills(
    reader: ConnectionReader,
    capabilities: ConnectorCapabilities,
    workspaceId: string,
    accounts: readonly {
      id: string;
      type: string;
      externalId: string | null;
      billsSyncedAt: Date | null;
    }[],
    now = new Date(),
  ): Promise<string[]> {
    if (!capabilities.bills || !reader.listBills) return [];
    const threshold = now.getTime() - capabilities.bills.refreshHours * 3_600_000;
    const due = accounts.filter(
      (account) =>
        account.type === 'CREDIT_CARD' &&
        account.externalId &&
        (!account.billsSyncedAt || account.billsSyncedAt.getTime() < threshold),
    );
    const synced: string[] = [];
    for (const account of due) {
      try {
        const bills = await reader.listBills({
          externalId: account.externalId ?? '',
          type: 'CREDIT_CARD',
        });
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
              payments: bill.payments,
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
        providerId: true,
        replacedById: true,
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
            providerId: row.providerId,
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
        current.operationType === row.operationType &&
        current.providerId === row.providerId &&
        current.replacedById === null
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
          providerId: row.providerId,
          providerBillId: row.providerBillId,
          ...(textChanged || flipped ? refreshedText(current, row, accountId, context) : {}),
        },
      });
      if (current.replacedById !== null) {
        // A row the sync took for replaced came back: the bank still has it. Only the mark this
        // read saw is undone, so a person who hid the row meanwhile keeps it hidden.
        // Only a row the sync hid itself is shown again; a person's choice stays.
        await tx.transaction.updateMany({
          where: { id: current.id, replacedById: current.replacedById, hiddenBySync: true },
          data: { ignored: false, hiddenBySync: false, replacedById: null },
        });
      }
      changed += 1;
    }
    return fresh.length + changed;
  }

  /**
   * Some banks (Inter, C6) settle a PENDING transaction as a new POSTED one with another id, and
   * the PENDING row would count twice. A PENDING row is hidden (`ignored`, never deleted) only
   * when all of this holds:
   *
   * - the provider no longer returns it for a range it was just read for;
   * - a POSTED row of the same amount, a few days apart, that the provider returned in this same
   *   read, took its place, and shows it is the same money: both are bill payments or transfers
   *   (money out), both are card payments or both refunds (money in), or they carry the same
   *   merchant or description. Two unrelated purchases of the same amount never stand in for
   *   each other;
   * - nobody edited the PENDING row (notes, tags, a category or a spender picked by hand, a
   *   split), and no person showed it again after an earlier hide.
   *
   * `replacedById` records the replacement, unique per POSTED row, so one POSTED row replaces one
   * PENDING row across syncs; the row is restored if the provider returns it again. A paired
   * PENDING row hands its pair to the replacement in the same transaction. Runs under the
   * workspace's transfer-pair lock. Returns how many rows it hid.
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
        replacedById: null,
        isSplit: false,
        notes: null,
        spentById: null,
        taxDeductible: null,
        tags: { isEmpty: true },
        OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
        externalId: { not: null },
        date: { gte: fromDateOnly(range.from), lte: fromDateOnly(range.to) },
      },
      select: {
        id: true,
        workspaceId: true,
        externalId: true,
        providerId: true,
        description: true,
        date: true,
        amountCents: true,
        transferPairId: true,
        categoryId: true,
        categorySource: true,
        descriptionRaw: true,
        merchantKey: true,
        providerCategory: true,
        operationType: true,
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    // A renamed row is a person's edit too.
    const gone = pending.filter(
      (row) =>
        !returned.has(row.externalId ?? '') &&
        row.description === cleanDescription(row.descriptionRaw),
    );
    if (gone.length === 0) return 0;
    // Callers hold the workspace's transfer-pair lock already (taken before any row lock);
    // taking it again in the same transaction is a no-op that keeps direct calls safe.
    await lockTransferPairs(tx, gone[0]?.workspaceId ?? '');
    // Every possible replacement at once: POSTED provider rows of this read, not yet taken.
    const dates = gone.map((row) => toDateOnly(row.date)).sort();
    const candidates = await tx.transaction.findMany({
      where: {
        accountId,
        source: 'PROVIDER',
        externalId: { in: [...returned] },
        parentId: null,
        status: 'POSTED',
        ignored: false,
        amountCents: { in: [...new Set(gone.map((row) => row.amountCents))] },
        date: {
          gte: fromDateOnly(addDays(dates[0] ?? range.from, -STALE_PENDING_DAYS)),
          lte: fromDateOnly(addDays(dates.at(-1) ?? range.to, STALE_PENDING_DAYS)),
        },
      },
      select: {
        id: true,
        date: true,
        amountCents: true,
        transferPairId: true,
        providerId: true,
        descriptionRaw: true,
        merchantKey: true,
        providerCategory: true,
        operationType: true,
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    });
    const taken = new Set(
      (
        await tx.transaction.findMany({
          where: { replacedById: { in: candidates.map((candidate) => candidate.id) } },
          select: { replacedById: true },
        })
      ).map((row) => row.replacedById),
    );
    const sameMoney = (
      row: (typeof gone)[number],
      candidate: (typeof candidates)[number],
    ): boolean => {
      // The institution's own id settles it either way.
      if (row.providerId && candidate.providerId) return row.providerId === candidate.providerId;
      if (row.amountCents > 0n) {
        const kind = cardCreditKind(row);
        const other = cardCreditKind(candidate);
        if (kind !== 'UNKNOWN' && kind === other) return true;
        if (kind !== 'UNKNOWN' && other !== 'UNKNOWN') return false;
      } else {
        if (isBillPaymentOutflow(row) && isBillPaymentOutflow(candidate)) return true;
        // A transfer only when both are tagged as one; no category says nothing.
        const transfer = (each: typeof row | typeof candidate) =>
          Boolean(each.providerCategory) && isTransferLikeOutflow(each);
        if (transfer(row) && transfer(candidate)) return true;
      }
      // Anything else (purchases, unknown rows): the same merchant or the same text.
      if (row.merchantKey && row.merchantKey === candidate.merchantKey) return true;
      // A missing description ("-") says nothing.
      if (!isMeaningfulText(row.descriptionRaw)) return false;
      return foldText(row.descriptionRaw) === foldText(candidate.descriptionRaw);
    };
    const free = candidates.filter((candidate) => !taken.has(candidate.id));
    const near = (row: (typeof gone)[number], candidate: (typeof candidates)[number]) =>
      Math.abs(daysBetween(toDateOnly(row.date), toDateOnly(candidate.date))) <= STALE_PENDING_DAYS;
    // 1. The institution's own id first, and exclusively: the restated row is that one, even
    //    when another look-alike is nearer.
    const replacements = minCostMaxMatching(
      gone.flatMap((row) =>
        free
          .filter(
            (candidate) =>
              row.providerId !== null &&
              candidate.providerId === row.providerId &&
              candidate.amountCents === row.amountCents &&
              near(row, candidate),
          )
          .map((candidate) => ({ left: row.id, right: candidate.id, cost: 0 })),
      ),
    );
    // 2. The rest on the other evidence, among the rows and candidates left.
    const usedCandidates = new Set(replacements.values());
    const fallback = minCostMaxMatching(
      gone
        .filter((row) => !replacements.has(row.id))
        .flatMap((row) =>
          free
            .filter(
              (candidate) =>
                !usedCandidates.has(candidate.id) &&
                candidate.amountCents === row.amountCents &&
                near(row, candidate) &&
                sameMoney(row, candidate),
            )
            .map((candidate) => ({
              left: row.id,
              right: candidate.id,
              cost: Math.abs(daysBetween(toDateOnly(row.date), toDateOnly(candidate.date))),
            })),
        ),
    );
    for (const [rowId, candidateId] of fallback) replacements.set(rowId, candidateId);
    let hidden = 0;
    for (const [rowId, replacementId] of replacements) {
      const row = gone.find((each) => each.id === rowId);
      const replacement = candidates.find((each) => each.id === replacementId);
      if (!row || !replacement) continue;
      // Conditional: a person who hid, showed or edited the row since it was read keeps it.
      const { count } = await tx.transaction.updateMany({
        where: {
          id: row.id,
          ignored: false,
          replacedById: null,
          status: 'PENDING',
          isSplit: false,
          notes: null,
          spentById: null,
          taxDeductible: null,
          tags: { isEmpty: true },
          description: row.description,
          OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
        },
        data: {
          ignored: true,
          hiddenBySync: true,
          replacedById: replacement.id,
          transferPairId: null,
        },
      });
      if (count === 0) continue;
      hidden += 1;
      if (!row.transferPairId) continue;
      // The payment keeps its identity: its other leg now pairs with the replacement, unless the
      // replacement has a pair of its own by now; then the other leg is free to match again.
      const { count: moved } = await tx.transaction.updateMany({
        where: { id: replacement.id, transferPairId: null },
        data: { transferPairId: row.transferPairId },
      });
      if (moved === 0) {
        await tx.transaction.updateMany({
          where: { transferPairId: row.transferPairId },
          data: { transferPairId: null },
        });
        continue;
      }
      // Conditional in the same statement: a category a person picks meanwhile stays.
      await tx.transaction.updateMany({
        where: {
          id: replacement.id,
          OR: [{ categorySource: null }, { categorySource: { not: 'USER' } }],
        },
        data: { categoryId: row.categoryId, categorySource: row.categorySource },
      });
    }
    return hidden;
  }

  /**
   * Removes transactions the provider deleted (webhook `transactions/deleted`). A deleted row's
   * transfer partner is released first, so it can pair again (with the row the provider creates
   * in its place) instead of keeping a pair with one leg.
   */
  async deleteTransactions(connectionId: string, externalIds: readonly string[]): Promise<number> {
    const connection = await this.db.connection.findUnique({ where: { id: connectionId } });
    if (!connection || externalIds.length === 0) return 0;
    const deleted = await withTenant(
      this.db,
      { workspaceId: connection.workspaceId, userId: null },
      async (tx) => {
        // Lock before reading the pairs: a matcher pairing one of these rows right now commits
        // first, and its pair is then seen and released here.
        await lockTransferPairs(tx, connection.workspaceId);
        const where = { account: { connectionId }, externalId: { in: [...externalIds] } };
        const rows = await tx.transaction.findMany({ where, select: { transferPairId: true } });
        const pairIds = rows.flatMap((row) => (row.transferPairId ? [row.transferPairId] : []));
        if (pairIds.length > 0) {
          await tx.transaction.updateMany({
            where: { transferPairId: { in: pairIds } },
            data: { transferPairId: null },
          });
        }
        return tx.transaction.deleteMany({ where });
      },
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

/** A transactions read whose paging did not end: refused, never written as complete. */
class IncompleteReadError extends ProviderError {
  static readonly CODE = 'PROVIDER_UNAVAILABLE';

  constructor(message: string) {
    super(IncompleteReadError.CODE, false, message);
    this.name = 'IncompleteReadError';
  }
}

/** Every page of one transactions read, kept in memory so the write stays one transaction. */
async function readAllTransactions(
  reader: ConnectionReader,
  account: ProviderAccountRef,
  window: Pick<SyncRequest, 'from' | 'to'>,
): Promise<ProviderTransaction[]> {
  const transactions: ProviderTransaction[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await reader.listTransactions(account, { ...window, pageToken });
    transactions.push(...result.items);
    if (!result.nextPageToken) return transactions;
    // A cursor that does not advance would re-read the same page until the limit.
    if (result.nextPageToken === pageToken) break;
    pageToken = result.nextPageToken;
  }
  // A partial read is never written as if it were complete. Not retryable: a retry would re-read
  // the same history against the provider's limits; the daily reconcile tries again.
  throw new IncompleteReadError('Transaction paging did not end');
}

/** Balance columns from a reported balance; nothing when the provider reported none. */
function balanceData(balance: { cents: number; observedAt: Date } | null) {
  return balance
    ? { balanceCents: centsToDb(balance.cents), balanceUpdatedAt: balance.observedAt }
    : {};
}

function nullableCents(value: number | null): bigint | null {
  return value === null ? null : centsToDb(value);
}
