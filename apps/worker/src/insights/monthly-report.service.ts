import {
  loadBudgetStatus,
  loadMonthSummary,
  loadMovements,
  type PrismaClient,
  withTenant,
} from '@facilitu/db';
import { addMonths, findFees, type Month, monthBounds, monthOf, todayIn } from '@facilitu/domain';
import { createI18n, formatMoney, formatMonth } from '@facilitu/i18n';
import { type Mailer, renderMonthlyReport } from '@facilitu/mail';
import { Inject, Injectable, Logger } from '@nestjs/common';

import { WORKER_CONFIG } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DB } from '../db/db.module.js';
import { MAILER } from './mailer.js';

/**
 * Last month's summary by email, on the first day of the month (Phase 7). One email per member
 * who wants it, computed with that member's view. The MonthlyReport row is stored before sending, so
 * a job that runs again never sends twice, even when the provider's answer was lost.
 */
@Injectable()
export class MonthlyReportService {
  private readonly logger = new Logger(MonthlyReportService.name);

  constructor(
    @Inject(DB) private readonly db: PrismaClient,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(WORKER_CONFIG) private readonly config: Env,
  ) {}

  /** Returns how many emails went out. */
  async sendAll(now = new Date()): Promise<number> {
    const month = addMonths(monthOf(todayIn('America/Sao_Paulo', now)), -1);
    const memberships = await this.db.membership.findMany({
      where: { user: { monthlyReportEmail: true, emailVerifiedAt: { not: null } } },
      include: { user: true, workspace: true },
    });
    let sent = 0;
    for (const membership of memberships) {
      const already = await this.db.monthlyReport.findUnique({
        where: {
          workspaceId_userId_month: {
            workspaceId: membership.workspaceId,
            userId: membership.userId,
            month,
          },
        },
      });
      if (already) continue;
      try {
        if (await this.sendOne(membership, month)) sent += 1;
      } catch (error) {
        this.logger.error(`Monthly report failed for a member: ${String(error)}`);
      }
    }
    return sent;
  }

  private async sendOne(
    membership: {
      workspaceId: string;
      userId: string;
      user: { name: string; email: string };
      workspace: { name: string };
    },
    month: Month,
  ): Promise<boolean> {
    const { workspaceId, userId } = membership;
    const { from, to } = monthBounds(month);
    const data = await withTenant(
      this.db,
      { workspaceId, userId },
      async (tx) => ({
        summary: await loadMonthSummary(tx, workspaceId, month),
        budgets: await loadBudgetStatus(tx, workspaceId, month),
        movements: await loadMovements(tx, workspaceId, from, to),
        categories: await tx.category.findMany({
          where: { workspaceId },
          select: { id: true, key: true, name: true },
        }),
      }),
      { timeout: 60_000 },
    );
    const { summary } = data;
    // Nothing happened in the month: no email (a new household, or a paused one).
    if (summary.inCents === 0 && summary.outCents === 0) return false;

    const { t } = createI18n({ escapeValue: false });
    const name = (categoryId: string | null) => {
      const category = data.categories.find((candidate) => candidate.id === categoryId);
      if (!category) return t('transactions.uncategorized');
      return (
        category.name ?? (category.key ? String(t(`categories:${category.key}` as never)) : '')
      );
    };
    const money = (cents: number) => formatMoney(cents);
    const change = summary.outCents - summary.previous.outCents;
    const fees = findFees(data.movements).reduce((sum, fee) => sum + fee.amountCents, 0);
    const claimed = await this.db.monthlyReport.createMany({
      data: { workspaceId, userId, month },
      skipDuplicates: true,
    });
    if (claimed.count === 0) return false;
    return this.mailer.send(
      renderMonthlyReport({
        to: membership.user.email,
        name: membership.user.name,
        workspace: membership.workspace.name,
        month: formatMonth(month, 'long'),
        income: money(summary.inCents),
        spending: money(summary.outCents),
        net: formatMoney(summary.inCents - summary.outCents),
        change:
          summary.previous.outCents > 0 && change !== 0
            ? { amount: money(Math.abs(change)), direction: change > 0 ? 'up' : 'down' }
            : null,
        topCategories: summary.byCategory.slice(0, 5).map((entry) => ({
          name: name(entry.categoryId),
          amount: money(entry.outCents),
        })),
        budgetsOver: data.budgets.budgets
          .filter((budget) => budget.level === 'over')
          .map((budget) => name(budget.categoryId)),
        fees: fees > 0 ? money(fees) : null,
        url: `${this.config.APP_ORIGIN}/report?month=${month}`,
      }),
      'monthlyReport',
    );
  }
}
