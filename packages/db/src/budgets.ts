import { budgetLevel, type Month, monthBounds } from '@facilitu/domain';

import { centsFromDb } from './money.js';
import { flowsByCategory } from './spending.js';
import type { Tx } from './tenant.js';

export interface BudgetStatus {
  categoryId: string;
  amountCents: number;
  /** Spent in the category and its subcategories, refunds netted, never negative. */
  spentCents: number;
  level: 'ok' | 'warning' | 'over';
}

/**
 * Each budget's spending in `month` as the tenant scope sees it, plus what was spent outside
 * any budget. Used by the budgets page and by the budget alerts.
 */
export async function loadBudgetStatus(
  tx: Tx,
  workspaceId: string,
  month: Month,
): Promise<{ budgets: BudgetStatus[]; unbudgetedSpentCents: number }> {
  const { from, to } = monthBounds(month);
  const [budgets, categories, flows] = await Promise.all([
    tx.budget.findMany({ where: { workspaceId } }),
    tx.category.findMany({ where: { workspaceId }, select: { id: true, parentId: true } }),
    flowsByCategory(tx, workspaceId, from, to),
  ]);
  const parentOf = new Map(categories.map((category) => [category.id, category.parentId]));
  const budgeted = new Set(budgets.map((budget) => budget.categoryId));
  const covers = (budgetCategory: string, categoryId: string | null) =>
    categoryId !== null &&
    (categoryId === budgetCategory || parentOf.get(categoryId) === budgetCategory);
  // A subcategory's spending is covered when it or its parent has a budget.
  const covered = (categoryId: string | null) =>
    categoryId !== null &&
    (budgeted.has(categoryId) || budgeted.has(parentOf.get(categoryId) ?? ''));

  const result = budgets.map((budget) => {
    const spentCents = Math.max(
      0,
      flows
        .filter((flow) => covers(budget.categoryId, flow.categoryId))
        .reduce((sum, flow) => sum + flow.outCents - flow.inCents, 0),
    );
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
  return { budgets: result, unbudgetedSpentCents: Math.max(0, totalOut - coveredOut) };
}
