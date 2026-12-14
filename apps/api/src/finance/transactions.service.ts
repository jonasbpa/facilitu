import type {
  BulkUpdateTransactionsRequest,
  CreateTransactionRequest,
  SplitTransactionRequest,
  Transaction,
  TransactionPage,
  transactionQuerySchema,
  UpdateTransactionRequest,
} from '@facilitu/contracts';
import {
  centsFromDb,
  type CategorySource,
  centsToDb,
  enrichTransaction,
  loadCardStates,
  loadCategorizationContext,
  lockTransferPairs,
  type Prisma,
  type Tx,
} from '@facilitu/db';
import {
  type CategoryKind,
  categoryFitsAmount,
  fromDateOnly,
  merchantKeyOf,
  todayIn,
  toDateOnly,
  validateSplit,
} from '@facilitu/domain';
import { Injectable } from '@nestjs/common';
import type { z } from 'zod';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { InsightsQueue } from './insights-queue.service.js';
import { scopeOf, toTransaction } from './serializers.js';

/** What `recategorize` replaced, enough to put it back. */
export interface CategoryChange {
  categoryId: string;
  rows: {
    id: string;
    categoryId: string | null;
    categorySource: CategorySource | null;
    llmCategorizedAt: string | null;
  }[];
  memory: { merchantKey: string; categoryId: string | null }[];
}

const priorSelect = {
  id: true,
  amountCents: true,
  merchantKey: true,
  categoryId: true,
  categorySource: true,
  llmCategorizedAt: true,
} as const;

export type TransactionFilters = Omit<z.output<typeof transactionQuerySchema>, 'cursor' | 'limit'>;

/** Most rows one export returns. */
export const EXPORT_LIMIT = 20_000;

interface Cursor {
  date: string;
  id: string;
}

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(`${cursor.date}|${cursor.id}`).toString('base64url');
}

export function decodeCursor(value: string): Cursor | null {
  const [date, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  return date && id && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date, id } : null;
}

/**
 * Filters shared by the list, the totals and the export. Split originals are replaced by their
 * parts; transfers between own accounts and ignored rows are hidden unless asked for.
 */
export function transactionWhere(
  workspaceId: string,
  filters: TransactionFilters,
): Prisma.TransactionWhereInput {
  const and: Prisma.TransactionWhereInput[] = [{ workspaceId, isSplit: false }];
  if (filters.from || filters.to) {
    and.push({
      date: {
        ...(filters.from ? { gte: fromDateOnly(filters.from) } : {}),
        ...(filters.to ? { lte: fromDateOnly(filters.to) } : {}),
      },
    });
  }
  if (filters.accountId) and.push({ accountId: { in: filters.accountId } });
  if (filters.categoryId) {
    const ids = filters.categoryId.filter((id) => id !== 'none');
    const or: Prisma.TransactionWhereInput[] = [];
    if (ids.length > 0) or.push({ categoryId: { in: ids } });
    if (ids.length < filters.categoryId.length) or.push({ categoryId: null });
    and.push({ OR: or });
  }
  if (filters.spentById) {
    // Nobody set means the account owner spent it.
    and.push({
      OR: [
        { spentById: filters.spentById },
        { spentById: null, account: { ownerId: filters.spentById } },
      ],
    });
  }
  if (filters.tag) and.push({ tags: { has: filters.tag } });
  if (filters.q) {
    const contains = { contains: filters.q, mode: 'insensitive' as const };
    and.push({
      OR: [
        { description: contains },
        { descriptionRaw: contains },
        { merchantName: contains },
        { notes: contains },
      ],
    });
  }
  if (filters.direction) {
    and.push({ amountCents: filters.direction === 'in' ? { gt: 0 } : { lt: 0 } });
  }
  if (!filters.includeIgnored) and.push({ ignored: false });
  if (!filters.includeTransfers) and.push({ transferPairId: null });
  return { AND: and };
}

