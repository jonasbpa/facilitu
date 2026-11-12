import {
  type DateOnly,
  type DateRange,
  type Month,
  monthBounds,
  monthOf,
  type Movement,
  monthsUntil,
  parseInstallment,
  previousRange,
  rangeMonths,
  toDateOnly,
} from '@facilitu/domain';

import { centsFromDb } from './money.js';
import {
  type CategoryFlow,
  flowsByCategory,
  flowWhere,
  type MonthFlow,
  monthlyFlows,
  rollUpToTop,
} from './spending.js';
import type { Tx } from './tenant.js';

/** The trend covers the period's months, at least 12 and at most this many. */
const MAX_TREND_MONTHS = 36;

export interface MonthSummary {
  /** The last month of the period. */
  month: Month;
  period: DateRange;
  /** The span of the same size right before, which `previous` covers. */
  previousPeriod: DateRange;
  inCents: number;
  outCents: number;
  /** Spending per top-level category (subcategories rolled up), largest first. */
  byCategory: { categoryId: string | null; outCents: number }[];
  /** Spending per member: who spent it, or the account owner when nobody was set. */
  byPerson: { userId: string; outCents: number }[];
  /** Spending per credit card account. */
  byCard: { accountId: string; outCents: number }[];
  topMerchants: { merchantKey: string; description: string; outCents: number; count: number }[];
  previous: { inCents: number; outCents: number };
  /** Previous period's spending per top-level category, for comparisons. */
  previousByCategory: { categoryId: string | null; outCents: number }[];
  /** At least the 12 months ending at `month` (the whole period when longer), oldest first. */
  trend: MonthFlow[];
}

function topLevel(flows: readonly CategoryFlow[], parents: ReadonlyMap<string, string | null>) {
  return [...rollUpToTop(flows, parents).values()]
    .map((flow) => ({
      categoryId: flow.categoryId,
      // A refund nets against its category. Money with no category has nothing in common: a
      // salary not yet categorized is not a refund of the uncategorized spending.
      outCents: flow.categoryId === null ? flow.outCents : flow.outCents - flow.inCents,
    }))
    .filter((flow) => flow.outCents > 0)
    .sort((a, b) => b.outCents - a.outCents);
}

/** `loadPeriodSummary` for one calendar month (the dashboard default and the monthly email). */
export function loadMonthSummary(tx: Tx, workspaceId: string, month: Month): Promise<MonthSummary> {
  return loadPeriodSummary(tx, workspaceId, monthBounds(month));
}

/**
 * Everything the dashboard and the report show for a period, as the tenant scope sees it
 * (private accounts of other members never count). Refunds net against their category. The
 * comparison is with the span of the same size right before.
 */
export async function loadPeriodSummary(
  tx: Tx,
  workspaceId: string,
  period: DateRange,
): Promise<MonthSummary> {
  const { from, to } = period;
  const month = monthOf(to);
  const previous = previousRange(period);
  const trendMonths = Math.min(Math.max(rangeMonths(period).length, 12), MAX_TREND_MONTHS);
  const where = flowWhere(workspaceId, from, to);
  const [categories, flows, previousFlows, trend, people, cards, merchants] = await Promise.all([
    tx.category.findMany({ where: { workspaceId }, select: { id: true, parentId: true } }),
    flowsByCategory(tx, workspaceId, from, to),
    flowsByCategory(tx, workspaceId, previous.from, previous.to),
    monthlyFlows(tx, workspaceId, monthsUntil(month, trendMonths)),
    tx.$queryRaw<{ user_id: string; out_cents: bigint }[]>`
      SELECT COALESCE(t."spentById", a."ownerId")::text AS user_id,
             SUM(-t."amountCents")::bigint AS out_cents
      FROM "Transaction" t
      JOIN "Account" a ON a."id" = t."accountId"
      LEFT JOIN "Category" c ON c."id" = t."categoryId"
      WHERE t."workspaceId" = ${workspaceId}::uuid
        AND t."isSplit" = false AND t."ignored" = false AND t."transferPairId" IS NULL
        AND (c."kind" IS NULL OR c."kind" <> 'TRANSFER')
        AND t."amountCents" < 0
        AND t."date" >= ${from}::date AND t."date" <= ${to}::date
      GROUP BY 1
      ORDER BY 2 DESC`,
    tx.transaction.groupBy({
      by: ['accountId'],
      where: { AND: [where, { amountCents: { lt: 0 } }, { account: { type: 'CREDIT_CARD' } }] },
      _sum: { amountCents: true },
    }),
    tx.transaction.groupBy({
      by: ['merchantKey'],
      where: { AND: [where, { amountCents: { lt: 0 } }, { merchantKey: { not: null } }] },
      _sum: { amountCents: true },
      _count: { _all: true },
      _min: { description: true },
      orderBy: { _sum: { amountCents: 'asc' } },
      take: 5,
    }),
  ]);
  const parents = new Map(categories.map((category) => [category.id, category.parentId]));
  return {
    month,
    period: { from, to },
    previousPeriod: previous,
    inCents: flows.reduce((sum, flow) => sum + flow.inCents, 0),
    outCents: flows.reduce((sum, flow) => sum + flow.outCents, 0),
    byCategory: topLevel(flows, parents),
    byPerson: people.map((row) => ({ userId: row.user_id, outCents: centsFromDb(row.out_cents) })),
    byCard: cards
      .map((row) => ({
        accountId: row.accountId,
        outCents: -centsFromDb(row._sum.amountCents ?? 0n),
      }))
      .sort((a, b) => b.outCents - a.outCents),
    topMerchants: merchants.map((row) => ({
      merchantKey: row.merchantKey ?? '',
      description: row._min.description ?? '',
      outCents: -centsFromDb(row._sum.amountCents ?? 0n),
      count: row._count._all,
    })),
    previous: {
      inCents: previousFlows.reduce((sum, flow) => sum + flow.inCents, 0),
      outCents: previousFlows.reduce((sum, flow) => sum + flow.outCents, 0),
    },
    previousByCategory: topLevel(previousFlows, parents),
    trend,
  };
}

/** Movements the anomaly detectors read (packages/domain anomalies.ts), between two dates. */
export async function loadMovements(
  tx: Tx,
  workspaceId: string,
  from: DateOnly,
  to: DateOnly,
): Promise<(Movement & { accountName: string })[]> {
  const rows = await tx.transaction.findMany({
    where: {
      workspaceId,
      isSplit: false,
      ignored: false,
      transferPairId: null,
      date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) },
    },
    select: {
      id: true,
      accountId: true,
      date: true,
      amountCents: true,
      description: true,
      descriptionRaw: true,
      merchantKey: true,
      installmentNumber: true,
      category: { select: { key: true } },
      account: { select: { name: true } },
    },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
  });
  return rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    accountName: row.account.name,
    date: toDateOnly(row.date),
    amountCents: centsFromDb(row.amountCents),
    description: row.description,
    merchantKey: row.merchantKey,
    categoryKey: row.category?.key ?? null,
    installment: row.installmentNumber !== null || parseInstallment(row.descriptionRaw) !== null,
  }));
}
