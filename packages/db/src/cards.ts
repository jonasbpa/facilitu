import {
  addDays,
  addMonths,
  billForDate,
  billOfMonth,
  billStatus,
  type CardDays,
  type CardMovement,
  cleanDescription,
  closingDateFromDue,
  type Commitment,
  type DateOnly,
  deriveBills,
  type DerivedBill,
  fromDateOnly,
  groupInstallments,
  type InstallmentMovement,
  type InstallmentPlan,
  type Month,
  monthOf,
  nextBusinessDay,
  openBill,
  parseInstallment,
  projectCommitments,
  toDateOnly,
} from '@facilitu/domain';

import { centsFromDb, nullableCentsFromDb } from './money.js';
import type { Tx } from './tenant.js';

/** How far back bills are rebuilt, and how far ahead installments are projected. */
export const PAST_BILLS = 12;
export const FUTURE_BILLS = 6;

export interface FinanceCharge {
  type: string;
  amountCents: number;
}

export interface CardBill extends Omit<DerivedBill, 'status'> {
  status: DerivedBill['status'] | 'FUTURE';
  source: 'DERIVED' | 'PROVIDER' | 'PROJECTED';
  derivedTotalCents: number;
  minimumPaymentCents: number | null;
  financeChargesCents: number;
  financeCharges: FinanceCharge[];
  installmentsCents: number;
  /** Installments the bank has not posted yet, projected from earlier ones; part of the total. */
  pendingInstallmentsCents: number;
}

export interface CardAccountRow {
  id: string;
  name: string;
  closingDay: number | null;
  dueDay: number | null;
  balanceCents: bigint;
  creditLimitCents: bigint | null;
  availableCreditCents: bigint | null;
}

export interface CardState {
  accountId: string;
  days: CardDays | null;
  openMonth: Month | null;
  /** Oldest first; empty until the closing and due days are known. */
  bills: CardBill[];
  plans: InstallmentPlan[];
  /** Installments still to come per bill month, after the open bill. */
  commitments: Commitment[];
  limitUsedCents: number | null;
}

function daysOf(account: CardAccountRow): CardDays | null {
  return account.closingDay && account.dueDay
    ? { closingDay: account.closingDay, dueDay: account.dueDay }
    : null;
}

/**
 * Bills, installment plans and commitments of the workspace's credit cards, as the caller's
 * tenant scope sees them (a private card stays invisible to other members). Derived bills come
 * from the card's transactions; a provider bill with the matching due date overrides the total.
 */
