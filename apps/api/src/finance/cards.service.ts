import type {
  CardDetail,
  CardsOverview,
  CardSummary,
  CreditCardBill,
  InstallmentPlan,
} from '@facilitu/contracts';
import { type CardBill, type CardState, loadCardStates } from '@facilitu/db';
import { bestPurchaseDay, todayIn } from '@facilitu/domain';
import { Injectable } from '@nestjs/common';

import type { AuthContext } from '../auth/auth.context.js';
import { ApiException } from '../errors/api.exception.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { accountInclude, scopeOf, toAccount } from './serializers.js';

function toBill(bill: CardBill): CreditCardBill {
  return {
    month: bill.month,
    startDate: bill.startDate,
    closingDate: bill.closingDate,
    dueDate: bill.dueDate,
    status: bill.status,
    source: bill.source,
    totalCents: bill.totalCents,
    derivedTotalCents: bill.derivedTotalCents,
    paidCents: bill.paidCents,
    minimumPaymentCents: bill.minimumPaymentCents,
    financeChargesCents: bill.financeChargesCents,
    financeCharges: bill.financeCharges,
    installmentsCents: bill.installmentsCents,
    pendingInstallmentsCents: bill.pendingInstallmentsCents,
    byCategory: bill.byCategory,
    transactionCount: bill.transactionCount,
  };
}

function toPlan(plan: CardState['plans'][number]): InstallmentPlan {
  return {
    key: plan.key,
    accountId: plan.accountId,
    description: plan.description,
    installmentCents: plan.installmentCents,
    totalInstallments: plan.totalInstallments,
    paidInstallments: plan.paidInstallments,
    remainingInstallments: plan.remainingInstallments,
    remainingCents: plan.remainingCents,
    firstBillMonth: plan.firstBillMonth,
    lastBillMonth: plan.lastBillMonth,
  };
}

/** Credit cards (Phase 5): bills, installments, commitments and the best purchase day. */
@Injectable()
export class CardsService {
  constructor(private readonly prisma: PrismaService) {}

  async overview(auth: AuthContext): Promise<CardsOverview> {
    const { summaries, states } = await this.load(auth);
    const byMonth = new Map<string, number>();
    for (const state of states) {
      for (const commitment of state.commitments) {
        byMonth.set(commitment.month, (byMonth.get(commitment.month) ?? 0) + commitment.totalCents);
      }
    }
    return {
      cards: summaries,
      commitments: [...byMonth]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([month, totalCents]) => ({ month, totalCents })),
    };
  }

  async detail(auth: AuthContext, accountId: string): Promise<CardDetail> {
    const { summaries, states } = await this.load(auth, [accountId]);
    const summary = summaries[0];
    const state = states[0];
    if (!summary || !state) throw new ApiException('NOT_FOUND');
    return {
      summary,
      bills: state.bills.map(toBill),
      installments: state.plans.filter((plan) => plan.remainingInstallments > 0).map(toPlan),
    };
  }

  private async load(auth: AuthContext, accountIds?: string[]) {
    const scope = scopeOf(auth);
    const today = todayIn();
    const { states, rows } = await this.prisma.tenant(scope, async (tx) => {
      const loaded = await loadCardStates(tx, scope.workspaceId, today, accountIds);
      const accounts = await tx.account.findMany({
        where: { id: { in: loaded.accounts.map((account) => account.id) } },
        include: accountInclude,
      });
      return { states: loaded.states, rows: accounts };
    });
    const summaries = states.flatMap((state): CardSummary[] => {
      const row = rows.find((candidate) => candidate.id === state.accountId);
      if (!row) return [];
      const best = state.days ? bestPurchaseDay(today, state.days) : null;
      const open = state.bills.find((bill) => bill.month === state.openMonth) ?? null;
      const closed = state.bills.filter(
        (bill) => bill.status !== 'OPEN' && bill.status !== 'FUTURE',
      );
      return [
        {
          account: toAccount(row),
          configured: state.days !== null,
          bestPurchaseDay: best?.day ?? null,
          nextBestPurchaseDate: best?.nextBestDate ?? null,
          daysToPayToday: best?.daysToPayToday ?? null,
          openBill: open ? toBill(open) : null,
          lastBill: closed.length > 0 ? toBill(closed[closed.length - 1] as CardBill) : null,
          committedCents: state.plans.reduce((sum, plan) => sum + plan.remainingCents, 0),
          limitUsedCents: state.limitUsedCents,
        },
      ];
    });
    return { summaries, states };
  }
}
