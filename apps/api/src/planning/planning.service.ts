import type {
  BudgetOverview,
  CreateGoalRequest,
  CreateRecurringEntryRequest,
  Forecast,
  Goal,
  GoalsResponse,
  NetWorth,
  RecurringEntry,
  SetBudgetRequest,
  UpdateGoalRequest,
  UpdateRecurringEntryRequest,
} from '@facilitu/contracts';
import {
  centsFromDb,
  centsToDb,
  flowsByCategory,
  loadCardStates,
  monthlyFlows,
  type Prisma,
  type Tx,
} from '@facilitu/db';
import {
  addMonths,
  budgetLevel,
  daysInMonth,
  emergencyFundTarget,
  type ForecastBill,
  forecastCashFlow,
  fromDateOnly,
  type Month,
  monthBounds,
  monthlyNeeded,
  monthOf,
  monthsUntil,
  todayIn,
  toDateOnly,
} from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { scopeOf } from '../finance/serializers.js';
import { PrismaService } from '../prisma/prisma.service.js';

/** Accounts whose balance is spendable money in the forecast. */
const CASH_TYPES = ['CHECKING', 'SAVINGS', 'CASH'] as const;
const HISTORY_MONTHS = 12;

type GoalRow = Prisma.GoalGetPayload<{ include: { account: true } }>;
type RecurringRow = Prisma.RecurringEntryGetPayload<object>;

function toRecurring(row: RecurringRow): RecurringEntry {
  return {
    id: row.id,
    name: row.name,
    amountCents: centsFromDb(row.amountCents),
    dayOfMonth: row.dayOfMonth,
    categoryId: row.categoryId,
    accountId: row.accountId,
    startMonth: row.startMonth,
    endMonth: row.endMonth,
  };
}

/** Budgets, goals, recurring entries, the cash flow forecast and net worth (Phase 6). */
@Injectable()
export class PlanningService {
  constructor(private readonly prisma: PrismaService) {}

  // --- Budgets ----------------------------------------------------------------------------------