@Injectable()
export class TransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: RealtimeService,
    private readonly insights: InsightsQueue,
  ) {}

  async list(
    auth: AuthContext,
    filters: TransactionFilters,
    cursorValue: string | undefined,
    limit: number,
  ): Promise<TransactionPage> {
    const scope = scopeOf(auth);
    const where = transactionWhere(scope.workspaceId, filters);
    const cursor = cursorValue ? decodeCursor(cursorValue) : null;
    if (cursorValue && !cursor) throw new ApiException('BAD_REQUEST');
    const page: Prisma.TransactionWhereInput = cursor
      ? {
          AND: [
            where,
            {
              OR: [
                { date: { lt: fromDateOnly(cursor.date) } },
                { date: fromDateOnly(cursor.date), id: { lt: cursor.id } },
              ],
            },
          ],
        }
      : where;
    // Totals follow the dashboard's rule (flowWhere): no ignored rows, no transfers between own
    // accounts and no transfer-kind categories (card payments, investments), whatever the list
    // shows.
    const totalsWhere: Prisma.TransactionWhereInput = {
      AND: [
        where,
        { ignored: false, transferPairId: null },
        { OR: [{ categoryId: null }, { category: { kind: { not: 'TRANSFER' } } }] },
      ],
    };

    const [rows, inflow, outflow, count] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.transaction.findMany({
          where: page,
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          take: limit + 1,
        }),
        tx.transaction.aggregate({
          where: { AND: [totalsWhere, { amountCents: { gt: 0 } }] },
          _sum: { amountCents: true },
        }),
        tx.transaction.aggregate({
          where: { AND: [totalsWhere, { amountCents: { lt: 0 } }] },
          _sum: { amountCents: true },
        }),
        tx.transaction.count({ where }),
      ]),
    );
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items: items.map(toTransaction),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ date: toDateOnly(last.date), id: last.id })
          : null,
      totals: {
        inCents: centsFromDb(inflow._sum.amountCents ?? 0n),
        outCents: centsFromDb(outflow._sum.amountCents ?? 0n),
        count,
      },
    };
  }

  /** Rows for the CSV export, newest first. */
  async exportRows(auth: AuthContext, filters: TransactionFilters) {
    const scope = scopeOf(auth);
    return this.prisma.tenant(scope, (tx) =>
      tx.transaction.findMany({
        where: transactionWhere(scope.workspaceId, filters),
        include: {
          account: { select: { name: true, ownerId: true } },
          category: true,
          spentBy: { select: { name: true } },
        },
        orderBy: [{ date: 'desc' }, { id: 'desc' }],
        take: EXPORT_LIMIT,
      }),
    );
  }

  async update(
    auth: AuthContext,
    transactionId: string,
    input: UpdateTransactionRequest,
  ): Promise<Transaction> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const current = await this.find(tx, scope.workspaceId, transactionId);
      const chosen = input.categoryId
        ? await this.assertCategory(tx, scope.workspaceId, input.categoryId)
        : null;
      if (input.spentById) await this.assertMember(scope.workspaceId, input.spentById);
      const movesMoney =
        (input.accountId !== undefined && input.accountId !== current.accountId) ||
        (input.date !== undefined && input.date !== toDateOnly(current.date)) ||
        (input.amountCents !== undefined && input.amountCents !== centsFromDb(current.amountCents));
      if (movesMoney) {
        if (current.source === 'PROVIDER' || current.parentId || current.isSplit) {
          throw new ApiException('NOT_EDITABLE');
        }
        if (input.accountId !== undefined && input.accountId !== current.accountId) {
          await this.assertManualAccount(tx, scope.workspaceId, input.accountId);
        }
      }
      const categoryChanged =
        input.categoryId !== undefined && input.categoryId !== current.categoryId;
      // A member confirms the automatic category the row already has (a refund that nets against
      // it, ADR 0017): from now on it is their choice, like one they picked.
      const categoryConfirmed =
        !categoryChanged &&
        input.confirmCategory === true &&
        current.categoryId !== null &&
        current.categorySource !== 'USER';
      // The type rule holds for what this edit changes: a new category, or money that changes
      // direction. A row that already breaks it (from before the rule) still takes other edits,
      // since the forms send its category back unchanged.
      const amountBefore = centsFromDb(current.amountCents);
      const amountAfter =
        movesMoney && input.amountCents !== undefined ? input.amountCents : amountBefore;
      const flipped = Math.sign(amountAfter) !== Math.sign(amountBefore);
      // Confirming a category makes it the member's choice, so it must fit like a new one.
      if (categoryChanged || flipped || categoryConfirmed) {
        const categoryAfter = categoryChanged
          ? chosen
          : current.categoryId
            ? await tx.category.findFirst({ where: { id: current.categoryId } })
            : null;
        if (categoryAfter && !categoryFitsAmount(categoryAfter.kind, amountAfter)) {
          throw new ApiException('CATEGORY_KIND_MISMATCH');
        }
      }
      if (categoryConfirmed) {
        // Only the category the member saw: a rule may have replaced it since it was read.
        const confirmed = await tx.transaction.updateMany({
          where: {
            id: current.id,
            workspaceId: scope.workspaceId,
            categoryId: current.categoryId,
            categorySource: current.categorySource,
          },
          data: { categorySource: 'USER' },
        });
        if (confirmed.count === 0) throw new ApiException('CONFLICT');
      }
      const updated = await tx.transaction.update({
        where: { id: current.id },
        data: {
          ...(movesMoney
            ? {
                ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
                ...(input.date !== undefined ? { date: fromDateOnly(input.date) } : {}),
                ...(input.amountCents !== undefined
                  ? { amountCents: centsToDb(input.amountCents) }
                  : {}),
              }
            : {}),
          ...(categoryChanged
            ? {
                categoryId: input.categoryId ?? null,
                categorySource: input.categoryId ? 'USER' : null,
              }
            : {}),
          ...(input.description !== undefined ? { description: input.description } : {}),
          ...(input.notes !== undefined ? { notes: input.notes || null } : {}),
          ...(input.tags !== undefined ? { tags: normalizeTags(input.tags) } : {}),
          ...(input.ignored !== undefined ? ignoredChange(input.ignored) : {}),
          ...(input.taxDeductible !== undefined ? { taxDeductible: input.taxDeductible } : {}),
          ...(input.spentById !== undefined ? { spentById: input.spentById } : {}),
        },
      });
      if (categoryChanged) {
        await this.categorizeSiblingInstallments(
          tx,
          scope.workspaceId,
          [current.id],
          input.categoryId ?? null,
        );
      }
      if (categoryChanged && input.categoryId && input.rememberMerchant !== false) {
        await this.remember(tx, scope.workspaceId, [current.merchantKey], input.categoryId);
      }
      return updated;
    });
    this.changed(scope.workspaceId);
    return toTransaction(row);
  }

  async bulkUpdate(auth: AuthContext, input: BulkUpdateTransactionsRequest): Promise<number> {
    const scope = scopeOf(auth);
    const { patch } = input;
    const updated = await this.prisma.tenant(
      scope,
      async (tx) => {
        const rows = await tx.transaction.findMany({
          where: { workspaceId: scope.workspaceId, id: { in: input.ids } },
          select: { id: true, tags: true, merchantKey: true, amountCents: true },
        });
        if (rows.length === 0) return 0;
        if (patch.categoryId) {
          const category = await this.assertCategory(tx, scope.workspaceId, patch.categoryId);
          // All or nothing: one row the category does not fit refuses the whole edit.
          for (const row of rows) assertFits(category.kind, centsFromDb(row.amountCents));
        }
        if (patch.spentById) await this.assertMember(scope.workspaceId, patch.spentById);
        const ids = rows.map((row) => row.id);
        await tx.transaction.updateMany({
          where: { id: { in: ids } },
          data: {
            ...(patch.categoryId !== undefined
              ? {
                  categoryId: patch.categoryId,
                  categorySource: patch.categoryId ? 'USER' : null,
                }
              : {}),
            ...(patch.ignored !== undefined ? ignoredChange(patch.ignored) : {}),
            ...(patch.taxDeductible !== undefined ? { taxDeductible: patch.taxDeductible } : {}),
            ...(patch.spentById !== undefined ? { spentById: patch.spentById } : {}),
          },
        });
        if (patch.categoryId !== undefined) {
          await this.categorizeSiblingInstallments(tx, scope.workspaceId, ids, patch.categoryId);
        }
        if (patch.addTags && patch.addTags.length > 0) {
          for (const row of rows) {
            await tx.transaction.update({
              where: { id: row.id },
              data: { tags: normalizeTags([...row.tags, ...patch.addTags]) },
            });
          }
        }
        if (patch.categoryId) {
          await this.remember(
            tx,
            scope.workspaceId,
            rows.map((row) => row.merchantKey),
            patch.categoryId,
          );
        }
        return rows.length;
      },
      { timeout: 60_000 },
    );
    if (updated > 0) this.changed(scope.workspaceId);
    return updated;
  }

  /**
   * Sets one category on transactions the way the bulk edit does (installment siblings follow,
   * and optionally merchant memory), and returns what it replaced so it can be put back. Refuses
   * with ASSISTANT_ACTION_STALE when a row is gone or its category is not the expected one.
   */
  async recategorize(
    auth: AuthContext,
    input: {
      ids: readonly string[];
      categoryId: string;
      rememberMerchant: boolean;
      expected: ReadonlyMap<string, string | null>;
    },
  ): Promise<CategoryChange> {
    const scope = scopeOf(auth);
    const change = await this.prisma.tenant(
      scope,
      async (tx) => {
        const category = await this.assertCategory(tx, scope.workspaceId, input.categoryId);
        const rows = await tx.transaction.findMany({
          where: { workspaceId: scope.workspaceId, id: { in: [...input.ids] } },
          select: priorSelect,
        });
        if (
          rows.length !== input.ids.length ||
          rows.some((row) => input.expected.get(row.id) !== row.categoryId)
        ) {
          throw new ApiException('ASSISTANT_ACTION_STALE');
        }
        for (const row of rows) assertFits(category.kind, centsFromDb(row.amountCents));
        const ids = rows.map((row) => row.id);
        const siblings = await this.siblingInstallmentIds(tx, scope.workspaceId, ids);
        const siblingRows = await tx.transaction.findMany({
          where: { workspaceId: scope.workspaceId, id: { in: siblings } },
          select: priorSelect,
        });
        const touched = [...rows, ...siblingRows];
        await tx.transaction.updateMany({
          where: { workspaceId: scope.workspaceId, id: { in: touched.map((row) => row.id) } },
          data: { categoryId: category.id, categorySource: 'USER' },
        });
        const memory: CategoryChange['memory'] = [];
        if (input.rememberMerchant) {
          const keys = [
            ...new Set(rows.flatMap((row) => (row.merchantKey ? [row.merchantKey] : []))),
          ];
          const known = await tx.merchantMemory.findMany({
            where: { workspaceId: scope.workspaceId, merchantKey: { in: keys } },
          });
          for (const merchantKey of keys) {
            memory.push({
              merchantKey,
              categoryId: known.find((row) => row.merchantKey === merchantKey)?.categoryId ?? null,
            });
          }
          await this.remember(tx, scope.workspaceId, keys, category.id);
        }
        return {
          categoryId: category.id,
          rows: touched.map((row) => ({
            id: row.id,
            categoryId: row.categoryId,
            categorySource: row.categorySource,
            llmCategorizedAt: row.llmCategorizedAt?.toISOString() ?? null,
          })),
          memory,
        };
      },
      { timeout: 60_000 },
    );
    this.changed(scope.workspaceId);
    return change;
  }

  /** How many other installments of the same purchases a category change would also touch. */
  async siblingCount(auth: AuthContext, ids: readonly string[]): Promise<number> {
    const scope = scopeOf(auth);
    const siblings = await this.prisma.tenant(scope, (tx) =>
      this.siblingInstallmentIds(tx, scope.workspaceId, ids),
    );
    return siblings.length;
  }

  /**
   * Puts back what `recategorize` replaced, on the rows and merchants still as it left them.
   * Returns how many transactions went back.
   */
  async restoreCategories(auth: AuthContext, change: CategoryChange): Promise<number> {
    const scope = scopeOf(auth);
    const restored = await this.prisma.tenant(
      scope,
      async (tx) => {
        const still = await tx.transaction.findMany({
          where: {
            workspaceId: scope.workspaceId,
            id: { in: change.rows.map((row) => row.id) },
            categoryId: change.categoryId,
            categorySource: 'USER',
          },
          select: { id: true },
        });
        const ids = new Set(still.map((row) => row.id));
        for (const row of change.rows) {
          if (!ids.has(row.id)) continue;
          await tx.transaction.update({
            where: { id: row.id },
            data: {
              categoryId: row.categoryId,
              categorySource: row.categorySource,
              llmCategorizedAt: row.llmCategorizedAt ? new Date(row.llmCategorizedAt) : null,
            },
          });
        }
        for (const entry of change.memory) {
          const where = {
            workspaceId: scope.workspaceId,
            merchantKey: entry.merchantKey,
            categoryId: change.categoryId,
          };
          if (entry.categoryId) {
            await tx.merchantMemory.updateMany({ where, data: { categoryId: entry.categoryId } });
          } else {
            await tx.merchantMemory.deleteMany({ where });
          }
        }
        return ids.size;
      },
      { timeout: 60_000 },
    );
    if (restored > 0) this.changed(scope.workspaceId);
    return restored;
  }

  /** Replaces a transaction by parts that add up to it; the original leaves every total. */
  async split(
    auth: AuthContext,
    transactionId: string,
    input: SplitTransactionRequest,
  ): Promise<Transaction[]> {
    const scope = scopeOf(auth);
    const parts = await this.prisma.tenant(scope, async (tx) => {
      const parent = await this.find(tx, scope.workspaceId, transactionId);
      if (parent.isSplit || parent.parentId) throw new ApiException('INVALID_SPLIT');
      const total = centsFromDb(parent.amountCents);
      const problem = validateSplit(
        total,
        input.parts.map((part) => part.amountCents),
      );
      if (problem) throw new ApiException('INVALID_SPLIT', { reason: problem });
      for (const part of input.parts) {
        if (part.categoryId) {
          const category = await this.assertCategory(tx, scope.workspaceId, part.categoryId);
          assertFits(category.kind, part.amountCents);
        }
      }
      // Still unsplit when written: a split that ran at the same time and committed first wins.
      const marked = await tx.transaction.updateMany({
        where: { id: parent.id, workspaceId: scope.workspaceId, isSplit: false },
        data: { isSplit: true },
      });
      if (marked.count === 0) throw new ApiException('CONFLICT');
      const created: Prisma.TransactionGetPayload<object>[] = [];
      for (const part of input.parts) {
        created.push(
          await tx.transaction.create({
            data: {
              workspaceId: parent.workspaceId,
              accountId: parent.accountId,
              source: parent.source,
              parentId: parent.id,
              date: parent.date,
              amountCents: centsToDb(part.amountCents),
              status: parent.status,
              descriptionRaw: parent.descriptionRaw,
              descriptionClean: parent.descriptionClean,
              descriptionIsFallback: parent.descriptionIsFallback,
              // What the bank says the row is (a refund, a bill payment) holds for every part.
              // Not providerId: parts sharing it with other amounts would contest each other.
              providerCategory: parent.providerCategory,
              operationType: parent.operationType,
              // A row the member left out of the totals stays out in every part.
              ignored: parent.ignored,
              description: part.description ?? parent.description,
              merchantName: parent.merchantName,
              merchantKey: parent.merchantKey,
              categoryId: part.categoryId ?? null,
              categorySource: part.categoryId ? 'USER' : null,
              spentById: parent.spentById,
              tags: parent.tags,
              taxDeductible: parent.taxDeductible,
            },
          }),
        );
      }
      return created;
    });
    this.changed(scope.workspaceId);
    return parts.map(toTransaction);
  }

  /** Undoes a split: the parts go away and the original counts again. */
  async unsplit(auth: AuthContext, transactionId: string): Promise<Transaction> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const parent = await this.find(tx, scope.workspaceId, transactionId);
      if (!parent.isSplit) throw new ApiException('INVALID_SPLIT');
      await tx.transaction.deleteMany({ where: { parentId: parent.id } });
      return tx.transaction.update({ where: { id: parent.id }, data: { isSplit: false } });
    });
    this.changed(scope.workspaceId);
    return toTransaction(row);
  }

  /** Separates two legs that were wrongly paired as a transfer. */
  async unlinkTransfer(auth: AuthContext, transactionId: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, async (tx) => {
      // Lock before reading the pair, so a matcher that is pairing this row commits first.
      await lockTransferPairs(tx, scope.workspaceId);
      const row = await this.find(tx, scope.workspaceId, transactionId);
      if (!row.transferPairId) return;
      const legs = { workspaceId: scope.workspaceId, transferPairId: row.transferPairId };
      // Categories the pairing assigned go too; a person's choice stays.
      await tx.transaction.updateMany({
        where: {
          ...legs,
          categorySource: 'RULE',
          category: { key: { in: ['transfer', 'card_payment'] } },
        },
        data: { categoryId: null, categorySource: null },
      });
      await tx.transaction.updateMany({ where: legs, data: { transferPairId: null } });
    });
    this.changed(scope.workspaceId);
  }

  /** A transaction typed by hand, on an account without a bank connection. */
  async create(auth: AuthContext, input: CreateTransactionRequest): Promise<Transaction> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const account = await this.assertManualAccount(tx, scope.workspaceId, input.accountId);
      if (input.categoryId) {
        const category = await this.assertCategory(tx, scope.workspaceId, input.categoryId);
        assertFits(category.kind, input.amountCents);
      }
      if (input.spentById) await this.assertMember(scope.workspaceId, input.spentById);
      const enrichment = input.categoryId
        ? null
        : enrichTransaction(
            {
              accountId: account.id,
              descriptionRaw: input.description,
              amountCents: input.amountCents,
            },
            await loadCategorizationContext(tx, scope.workspaceId),
          );
      return tx.transaction.create({
        data: {
          workspaceId: scope.workspaceId,
          accountId: account.id,
          source: 'MANUAL',
          date: fromDateOnly(input.date),
          amountCents: centsToDb(input.amountCents),
          descriptionRaw: input.description,
          description: input.description,
          merchantKey: enrichment?.merchantKey ?? merchantKeyOf(input.description),
          categoryId: input.categoryId ?? enrichment?.categoryId ?? null,
          categorySource: input.categoryId ? 'USER' : (enrichment?.categorySource ?? null),
          notes: input.notes || null,
          tags: normalizeTags(input.tags ?? []),
          ignored: input.ignored ?? false,
          taxDeductible: input.taxDeductible ?? null,
          spentById: input.spentById === undefined ? auth.userId : input.spentById,
        },
      });
    });
    this.changed(scope.workspaceId);
    return toTransaction(row);
  }

  /** Only typed or imported rows can be deleted; bank rows would come back on the next sync. */
  async remove(auth: AuthContext, transactionId: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, async (tx) => {
      const row = await this.find(tx, scope.workspaceId, transactionId);
      if (row.source === 'PROVIDER' || row.parentId) throw new ApiException('NOT_EDITABLE');
      await tx.transaction.delete({ where: { id: row.id } });
    });
    this.changed(scope.workspaceId);
  }

  private changed(workspaceId: string): void {
    this.realtime.emit(workspaceId, 'transactions:changed', { reason: 'edit' });
    this.insights.evaluateAlerts(workspaceId);
  }

  private async find(tx: Tx, workspaceId: string, id: string) {
    const row = await tx.transaction.findFirst({ where: { id, workspaceId } });
    if (!row) throw new ApiException('NOT_FOUND');
    return row;
  }

  /** Typed rows go only to manual accounts: bank rows come from the sync. */
  private async assertManualAccount(tx: Tx, workspaceId: string, accountId: string) {
    const account = await tx.account.findFirst({ where: { id: accountId, workspaceId } });
    if (!account) throw new ApiException('NOT_FOUND', { resource: 'account' });
    if (account.source === 'PROVIDER') throw new ApiException('NOT_EDITABLE');
    return account;
  }

  private async assertCategory(tx: Tx, workspaceId: string, categoryId: string) {
    const category = await tx.category.findFirst({ where: { id: categoryId, workspaceId } });
    if (!category) throw new ApiException('NOT_FOUND', { resource: 'category' });
    return category;
  }

  /** "Who spent it" must be someone in the household. */
  private async assertMember(workspaceId: string, userId: string): Promise<void> {
    const membership = await this.prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) throw new ApiException('NOT_FOUND', { resource: 'member' });
  }

  /** Merchant memory: the next transactions from these merchants get this category. */
  /**
   * A category set on one installment goes to every installment of the same purchase: they are
   * one expense spread over bills. Purchases come from the same grouping the cards page uses.
   */
  private async categorizeSiblingInstallments(
    tx: Tx,
    workspaceId: string,
    ids: readonly string[],
    categoryId: string | null,
  ): Promise<void> {
    const siblings = await this.siblingInstallmentIds(tx, workspaceId, ids);
    if (siblings.length === 0) return;
    await tx.transaction.updateMany({
      where: { workspaceId, id: { in: siblings } },
      data: { categoryId, categorySource: categoryId ? 'USER' : null },
    });
  }

  /** The other installments of the same purchases, from the grouping the cards page uses. */
  private async siblingInstallmentIds(
    tx: Tx,
    workspaceId: string,
    ids: readonly string[],
  ): Promise<string[]> {
    const rows = await tx.transaction.findMany({
      where: { workspaceId, id: { in: [...ids] }, account: { type: 'CREDIT_CARD' } },
      select: { accountId: true },
    });
    if (rows.length === 0) return [];
    const accountIds = [...new Set(rows.map((row) => row.accountId))];
    const { states } = await loadCardStates(tx, workspaceId, todayIn(), accountIds);
    const chosen = new Set(ids);
    return [
      ...new Set(
        states
          .flatMap((state) => state.plans)
          .filter((plan) => plan.transactionIds.some((id) => chosen.has(id)))
          .flatMap((plan) => plan.transactionIds)
          .filter((id) => !chosen.has(id)),
      ),
    ];
  }

  private async remember(
    tx: Tx,
    workspaceId: string,
    merchantKeys: readonly (string | null)[],
    categoryId: string,
  ): Promise<void> {
    for (const merchantKey of new Set(merchantKeys)) {
      if (!merchantKey) continue;
      await tx.merchantMemory.upsert({
        where: { workspaceId_merchantKey: { workspaceId, merchantKey } },
        create: { workspaceId, merchantKey, categoryId },
        update: { categoryId },
      });
    }
  }
}

/** The category type rule (`categoryFitsAmount`): money out never takes an income category. */
function assertFits(kind: CategoryKind, amountCents: number): void {
  if (!categoryFitsAmount(kind, amountCents)) throw new ApiException('CATEGORY_KIND_MISMATCH');
}

function normalizeTags(tags: readonly string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))].slice(0, 20);
}

/**
 * A person hiding or showing a row: their choice from now on, so the sync never shows it again
 * on its own. The replacement mark stays, so the POSTED row it points to replaces no other row
 * and a row shown again is never hidden a second time.
 */
function ignoredChange(ignored: boolean) {
  return { ignored, hiddenBySync: false };
}