export async function loadCardStates(
  tx: Tx,
  workspaceId: string,
  today: DateOnly,
  accountIds?: readonly string[],
): Promise<{ accounts: CardAccountRow[]; states: CardState[] }> {
  const accounts = await tx.account.findMany({
    where: {
      workspaceId,
      type: 'CREDIT_CARD',
      archivedAt: null,
      ...(accountIds ? { id: { in: [...accountIds] } } : {}),
    },
    orderBy: { name: 'asc' },
  });
  if (accounts.length === 0) return { accounts: [], states: [] };

  // Two years back covers 12 past bills and installment plans of up to 12 months begun before.
  const since = fromDateOnly(`${addMonths(monthOf(today), -(PAST_BILLS + 12))}-01`);
  const [rows, providerBills] = await Promise.all([
    tx.transaction.findMany({
      where: {
        workspaceId,
        accountId: { in: accounts.map((account) => account.id) },
        isSplit: false,
        ignored: false,
        date: { gte: since },
      },
      select: {
        id: true,
        accountId: true,
        date: true,
        amountCents: true,
        description: true,
        descriptionRaw: true,
        merchantKey: true,
        categoryId: true,
        transferPairId: true,
        installmentNumber: true,
        totalInstallments: true,
        category: { select: { key: true } },
      },
    }),
    tx.creditCardBill.findMany({
      where: { workspaceId, accountId: { in: accounts.map((account) => account.id) } },
    }),
  ]);

  const daysByAccount = new Map(accounts.map((account) => [account.id, daysOf(account)]));
  const installmentRows: InstallmentMovement[] = [];
  const movements = new Map<string, CardMovement[]>();
  for (const row of rows) {
    const date = toDateOnly(row.date);
    const amountCents = centsFromDb(row.amountCents);
    const list = movements.get(row.accountId) ?? [];
    list.push({
      id: row.id,
      date,
      amountCents,
      // Only money arriving on the card pays a bill; what leaves it is always a charge.
      isPayment:
        amountCents > 0 && (row.transferPairId !== null || row.category?.key === 'card_payment'),
      categoryId: row.categoryId,
    });
    movements.set(row.accountId, list);
    const parsed =
      row.installmentNumber && row.totalInstallments
        ? { number: row.installmentNumber, total: row.totalInstallments }
        : parseInstallment(row.descriptionRaw);
    if (parsed && amountCents < 0) {
      installmentRows.push({
        id: row.id,
        accountId: row.accountId,
        date,
        amountCents,
        // Typed and imported rows may still carry "PARC 02/10" in the description.
        description: cleanDescription(row.description),
        merchantKey: row.merchantKey,
        installmentNumber: parsed.number,
        totalInstallments: parsed.total,
      });
    }
  }
  const plans = groupInstallments(installmentRows, daysByAccount);
  const installmentIds = new Set(installmentRows.map((row) => row.id));
  billLateInstallments(movements, installmentRows, plans, daysByAccount);

  const states = accounts.map((account): CardState => {
    const days = daysByAccount.get(account.id) ?? null;
    const accountPlans = plans.filter((plan) => plan.accountId === account.id);
    const limitUsedCents =
      account.creditLimitCents !== null && account.availableCreditCents !== null
        ? centsFromDb(account.creditLimitCents - account.availableCreditCents)
        : account.balanceCents < 0n
          ? -centsFromDb(account.balanceCents)
          : null;
    if (!days) {
      return {
        accountId: account.id,
        days: null,
        openMonth: null,
        bills: [],
        plans: accountPlans,
        commitments: projectCommitments(accountPlans, addMonths(monthOf(today), 1), FUTURE_BILLS),
        limitUsedCents,
      };
    }

    const open = openBill(today, days).month;
    const cardMovements = movements.get(account.id) ?? [];
    const derived = deriveBills(
      cardMovements,
      days,
      { fromMonth: addMonths(open, -PAST_BILLS), toMonth: open },
      today,
    );
    const paymentsTracked = cardMovements.some((movement) => movement.isPayment);
    // From the bill that closed last: some banks (Inter) post installments only after closing.
    const previous = addMonths(open, -1);
    const expected = projectCommitments(accountPlans, previous, FUTURE_BILLS + 2);

    const bills: CardBill[] = derived.map((bill) => {
      const installmentsCents = cardMovements
        .filter(
          (movement) =>
            installmentIds.has(movement.id) &&
            movement.date >= bill.startDate &&
            movement.date < bill.closingDate,
        )
        .reduce((sum, movement) => sum - movement.amountCents, 0);
      const provider = providerBills.find(
        (candidate) =>
          candidate.accountId === account.id &&
          monthOf(closingDateFromDue(toDateOnly(candidate.dueDate), days)) === bill.month,
      );
      // Installments the bank has not posted yet still belong to the open bill, and to the bill
      // that closed last until the bank reports it or its due date passes.
      const pending =
        bill.month === open
          ? (expected[1]?.totalCents ?? 0)
          : bill.month === previous && !provider && today <= nextBusinessDay(bill.dueDate)
            ? (expected[0]?.totalCents ?? 0)
            : 0;
      const base = {
        ...bill,
        derivedTotalCents: bill.totalCents,
        installmentsCents: installmentsCents + pending,
        pendingInstallmentsCents: pending,
        totalCents: bill.totalCents + pending,
        status: billStatus(bill, today, bill.totalCents + pending, bill.paidCents, paymentsTracked),
      };
      if (!provider) {
        return {
          ...base,
          source: 'DERIVED',
          minimumPaymentCents: null,
          financeChargesCents: 0,
          financeCharges: [],
        };
      }
      const totalCents = centsFromDb(provider.totalCents);
      return {
        ...base,
        source: 'PROVIDER',
        pendingInstallmentsCents: 0,
        totalCents,
        dueDate: toDateOnly(provider.dueDate),
        status: billStatus(bill, today, totalCents, bill.paidCents, paymentsTracked),
        minimumPaymentCents: nullableCentsFromDb(provider.minimumPaymentCents),
        financeChargesCents: centsFromDb(provider.financeChargesCents),
        financeCharges: Array.isArray(provider.financeCharges)
          ? (provider.financeCharges as unknown as FinanceCharge[])
          : [],
      };
    });

    // Months before the card's first movement are not bills, only empty slots.
    const firstUsed = bills.findIndex(
      (bill) =>
        bill.transactionCount > 0 ||
        bill.paidCents !== 0 ||
        bill.pendingInstallmentsCents !== 0 ||
        bill.source === 'PROVIDER',
    );
    bills.splice(0, firstUsed === -1 ? bills.length - 1 : firstUsed);

    const commitments = expected.slice(2);
    for (const commitment of commitments) {
      const period = billOfMonth(commitment.month, days);
      bills.push({
        ...period,
        status: 'FUTURE',
        source: 'PROJECTED',
        totalCents: commitment.totalCents,
        derivedTotalCents: commitment.totalCents,
        paidCents: 0,
        minimumPaymentCents: null,
        financeChargesCents: 0,
        financeCharges: [],
        installmentsCents: commitment.totalCents,
        pendingInstallmentsCents: commitment.totalCents,
        byCategory: [],
        transactionCount: 0,
      });
    }
    return {
      accountId: account.id,
      days,
      openMonth: open,
      bills,
      plans: accountPlans,
      commitments,
      limitUsedCents,
    };
  });
  return { accounts, states };
}

/** The bill a purchase on `date` lands in, for a card with known days. */
export function billMonthOf(date: DateOnly, days: CardDays): Month {
  return billForDate(date, days).month;
}

/**
 * Some banks (Inter) post an installment only after the bill it belongs to has closed, dated in
 * the next cycle. Its purchase says which bill it belongs to: there the closed bill's estimate
 * counted it, so the row counts there too, on the bill's last purchase day, instead of being
 * counted in the open bill as well. Only rows exactly one cycle late are moved.
 */
function billLateInstallments(
  movements: Map<string, CardMovement[]>,
  installmentRows: readonly InstallmentMovement[],
  plans: readonly InstallmentPlan[],
  daysByAccount: ReadonlyMap<string, CardDays | null>,
): void {
  const rowsById = new Map(installmentRows.map((row) => [row.id, row]));
  const billingDates = new Map<string, DateOnly>();
  for (const plan of plans) {
    const days = daysByAccount.get(plan.accountId);
    if (!days) continue;
    for (const id of plan.transactionIds) {
      const row = rowsById.get(id);
      if (!row) continue;
      const month = addMonths(plan.firstBillMonth, row.installmentNumber - 1);
      if (billForDate(row.date, days).month !== addMonths(month, 1)) continue;
      billingDates.set(id, addDays(billOfMonth(month, days).closingDate, -1));
    }
  }
  if (billingDates.size === 0) return;
  for (const list of movements.values()) {
    for (const movement of list) movement.date = billingDates.get(movement.id) ?? movement.date;
  }
}