  async budgets(auth: AuthContext, month: Month | undefined): Promise<BudgetOverview> {
    const scope = scopeOf(auth);
    const today = todayIn();
    const target = month ?? monthOf(today);
    const { from, to } = monthBounds(target);
    const [budgets, categories, flows] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.budget.findMany({ where: { workspaceId: scope.workspaceId } }),
        tx.category.findMany({
          where: { workspaceId: scope.workspaceId },
          select: { id: true, parentId: true },
        }),
        flowsByCategory(tx, scope.workspaceId, from, to),
      ]),
    );
    const parentOf = new Map(categories.map((category) => [category.id, category.parentId]));
    const spentIn = (categoryId: string) =>
      flows
        .filter(
          (flow) =>
            flow.categoryId === categoryId ||
            (flow.categoryId !== null && parentOf.get(flow.categoryId) === categoryId),
        )
        .reduce((sum, flow) => sum + flow.outCents - flow.inCents, 0);
    const budgeted = new Set(budgets.map((budget) => budget.categoryId));
    // A subcategory's spending is covered when it or its parent has a budget.
    const covered = (categoryId: string | null) =>
      categoryId !== null &&
      (budgeted.has(categoryId) || budgeted.has(parentOf.get(categoryId) ?? ''));
    const items = budgets.map((budget) => {
      const spentCents = Math.max(0, spentIn(budget.categoryId));
      const amountCents = centsFromDb(budget.amountCents);
      return {
        categoryId: budget.categoryId,
        amountCents,
        spentCents,
        level: budgetLevel(spentCents, amountCents),
      };
    });
    const totalOut = flows.reduce((sum, flow) => sum + flow.outCents, 0);
    const coveredOut = flows
      .filter((flow) => covered(flow.categoryId))
      .reduce((sum, flow) => sum + flow.outCents, 0);
    const current = monthOf(today);
    const monthElapsed =
      target < current
        ? 1
        : target > current
          ? 0
          : Number(today.slice(8, 10)) / daysInMonth(target);
    return {
      month: target,
      budgets: items.sort((a, b) => b.spentCents / b.amountCents - a.spentCents / a.amountCents),
      totalBudgetCents: items.reduce((sum, item) => sum + item.amountCents, 0),
      totalSpentCents: items.reduce((sum, item) => sum + item.spentCents, 0),
      unbudgetedSpentCents: Math.max(0, totalOut - coveredOut),
      monthElapsed,
    };
  }

  async setBudget(auth: AuthContext, categoryId: string, input: SetBudgetRequest): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, async (tx) => {
      const category = await tx.category.findFirst({
        where: { id: categoryId, workspaceId: scope.workspaceId },
      });
      if (!category) throw new ApiException('NOT_FOUND', { resource: 'category' });
      if (category.kind !== 'EXPENSE') throw new ApiException('BAD_REQUEST');
      // A budget on a parent already covers its subcategories, and the other way round.
      const overlap = await tx.budget.findFirst({
        where: {
          workspaceId: scope.workspaceId,
          OR: [
            ...(category.parentId ? [{ categoryId: category.parentId }] : []),
            { category: { parentId: category.id } },
          ],
        },
      });
      if (overlap) throw new ApiException('BUDGET_OVERLAP');
      await tx.budget.upsert({
        where: { workspaceId_categoryId: { workspaceId: scope.workspaceId, categoryId } },
        create: {
          workspaceId: scope.workspaceId,
          categoryId,
          amountCents: centsToDb(input.amountCents),
        },
        update: { amountCents: centsToDb(input.amountCents) },
      });
    });
  }

  async removeBudget(auth: AuthContext, categoryId: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.budget.deleteMany({ where: { workspaceId: scope.workspaceId, categoryId } }),
    );
  }

  // --- Goals ------------------------------------------------------------------------------------

  async goals(auth: AuthContext): Promise<GoalsResponse> {
    const scope = scopeOf(auth);
    const today = todayIn();
    const lastFull = addMonths(monthOf(today), -1);
    const [rows, flows] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.goal.findMany({
          where: { workspaceId: scope.workspaceId },
          include: { account: true },
          orderBy: [{ archivedAt: 'asc' }, { createdAt: 'asc' }],
        }),
        monthlyFlows(tx, scope.workspaceId, monthsUntil(lastFull, 6)),
      ]),
    );
    const expenses = flows.map((flow) => flow.outCents);
    const used = expenses.filter((value) => value > 0);
    return {
      goals: rows.map((row) => this.toGoal(row, today)),
      emergencyFund: {
        averageMonthlyExpenseCents: used.length
          ? Math.round(used.reduce((sum, value) => sum + value, 0) / used.length)
          : 0,
        suggestedTargetCents: emergencyFundTarget(expenses),
      },
    };
  }

  async createGoal(auth: AuthContext, input: CreateGoalRequest): Promise<Goal> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      if (input.accountId) await this.assertAccount(tx, scope.workspaceId, input.accountId);
      return tx.goal.create({
        data: {
          workspaceId: scope.workspaceId,
          name: input.name,
          kind: input.kind ?? 'SAVINGS',
          targetCents: centsToDb(input.targetCents),
          targetDate: input.targetDate ? fromDateOnly(input.targetDate) : null,
          accountId: input.accountId ?? null,
          savedCents: centsToDb(input.savedCents ?? 0),
        },
        include: { account: true },
      });
    });
    return this.toGoal(row, todayIn());
  }

  async updateGoal(auth: AuthContext, id: string, input: UpdateGoalRequest): Promise<Goal> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const goal = await tx.goal.findFirst({ where: { id, workspaceId: scope.workspaceId } });
      if (!goal) throw new ApiException('NOT_FOUND');
      if (input.accountId) await this.assertAccount(tx, scope.workspaceId, input.accountId);
      return tx.goal.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.targetCents !== undefined ? { targetCents: centsToDb(input.targetCents) } : {}),
          ...(input.targetDate !== undefined
            ? { targetDate: input.targetDate ? fromDateOnly(input.targetDate) : null }
            : {}),
          ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
          ...(input.savedCents !== undefined ? { savedCents: centsToDb(input.savedCents) } : {}),
          ...(input.archived !== undefined
            ? { archivedAt: input.archived ? new Date() : null }
            : {}),
        },
        include: { account: true },
      });
    });
    return this.toGoal(row, todayIn());
  }

  async removeGoal(auth: AuthContext, id: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.goal.deleteMany({ where: { id, workspaceId: scope.workspaceId } }),
    );
  }

  private toGoal(row: GoalRow, today: string): Goal {
    // The account relation is read through RLS: a private account of another member is null.
    const currentCents = row.account
      ? Math.max(0, centsFromDb(row.account.balanceCents))
      : centsFromDb(row.savedCents);
    const targetCents = centsFromDb(row.targetCents);
    const targetDate = row.targetDate ? toDateOnly(row.targetDate) : null;
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      targetCents,
      targetDate,
      accountId: row.accountId,
      savedCents: centsFromDb(row.savedCents),
      currentCents,
      monthlyNeededCents: monthlyNeeded(targetCents, currentCents, today, targetDate),
      archived: row.archivedAt !== null,
    };
  }

  // --- Recurring entries ------------------------------------------------------------------------

  async recurring(auth: AuthContext): Promise<RecurringEntry[]> {
    const scope = scopeOf(auth);
    const rows = await this.prisma.tenant(scope, (tx) =>
      tx.recurringEntry.findMany({
        where: { workspaceId: scope.workspaceId },
        orderBy: [{ dayOfMonth: 'asc' }, { name: 'asc' }],
      }),
    );
    return rows.map(toRecurring);
  }

  async createRecurring(
    auth: AuthContext,
    input: CreateRecurringEntryRequest,
  ): Promise<RecurringEntry> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      await this.assertRefs(tx, scope.workspaceId, input);
      return tx.recurringEntry.create({
        data: {
          workspaceId: scope.workspaceId,
          name: input.name,
          amountCents: centsToDb(input.amountCents),
          dayOfMonth: input.dayOfMonth,
          categoryId: input.categoryId ?? null,
          accountId: input.accountId ?? null,
          startMonth: input.startMonth ?? null,
          endMonth: input.endMonth ?? null,
        },
      });
    });
    return toRecurring(row);
  }

  async updateRecurring(
    auth: AuthContext,
    id: string,
    input: UpdateRecurringEntryRequest,
  ): Promise<RecurringEntry> {
    const scope = scopeOf(auth);
    const row = await this.prisma.tenant(scope, async (tx) => {
      const entry = await tx.recurringEntry.findFirst({
        where: { id, workspaceId: scope.workspaceId },
      });
      if (!entry) throw new ApiException('NOT_FOUND');
      await this.assertRefs(tx, scope.workspaceId, input);
      return tx.recurringEntry.update({
        where: { id },
        data: {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.amountCents !== undefined ? { amountCents: centsToDb(input.amountCents) } : {}),
          ...(input.dayOfMonth !== undefined ? { dayOfMonth: input.dayOfMonth } : {}),
          ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
          ...(input.accountId !== undefined ? { accountId: input.accountId } : {}),
          ...(input.startMonth !== undefined ? { startMonth: input.startMonth } : {}),
          ...(input.endMonth !== undefined ? { endMonth: input.endMonth } : {}),
        },
      });
    });
    return toRecurring(row);
  }

  async removeRecurring(auth: AuthContext, id: string): Promise<void> {
    const scope = scopeOf(auth);
    await this.prisma.tenant(scope, (tx) =>
      tx.recurringEntry.deleteMany({ where: { id, workspaceId: scope.workspaceId } }),
    );
  }

  // --- Forecast ---------------------------------------------------------------------------------

  async forecast(auth: AuthContext, horizonDays: number): Promise<Forecast> {
    const scope = scopeOf(auth);
    const today = todayIn();
    const { accounts, entries, cards } = await this.prisma.tenant(scope, async (tx) => ({
      accounts: await tx.account.findMany({
        where: { workspaceId: scope.workspaceId, archivedAt: null, type: { in: [...CASH_TYPES] } },
        select: { balanceCents: true },
      }),
      entries: await tx.recurringEntry.findMany({ where: { workspaceId: scope.workspaceId } }),
      cards: await loadCardStates(tx, scope.workspaceId, today),
    }));
    const names = new Map(cards.accounts.map((account) => [account.id, account.name]));
    const bills: ForecastBill[] = cards.states.flatMap((state) =>
      state.bills
        // Past due bills count only when the card's feed shows they are unpaid (OVERDUE);
        // without payment data a past bill is assumed paid.
        .filter(
          (bill) => bill.status !== 'PAID' && (bill.dueDate >= today || bill.status === 'OVERDUE'),
        )
        .map((bill) => ({
          accountId: state.accountId,
          dueDate: bill.dueDate,
          amountCents:
            bill.status === 'CLOSED' || bill.status === 'OVERDUE'
              ? bill.totalCents - bill.paidCents
              : bill.totalCents,
        })),
    );
    const result = forecastCashFlow({
      today,
      horizonDays,
      startBalanceCents: accounts.reduce((sum, row) => sum + centsFromDb(row.balanceCents), 0),
      recurring: entries.map(toRecurring),
      bills,
      billLabel: (bill) => names.get(bill.accountId) ?? '',
    });
    return {
      today,
      horizonDays,
      startBalanceCents: result.startBalanceCents,
      endBalanceCents: result.endBalanceCents,
      lowest: result.lowest,
      incomeCents: result.incomeCents,
      expenseCents: result.expenseCents,
      points: result.days.map((day) => ({ date: day.date, balanceCents: day.balanceCents })),
      events: result.days.flatMap((day) =>
        day.events.map((event) => ({ date: day.date, ...event })),
      ),
      hasRecurring: entries.length > 0,
    };
  }

  // --- Net worth --------------------------------------------------------------------------------

  async netWorth(auth: AuthContext): Promise<NetWorth> {
    const scope = scopeOf(auth);
    const current = monthOf(todayIn());
    const months = monthsUntil(current, HISTORY_MONTHS);
    const [accounts, snapshots] = await this.prisma.tenant(scope, (tx) =>
      Promise.all([
        tx.account.findMany({
          where: { workspaceId: scope.workspaceId, archivedAt: null },
          select: { id: true, type: true, balanceCents: true },
        }),
        tx.balanceSnapshot.findMany({
          where: { workspaceId: scope.workspaceId, month: { gte: months[0] ?? current } },
          select: { accountId: true, month: true, balanceCents: true },
        }),
      ]),
    );
    const byType = new Map<string, { assetsCents: number; liabilitiesCents: number }>();
    let assetsCents = 0;
    let liabilitiesCents = 0;
    for (const account of accounts) {
      const balance = centsFromDb(account.balanceCents);
      const entry = byType.get(account.type) ?? { assetsCents: 0, liabilitiesCents: 0 };
      if (balance >= 0) {
        entry.assetsCents += balance;
        assetsCents += balance;
      } else {
        entry.liabilitiesCents -= balance;
        liabilitiesCents -= balance;
      }
      byType.set(account.type, entry);
    }
    const history = months.flatMap((month) => {
      if (month === current) {
        return [{ month, assetsCents, liabilitiesCents, netCents: assetsCents - liabilitiesCents }];
      }
      const rows = snapshots.filter((snapshot) => snapshot.month === month);
      if (rows.length === 0) return [];
      let assets = 0;
      let liabilities = 0;
      for (const row of rows) {
        const balance = centsFromDb(row.balanceCents);
        if (balance >= 0) assets += balance;
        else liabilities -= balance;
      }
      return [
        {
          month,
          assetsCents: assets,
          liabilitiesCents: liabilities,
          netCents: assets - liabilities,
        },
      ];
    });
    return {
      assetsCents,
      liabilitiesCents,
      netCents: assetsCents - liabilitiesCents,
      byType: [...byType].map(([type, totals]) => ({
        type: type as NetWorth['byType'][number]['type'],
        ...totals,
      })),
      history,
    };
  }

  // --- Helpers ----------------------------------------------------------------------------------

  private async assertAccount(tx: Tx, workspaceId: string, accountId: string): Promise<void> {
    const account = await tx.account.findFirst({ where: { id: accountId, workspaceId } });
    if (!account) throw new ApiException('NOT_FOUND', { resource: 'account' });
  }

  private async assertRefs(
    tx: Tx,
    workspaceId: string,
    input: { categoryId?: string | null | undefined; accountId?: string | null | undefined },
  ): Promise<void> {
    if (input.accountId) await this.assertAccount(tx, workspaceId, input.accountId);
    if (input.categoryId) {
      const category = await tx.category.findFirst({
        where: { id: input.categoryId, workspaceId },
      });
      if (!category) throw new ApiException('NOT_FOUND', { resource: 'category' });
    }
  }
}
