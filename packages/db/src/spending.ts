import { type DateOnly, fromDateOnly, type Month, monthBounds } from '@facilitu/domain';

import type { Prisma } from './generated/prisma/client.js';
import { centsFromDb } from './money.js';
import type { Tx } from './tenant.js';

/**
 * What counts as income and spending everywhere (budgets, dashboard, reports, alerts): no split
 * originals (their parts count), no ignored rows, no transfers between own accounts, and no
 * transfer-kind categories (card payments, money moved to investments).
 */
export function flowWhere(
  workspaceId: string,
  from: DateOnly,
  to: DateOnly,
): Prisma.TransactionWhereInput {
  return {
    workspaceId,
    isSplit: false,
    ignored: false,
    transferPairId: null,
    date: { gte: fromDateOnly(from), lte: fromDateOnly(to) },
    OR: [{ categoryId: null }, { category: { kind: { not: 'TRANSFER' } } }],
  };
}

export interface CategoryFlow {
  categoryId: string | null;
  /** Positive. */
  inCents: number;
  /** Positive. */
  outCents: number;
}

/** Income and spending per category between two dates, as the tenant scope sees them. */
export async function flowsByCategory(
  tx: Tx,
  workspaceId: string,
  from: DateOnly,
  to: DateOnly,
): Promise<CategoryFlow[]> {
  const where = flowWhere(workspaceId, from, to);
  const [outflows, inflows] = await Promise.all([
    tx.transaction.groupBy({
      by: ['categoryId'],
      where: { AND: [where, { amountCents: { lt: 0 } }] },
      _sum: { amountCents: true },
    }),
    tx.transaction.groupBy({
      by: ['categoryId'],
      where: { AND: [where, { amountCents: { gt: 0 } }] },
      _sum: { amountCents: true },
    }),
  ]);
  const flows = new Map<string | null, CategoryFlow>();
  const entry = (categoryId: string | null) => {
    const current = flows.get(categoryId) ?? { categoryId, inCents: 0, outCents: 0 };
    flows.set(categoryId, current);
    return current;
  };
  for (const row of outflows)
    entry(row.categoryId).outCents -= centsFromDb(row._sum.amountCents ?? 0n);
  for (const row of inflows)
    entry(row.categoryId).inCents += centsFromDb(row._sum.amountCents ?? 0n);
  return [...flows.values()];
}

export interface MonthFlow {
  month: Month;
  inCents: number;
  outCents: number;
}

/** Income and spending per month, oldest first, every month present (zeros included). */
export async function monthlyFlows(
  tx: Tx,
  workspaceId: string,
  months: readonly Month[],
): Promise<MonthFlow[]> {
  const first = months[0];
  const last = months.at(-1);
  if (!first || !last) return [];
  const rows = await tx.$queryRaw<{ month: string; in_cents: bigint; out_cents: bigint }[]>`
    SELECT to_char(t."date", 'YYYY-MM') AS month,
           COALESCE(SUM(t."amountCents") FILTER (WHERE t."amountCents" > 0), 0)::bigint AS in_cents,
           COALESCE(SUM(-t."amountCents") FILTER (WHERE t."amountCents" < 0), 0)::bigint AS out_cents
    FROM "Transaction" t
    LEFT JOIN "Category" c ON c."id" = t."categoryId"
    WHERE t."workspaceId" = ${workspaceId}::uuid
      AND t."isSplit" = false
      AND t."ignored" = false
      AND t."transferPairId" IS NULL
      AND (c."kind" IS NULL OR c."kind" <> 'TRANSFER')
      AND t."date" >= ${monthBounds(first).from}::date
      AND t."date" <= ${monthBounds(last).to}::date
    GROUP BY 1`;
  const byMonth = new Map(rows.map((row) => [row.month, row]));
  return months.map((month) => {
    const row = byMonth.get(month);
    return {
      month,
      inCents: row ? centsFromDb(row.in_cents) : 0,
      outCents: row ? centsFromDb(row.out_cents) : 0,
    };
  });
}

/** Sums flows into their top-level category (subcategories count toward their parent). */
export function rollUpToTop(
  flows: readonly CategoryFlow[],
  parents: ReadonlyMap<string, string | null>,
): Map<string | null, CategoryFlow> {
  const result = new Map<string | null, CategoryFlow>();
  for (const flow of flows) {
    const top = flow.categoryId ? (parents.get(flow.categoryId) ?? flow.categoryId) : null;
    const current = result.get(top) ?? { categoryId: top, inCents: 0, outCents: 0 };
    current.inCents += flow.inCents;
    current.outCents += flow.outCents;
    result.set(top, current);
  }
  return result;
}
