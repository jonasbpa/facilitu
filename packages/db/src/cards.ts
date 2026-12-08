import {
  addDays,
  addMonths,
  billForDate,
  billOfMonth,
  billStatus,
  type CardDays,
  cardCreditKind,
  carryOverpayments,
  daysBetween,
  isBillPaymentOutflow,
  isNotPaymentOperation,
  isStructuredCardPayment,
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
  connectionId?: string | null;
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
  // Every visible card is loaded even when only some are asked for: a bank payment that could
  // settle two cards must go to the same one whichever card is shown.
  const accounts = await tx.account.findMany({
    where: { workspaceId, type: 'CREDIT_CARD', archivedAt: null },
    orderBy: { name: 'asc' },
  });
  if (accounts.length === 0) return { accounts: [], states: [] };

  // Two years back covers 12 past bills and installment plans of up to 12 months begun before.
  const since = fromDateOnly(`${addMonths(monthOf(today), -(PAST_BILLS + 12))}-01`);
  const [rows, providerBills, bankPayments] = await Promise.all([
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
        status: true,
        providerCategory: true,
        operationType: true,
        category: { select: { key: true } },
      },
    }),
    tx.creditCardBill.findMany({
      where: { workspaceId, accountId: { in: accounts.map((account) => account.id) } },
    }),
    loadBankBillPayments(tx, workspaceId, since, today),
  ]);
  const { duplicates, replacements } = pendingPaymentDuplicates(rows);
  // The pair each card credit carries, inherited from the PENDING copy it replaced.
  const pairOf = new Map<string, string>();
  for (const row of rows) {
    const pairId = row.transferPairId ?? replacements.get(row.id)?.pairId ?? null;
    if (pairId && row.amountCents > 0n && !duplicates.has(row.id)) pairOf.set(row.id, pairId);
  }
  const debitDateOfPair = await loadPairedDebitDates(tx, workspaceId, [
    ...new Set(pairOf.values()),
  ]);

  const daysByAccount = new Map(accounts.map((account) => [account.id, daysOf(account)]));
  const installmentRows: InstallmentMovement[] = [];
  const movements = new Map<string, CardMovement[]>();
  for (const row of rows) {
    if (duplicates.has(row.id)) continue;
    const date = toDateOnly(row.date);
    const amountCents = centsFromDb(row.amountCents);
    const list = movements.get(row.accountId) ?? [];
    list.push({
      id: row.id,
      date,
      amountCents,
      // Only money arriving on the card pays a bill; what leaves it is always a charge. A credit
      // the bank tags as a bill payment counts even before an outflow pairs with it.
      isPayment:
        amountCents > 0 &&
        // A refund or cashback (ESTORNO, CASHBACK…) is never a payment, whatever its category.
        !isNotPaymentOperation(row) &&
        (pairOf.has(row.id) ||
          replacements.get(row.id)?.payment === true ||
          row.category?.key === 'card_payment' ||
          isStructuredCardPayment(row)),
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
  // A payment belongs to the bill that closed before the money left the bank, even when the
  // card side is dated later (Inter, or a debit on the 30th credited on the 2nd): the credit
  // takes the debit's date. An unpaired credit takes the date of the debit it accounts for.
  const unpairedCredits = [...movements.entries()].flatMap(([accountId, list]) =>
    list
      .filter((movement) => movement.isPayment && !pairOf.has(movement.id))
      .map((movement) => ({ ...movement, accountId })),
  );
  const { remaining: openBankPayments, debitDateOfCredit } = withoutCountedCredits(
    bankPayments,
    unpairedCredits,
    accounts,
  );
  for (const list of movements.values()) {
    for (const movement of list) {
      if (!movement.isPayment) continue;
      const pairId = pairOf.get(movement.id);
      const debitDate =
        (pairId ? debitDateOfPair.get(pairId) : undefined) ?? debitDateOfCredit.get(movement.id);
      if (debitDate && debitDate < movement.date) movement.date = debitDate;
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

  const evidence = assignBankPayments(states, accounts, openBankPayments, today);
  for (const state of states) {
    if (!state.days) continue;
    // The card's feed shows payments: then its past bills can be overdue. A bank debit only
    // vouches for the bill it paid, never for older bills of a feed without payments.
    const cardTracked = (movements.get(state.accountId) ?? []).some(
      (movement) => movement.isPayment,
    );
    const settled = state.bills.filter((bill) => bill.source !== 'PROJECTED');
    const paid = carryOverpayments(
      settled.map((bill) => ({
        totalCents: bill.totalCents,
        paidCents: bill.paidCents + (evidence.get(bill) ?? 0),
      })),
    );
    settled.forEach((bill, index) => {
      const tracked = cardTracked || (evidence.get(bill) ?? 0) > 0;
      bill.paidCents = paid[index] ?? bill.paidCents;
      bill.status = billStatus(
        bill,
        today,
        bill.totalCents,
        bill.paidCents,
        tracked,
        bill.minimumPaymentCents,
      );
    });
  }
  if (!accountIds) return { accounts, states };
  const wanted = new Set(accountIds);
  return {
    accounts: accounts.filter((account) => wanted.has(account.id)),
    states: states.filter((state) => wanted.has(state.accountId)),
  };
}

/** Days a bank can take to post the card side of a bill payment. */
const MAX_PAYMENT_LAG_DAYS = 5;
/** Rounding and IOF cents between a bill and what paid it. */
const AMOUNT_TOLERANCE_CENTS = 100;

interface BankBillPayment {
  id: string;
  accountId: string;
  date: DateOnly;
  /** Negative: money leaving the bank account. */
  amountCents: number;
  connectionId: string | null;
}

/**
 * Money that left one of the household's bank accounts to pay a card bill and has not paired
 * with a card credit yet (docs/architecture.md, "Card bill payments"). Only settled debits up
 * to `today`: a scheduled payment (PENDING) or one typed with a future date has not paid yet.
 */
async function loadBankBillPayments(
  tx: Tx,
  workspaceId: string,
  since: Date,
  today: DateOnly,
): Promise<BankBillPayment[]> {
  const rows = await tx.transaction.findMany({
    where: {
      workspaceId,
      account: { type: { not: 'CREDIT_CARD' } },
      amountCents: { lt: 0 },
      status: 'POSTED',
      transferPairId: null,
      isSplit: false,
      ignored: false,
      date: { gte: since, lte: fromDateOnly(today) },
      OR: [
        { providerCategory: { equals: 'Credit card payment', mode: 'insensitive' } },
        { category: { key: 'card_payment' } },
        { descriptionRaw: { contains: 'fat', mode: 'insensitive' } },
        { descriptionRaw: { contains: 'cart', mode: 'insensitive' } },
      ],
    },
    select: {
      id: true,
      accountId: true,
      date: true,
      amountCents: true,
      descriptionRaw: true,
      providerCategory: true,
      operationType: true,
      category: { select: { key: true } },
      account: { select: { connectionId: true } },
    },
  });
  // A settled debit whose PENDING copy already paired with a card credit is that same payment.
  const pairedPending = await tx.transaction.findMany({
    where: {
      workspaceId,
      account: { type: { not: 'CREDIT_CARD' } },
      amountCents: { lt: 0 },
      status: 'PENDING',
      transferPairId: { not: null },
      ignored: false,
      date: { gte: since },
    },
    select: { accountId: true, date: true, amountCents: true },
  });
  const usedCopies = new Set<number>();
  return rows
    .filter((row) => isBillPaymentOutflow({ ...row, categoryKey: row.category?.key ?? null }))
    .filter((row) => {
      const copy = pairedPending.findIndex(
        (other, index) =>
          !usedCopies.has(index) &&
          other.accountId === row.accountId &&
          other.amountCents === row.amountCents &&
          Math.abs(daysBetween(toDateOnly(other.date), toDateOnly(row.date))) <=
            MAX_PAYMENT_LAG_DAYS,
      );
      if (copy === -1) return true;
      usedCopies.add(copy);
      return false;
    })
    .map((row) => ({
      id: row.id,
      accountId: row.accountId,
      date: toDateOnly(row.date),
      amountCents: centsFromDb(row.amountCents),
      connectionId: row.account.connectionId,
    }));
}

/** Date of the bank-side leg of each transfer pair (the debit that paid a card). */
async function loadPairedDebitDates(
  tx: Tx,
  workspaceId: string,
  pairIds: readonly string[],
): Promise<Map<string, DateOnly>> {
  if (pairIds.length === 0) return new Map();
  const legs = await tx.transaction.findMany({
    where: { workspaceId, transferPairId: { in: [...pairIds] }, amountCents: { lt: 0 } },
    select: { transferPairId: true, date: true },
  });
  const dates = new Map<string, DateOnly>();
  for (const leg of legs) {
    if (leg.transferPairId) dates.set(leg.transferPairId, toDateOnly(leg.date));
  }
  return dates;
}

/**
 * PENDING credits on a card that the bank settled as another POSTED credit of the same amount
 * (C6: "Inclusao de Pagamento" PENDING, then "Pagamento recebido"). Only payment-like credits:
 * two purchases of the same amount are common, two payments of the same amount days apart are
 * the same payment, unless each paired with its own debit. PENDING and POSTED copies are matched
 * one to one as a maximum matching per card and amount, whatever order the rows come in. The
 * PENDING copy is dropped; its POSTED replacement inherits its pair id and, when the PENDING copy
 * counted as a payment, that it is one.
 */
function pendingPaymentDuplicates(
  rows: readonly {
    id: string;
    accountId: string;
    date: Date;
    amountCents: bigint;
    status: string;
    descriptionRaw: string;
    providerCategory: string | null;
    operationType: string | null;
    transferPairId: string | null;
    category: { key: string | null } | null;
  }[],
): {
  duplicates: Set<string>;
  replacements: Map<string, { pairId: string | null; payment: boolean }>;
} {
  type Row = (typeof rows)[number];
  const signals = (row: Row) => ({ ...row, categoryKey: row.category?.key ?? null });
  const paymentLike = rows
    .filter(
      (row) =>
        row.amountCents > 0n &&
        !isNotPaymentOperation(row) &&
        (row.transferPairId !== null || cardCreditKind(signals(row)) === 'PAYMENT'),
    )
    .sort((a, b) => a.date.getTime() - b.date.getTime() || a.id.localeCompare(b.id));
  const pending = paymentLike.filter((row) => row.status === 'PENDING');
  const posted = paymentLike.filter((row) => row.status === 'POSTED');
  const optionsOf = (row: Row) =>
    posted
      .filter(
        (other) =>
          // Two credits each paired with its own debit are two payments, not one replaced.
          (row.transferPairId === null || other.transferPairId === null) &&
          other.accountId === row.accountId &&
          other.amountCents === row.amountCents &&
          Math.abs(daysBetween(toDateOnly(other.date), toDateOnly(row.date))) <=
            MAX_PAYMENT_LAG_DAYS,
      )
      .sort(
        (a, b) =>
          Math.abs(a.date.getTime() - row.date.getTime()) -
            Math.abs(b.date.getTime() - row.date.getTime()) || a.id.localeCompare(b.id),
      );
  const pendingOf = new Map<string, Row>();
  const augment = (row: Row, seen: Set<string>): boolean => {
    for (const other of optionsOf(row)) {
      if (seen.has(other.id)) continue;
      seen.add(other.id);
      const current = pendingOf.get(other.id);
      if (current === undefined || augment(current, seen)) {
        pendingOf.set(other.id, row);
        return true;
      }
    }
    return false;
  };
  for (const row of pending) augment(row, new Set());

  const duplicates = new Set<string>();
  const replacements = new Map<string, { pairId: string | null; payment: boolean }>();
  for (const [postedId, row] of pendingOf) {
    const replacement = posted.find((other) => other.id === postedId);
    if (!replacement) continue;
    duplicates.add(row.id);
    replacements.set(postedId, {
      pairId: replacement.transferPairId ?? row.transferPairId,
      payment:
        row.transferPairId !== null ||
        row.category?.key === 'card_payment' ||
        isStructuredCardPayment(row),
    });
  }
  return { duplicates, replacements };
}

/**
 * Bank debits whose card credit already arrived but has not paired yet (matching runs after
 * every account is synced). Each credit accounts for one debit of its amount within a few days:
 * from the card's own bank login first, or from a login with no card of its own, never a debit
 * that is another card's own payment. Within each of those two tiers it is a maximum matching
 * (augmenting paths), so the nearest pair never leaves a credit and a debit both counted.
 * Returns the debits left and, for each credit, the date of the debit it accounts for.
 */
function withoutCountedCredits(
  payments: readonly BankBillPayment[],
  credits: readonly { id: string; accountId: string; date: DateOnly; amountCents: number }[],
  accounts: readonly CardAccountRow[],
): { remaining: BankBillPayment[]; debitDateOfCredit: Map<string, DateOnly> } {
  const connectionOf = new Map(accounts.map((account) => [account.id, account.connectionId]));
  const cardLogins = new Set(accounts.map((account) => account.connectionId).filter(Boolean));
  const ordered = [...credits].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  /** Debits a credit may account for in a tier, closest first. */
  const optionsOf = (credit: (typeof ordered)[number], sameLoginTier: boolean) => {
    const connectionId = connectionOf.get(credit.accountId) ?? null;
    return payments
      .filter((payment) => {
        if (credit.amountCents !== -payment.amountCents) return false;
        if (Math.abs(daysBetween(credit.date, payment.date)) > MAX_PAYMENT_LAG_DAYS) return false;
        const sameLogin = connectionId !== null && payment.connectionId === connectionId;
        if (sameLoginTier) return sameLogin;
        return !sameLogin && !(payment.connectionId && cardLogins.has(payment.connectionId));
      })
      .sort(
        (a, b) =>
          Math.abs(daysBetween(credit.date, a.date)) - Math.abs(daysBetween(credit.date, b.date)) ||
          a.date.localeCompare(b.date) ||
          a.id.localeCompare(b.id),
      );
  };
  const creditOfDebit = new Map<string, string>();
  const debitOfCredit = new Map<string, BankBillPayment>();
  for (const sameLoginTier of [true, false]) {
    const options = new Map(
      ordered
        .filter((credit) => !debitOfCredit.has(credit.id))
        .map((credit) => [credit.id, optionsOf(credit, sameLoginTier)]),
    );
    const owner = new Map<string, string>();
    const augment = (creditId: string, seen: Set<string>): boolean => {
      for (const payment of options.get(creditId) ?? []) {
        if (creditOfDebit.has(payment.id) || seen.has(payment.id)) continue;
        seen.add(payment.id);
        const current = owner.get(payment.id);
        if (current === undefined || augment(current, seen)) {
          owner.set(payment.id, creditId);
          return true;
        }
      }
      return false;
    };
    for (const creditId of options.keys()) augment(creditId, new Set());
    for (const [paymentId, creditId] of owner) {
      const payment = payments.find((each) => each.id === paymentId);
      if (!payment) continue;
      creditOfDebit.set(paymentId, creditId);
      debitOfCredit.set(creditId, payment);
    }
  }
  const debitDateOfCredit = new Map(
    [...debitOfCredit].map(([creditId, payment]) => [creditId, payment.date]),
  );
  return {
    remaining: payments.filter((payment) => !creditOfDebit.has(payment.id)),
    debitDateOfCredit,
  };
}

/**
 * Until the card side of a payment arrives (Inter posts it days later), the outflow from the
 * bank account pays the bill. An outflow pays the bill that closed before it, as card credits
 * do, or the next bill when paid ahead of its closing. From the card's own bank login any
 * amount counts (partial and minimum payments); from another bank only the bill's total, what
 * is left of it, or its minimum, so an unrelated payment never settles the wrong card. Each
 * outflow pays one bill; two cards with the same amount each take their own. What is left of a
 * bill always counts overpayments carried from older bills, card or bank side. Returns the
 * amount each bill receives.
 */
function assignBankPayments(
  states: readonly CardState[],
  accounts: readonly CardAccountRow[],
  payments: readonly BankBillPayment[],
  today: DateOnly,
): Map<CardBill, number> {
  const received = new Map<CardBill, number>();
  if (payments.length === 0) return received;
  const connectionOf = new Map(accounts.map((account) => [account.id, account.connectionId]));
  const settledOf = new Map<CardBill, CardBill[]>();
  for (const state of states) {
    const settled = state.bills.filter((bill) => bill.source !== 'PROJECTED');
    for (const bill of settled) settledOf.set(bill, settled);
  }
  /** What a bill has, with what older bills overpaid carried into it. */
  const paidOf = (bill: CardBill) => {
    const settled = settledOf.get(bill) ?? [bill];
    const carried = carryOverpayments(
      settled.map((each) => ({
        totalCents: each.totalCents,
        paidCents: each.paidCents + (received.get(each) ?? 0),
      })),
    );
    return carried[settled.indexOf(bill)] ?? bill.paidCents;
  };

  const edges: {
    payment: BankBillPayment;
    bill: CardBill;
    sameLogin: boolean;
    ahead: boolean;
    rank: number[];
  }[] = [];
  for (const state of states) {
    if (!state.days) continue;
    const connectionId = connectionOf.get(state.accountId) ?? null;
    for (const bill of state.bills) {
      if (bill.source === 'PROJECTED' || today < bill.startDate) continue;
      const nextClosing = billOfMonth(addMonths(bill.month, 1), state.days).closingDate;
      for (const payment of payments) {
        // From the cycle's start (paid ahead) until the next bill closes.
        if (payment.date < bill.startDate || payment.date >= nextClosing) continue;
        const amount = -payment.amountCents;
        const sameLogin = connectionId !== null && payment.connectionId === connectionId;
        if (!sameLogin && amount > bill.totalCents + AMOUNT_TOLERANCE_CENTS) continue;
        const ahead = payment.date < bill.closingDate;
        const exact = fitsBill(amount, bill, paidOf(bill));
        edges.push({
          payment,
          bill,
          sameLogin,
          ahead,
          rank: [
            sameLogin ? 0 : 1,
            // The bill that closed before the payment comes first, as for card credits; any
            // excess carries forward. Paying ahead only applies once that bill is paid.
            ahead ? 1 : 0,
            exact ? 0 : 1,
            Math.abs(daysBetween(bill.dueDate, payment.date)),
          ],
        });
      }
    }
  }
  edges.sort((a, b) => {
    for (let index = 0; index < a.rank.length; index += 1) {
      const diff = (a.rank[index] ?? 0) - (b.rank[index] ?? 0);
      if (diff !== 0) return diff;
    }
    return a.payment.id.localeCompare(b.payment.id) || a.bill.month.localeCompare(b.bill.month);
  });
  const used = new Set<string>();
  // Another bank's payment may only fit once an earlier one left the right remainder (minimum,
  // then the rest): go over the candidates until nothing more is assigned.
  for (let changed = true; changed;) {
    changed = false;
    for (const { payment, bill, sameLogin, ahead } of edges) {
      if (used.has(payment.id)) continue;
      const paid = paidOf(bill);
      // A same-login debit paid ahead is kept even when the bill owes nothing yet: like a card
      // credit, it carries forward.
      if (paid >= bill.totalCents - AMOUNT_TOLERANCE_CENTS && !(sameLogin && ahead)) continue;
      if (!sameLogin && !fitsBill(-payment.amountCents, bill, paid)) continue;
      used.add(payment.id);
      received.set(bill, (received.get(bill) ?? 0) - payment.amountCents);
      changed = true;
    }
  }
  return received;
}

/** Whether an amount is the bill's total, what is left of it, or its minimum payment. */
function fitsBill(amountCents: number, bill: CardBill, paidCents: number): boolean {
  const near = (target: number | null) =>
    target !== null && target > 0 && Math.abs(amountCents - target) <= AMOUNT_TOLERANCE_CENTS;
  return (
    near(bill.totalCents) || near(bill.totalCents - paidCents) || near(bill.minimumPaymentCents)
  );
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
