import type {
  FeeKind,
  Irpf,
  MonthlyReport,
  MonthSummary,
  NotificationsResponse,
  PeriodQuery,
} from '@facilitu/contracts';
import {
  centsFromDb,
  loadBudgetStatus,
  loadMovements,
  loadPeriodSummary,
  type Prisma,
} from '@facilitu/db';
import {
  type DateRange,
  daysInMonth,
  findFees,
  fromDateOnly,
  monthOf,
  periodFromSearch,
  periodRange,
  todayIn,
  wholeMonths,
} from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { scopeOf, toTransaction } from '../finance/serializers.js';
import { PrismaService } from '../prisma/prisma.service.js';

/**
 * Categories whose expenses the IRPF usually accepts as deductions (health, health insurance,
 * education). Pharmacy is out: the Receita does not accept it. The person always decides.
 */
const DEDUCTIBLE_KEYS = ['health', 'health_insurance', 'education'];
const NOT_DEDUCTIBLE_KEYS = ['pharmacy'];
const IRPF_LIST_LIMIT = 500;

/** Dashboard, monthly report, IRPF helper and notifications (Phase 7). */
/** The dates a report covers: the query's range, year or month, else the current month. */
function resolvePeriod(query: PeriodQuery, today: string): DateRange {
  return periodRange(periodFromSearch(query, monthOf(today)));
}

@Injectable()
export class InsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(auth: AuthContext, query: PeriodQuery): Promise<MonthSummary> {
    const scope = scopeOf(auth);
    const period = resolvePeriod(query, todayIn());
    return this.prisma.tenant(scope, (tx) => loadPeriodSummary(tx, scope.workspaceId, period));
  }

  async report(auth: AuthContext, query: PeriodQuery): Promise<MonthlyReport> {
    const scope = scopeOf(auth);
    const today = todayIn();
    const period = resolvePeriod(query, today);
    // Budgets are monthly limits: they only mean something for exactly one month.
    const target = wholeMonths(period) === 1 ? monthOf(period.from) : null;
    const [summary, budgets, movements] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        loadPeriodSummary(tx, scope.workspaceId, period),
        target ? loadBudgetStatus(tx, scope.workspaceId, target) : null,
        loadMovements(tx, scope.workspaceId, period.from, period.to),
      ]),
    );
    const fees = new Map<FeeKind, { totalCents: number; count: number }>();
    for (const fee of findFees(movements)) {
      const entry = fees.get(fee.kind) ?? { totalCents: 0, count: 0 };
      entry.totalCents += fee.amountCents;
      entry.count += 1;
      fees.set(fee.kind, entry);
    }
    const current = monthOf(today);
    return {
      summary,
      budgets:
        target && budgets
          ? {
              month: target,
              budgets: budgets.budgets,
              totalBudgetCents: budgets.budgets.reduce((sum, item) => sum + item.amountCents, 0),
              totalSpentCents: budgets.budgets.reduce((sum, item) => sum + item.spentCents, 0),
              unbudgetedSpentCents: budgets.unbudgetedSpentCents,
              monthElapsed:
                target < current
                  ? 1
                  : target > current
                    ? 0
                    : Number(today.slice(8, 10)) / daysInMonth(target),
            }
          : null,
      fees: [...fees].map(([kind, entry]) => ({ kind, ...entry })),
    };
  }

  async irpf(auth: AuthContext, year: number | undefined): Promise<Irpf> {
    const scope = scopeOf(auth);
    const target = year ?? Number(todayIn().slice(0, 4)) - 1;
    const range = {
      gte: fromDateOnly(`${String(target)}-01-01`),
      lte: fromDateOnly(`${String(target)}-12-31`),
    };
    const base: Prisma.TransactionWhereInput = {
      workspaceId: scope.workspaceId,
      isSplit: false,
      ignored: false,
      transferPairId: null,
      amountCents: { lt: 0 },
      date: range,
    };
    const [items, candidates] = await this.prisma.tenant(scope, async (tx) => {
      const categories = await tx.category.findMany({
        where: { workspaceId: scope.workspaceId },
        select: { id: true, key: true, parentId: true },
      });
      const deductibleIds = new Set(
        categories
          .filter((category) => DEDUCTIBLE_KEYS.includes(category.key ?? ''))
          .map((c) => c.id),
      );
      const candidateIds = categories
        .filter(
          (category) =>
            !NOT_DEDUCTIBLE_KEYS.includes(category.key ?? '') &&
            (deductibleIds.has(category.id) || deductibleIds.has(category.parentId ?? '')),
        )
        .map((category) => category.id);
      return Promise.all([
        tx.transaction.findMany({
          where: { ...base, taxDeductible: true },
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          take: IRPF_LIST_LIMIT,
        }),
        tx.transaction.findMany({
          where: { ...base, taxDeductible: null, categoryId: { in: candidateIds } },
          orderBy: [{ date: 'desc' }, { id: 'desc' }],
          take: IRPF_LIST_LIMIT,
        }),
      ]);
    });
    const byCategory = new Map<string | null, { totalCents: number; count: number }>();
    for (const row of items) {
      const entry = byCategory.get(row.categoryId) ?? { totalCents: 0, count: 0 };
      entry.totalCents -= centsFromDb(row.amountCents);
      entry.count += 1;
      byCategory.set(row.categoryId, entry);
    }
    return {
      year: target,
      totalCents: items.reduce((sum, row) => sum - centsFromDb(row.amountCents), 0),
      byCategory: [...byCategory]
        .map(([categoryId, entry]) => ({ categoryId, ...entry }))
        .sort((a, b) => b.totalCents - a.totalCents),
      items: items.map(toTransaction),
      candidates: candidates.map(toTransaction),
    };
  }

  /** Deductible expenses of a year with account, category and person, for the CSV export. */
  async irpfExportRows(auth: AuthContext, year: number | undefined) {
    const scope = scopeOf(auth);
    const target = year ?? Number(todayIn().slice(0, 4)) - 1;
    return this.prisma.tenant(scope, (tx) =>
      tx.transaction.findMany({
        where: {
          workspaceId: scope.workspaceId,
          isSplit: false,
          ignored: false,
          taxDeductible: true,
          date: {
            gte: fromDateOnly(`${String(target)}-01-01`),
            lte: fromDateOnly(`${String(target)}-12-31`),
          },
        },
        include: {
          account: { select: { name: true, ownerId: true } },
          category: true,
          spentBy: { select: { name: true } },
        },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      }),
    );
  }

  // --- Notifications ----------------------------------------------------------------------------

  async notifications(auth: AuthContext): Promise<NotificationsResponse> {
    const scope = scopeOf(auth);
    const [rows, unreadCount] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.notification.findMany({
          where: { workspaceId: scope.workspaceId, userId: scope.userId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 50,
        }),
        tx.notification.count({
          where: { workspaceId: scope.workspaceId, userId: scope.userId, readAt: null },
        }),
      ]),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        params: (row.params ?? {}) as Record<string, string | number | null>,
        read: row.readAt !== null,
        createdAt: row.createdAt.toISOString(),
      })),
      unreadCount,
    };
  }

  async markRead(auth: AuthContext, ids: string[] | undefined): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.notification.updateMany({
        where: {
          workspaceId: scope.workspaceId,
          userId: scope.userId,
          readAt: null,
          ...(ids ? { id: { in: ids } } : {}),
        },
        data: { readAt: new Date() },
      }),
    );
  }
}
