import {
  addDays,
  addMonths,
  billForDate,
  billOfMonth,
  billStatus,
  type CardDays,
  cardCreditKind,
  carryOverpayments,
  isStructuredCardPayment,
  matchCopies,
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
        externalId: true,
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
        replacedById: true,
        hiddenBySync: true,
        categorySource: true,
        category: { select: { key: true } },
      },
    }),
    tx.creditCardBill.findMany({
      where: { workspaceId, accountId: { in: accounts.map((account) => account.id) } },
    }),
  ]);
  // Money dated after today (a scheduled payment, a PENDING credit ahead of time) has not
  // moved yet: it neither pays nor reduces a bill.
  const current = rows.filter((row) => !(row.amountCents > 0n && toDateOnly(row.date) > today));
  const pairIds = [
    ...new Set(current.flatMap((row) => (row.transferPairId ? [row.transferPairId] : []))),
  ];
  const debitOfPair = await loadPairedDebits(tx, workspaceId, pairIds);
  const loginOf = new Map(accounts.map((account) => [account.id, account.connectionId ?? null]));

  const daysByAccount = new Map(accounts.map((account) => [account.id, daysOf(account)]));
  const installmentRows: InstallmentMovement[] = [];
  const movements = new Map<string, CardMovement[]>();
  /** Counted payments, for the PENDING/POSTED copy check below. */
  const payments: (CardMovement & {
    accountId: string;
    paired: boolean;
    status: string;
    shown: boolean;
  })[] = [];
  for (const row of current) {
    const date = toDateOnly(row.date);
    const amountCents = centsFromDb(row.amountCents);
    const list = movements.get(row.accountId) ?? [];
    movements.set(row.accountId, list);
    if (amountCents > 0) {
      // A credit settles a bill only on strong evidence (docs/architecture.md): it paired with
      // a bill payment of the card's own bank login whose money already left, or the bank posts
      // it as a payment (operation, "Credit card payment", "Transfer - Internal"), or a person
      // categorised it as one. A refund never pays. A payment shown only by its text, a PENDING
      // credit nobody paired, or a pair whose debit is still scheduled is not confirmed: it
      // stays out of the bill, neither payment nor charge.
      const kind = cardCreditKind({ ...row, categoryKey: row.category?.key ?? null });
      // Only a pair with a bill payment of the card's own bank login is evidence: an older
      // match with another login's money (a savings box, a Pix) proves nothing.
      const debit = row.transferPairId ? debitOfPair.get(row.transferPairId) : undefined;
      const login = loginOf.get(row.accountId) ?? null;
      const ownDebit = debit !== undefined && login !== null && debit.connectionId === login;
      const debitDate = ownDebit ? debit.date : undefined;
      const paired = ownDebit && debit.date <= today;
      const scheduled = ownDebit && debit.date > today;
      const chosen = row.category?.key === 'card_payment' && row.categorySource === 'USER';
      const confirmed =
        kind !== 'NOT_PAYMENT' &&
        !scheduled &&
        (paired || (row.status === 'POSTED' && (isStructuredCardPayment(row) || chosen)));
      if (confirmed) {
        // A payment belongs to the bill that closed before the money left the bank.
        const movement = {
          id: row.id,
          date: paired && debitDate ? debitDate : date,
          amountCents,
          isPayment: true,
          categoryId: row.categoryId,
        };
        list.push(movement);
        payments.push({
          ...movement,
          accountId: row.accountId,
          paired,
          status: row.status,
          shown: row.replacedById !== null && !row.hiddenBySync,
        });
        continue;
      }
      if (kind === 'PAYMENT' || scheduled) continue;
      list.push({ id: row.id, date, amountCents, isPayment: false, categoryId: row.categoryId });
      continue;
    }
    list.push({ id: row.id, date, amountCents, isPayment: false, categoryId: row.categoryId });
    const parsed =
      row.installmentNumber && row.totalInstallments
        ? { number: row.installmentNumber, total: row.totalInstallments }
        : parseInstallment(row.descriptionRaw);
    if (parsed) {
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
  // The bank may return one payment twice, PENDING and POSTED: a PENDING copy that paired and an
  // unpaired POSTED copy the bank tags as a payment are one payment, counted once (the pair).
  const copies = matchCopies(
    payments.filter((payment) => payment.status === 'PENDING' && payment.paired),
    payments.filter((payment) => payment.status === 'POSTED' && !payment.paired && !payment.shown),
    { days: MAX_PAYMENT_LAG_DAYS },
  );
  const dropped = new Set(copies.values());
  if (dropped.size > 0) {
    for (const [accountId, list] of movements) {
      movements.set(
        accountId,
        list.filter((movement) => !dropped.has(movement.id)),
      );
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
        status: billStatus(bill, today, bill.totalCents + pending, bill.paidCents, {
          onTimePaidCents: bill.paidOnTimeCents,
        }),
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
      // The bank's due date, not the card's usual one, decides what was paid on time.
      const dueDate = toDateOnly(provider.dueDate);
      const lastOnTime = nextBusinessDay(dueDate);
      const nextClosing = billOfMonth(addMonths(bill.month, 1), days).closingDate;
      const paidOnTimeCents = cardMovements
        .filter(
          (movement) =>
            movement.isPayment &&
            movement.date >= bill.closingDate &&
            movement.date < nextClosing &&
            movement.date <= lastOnTime,
        )
        .reduce((sum, movement) => sum + movement.amountCents, 0);
      return {
        ...base,
        source: 'PROVIDER',
        pendingInstallmentsCents: 0,
        totalCents,
        dueDate,
        paidOnTimeCents,
        status: billStatus({ ...bill, dueDate }, today, totalCents, bill.paidCents, {
          onTimePaidCents: paidOnTimeCents,
        }),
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
        paidOnTimeCents: 0,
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

  // Payments the bank lists on its bills (Pluggy payments[]) that no counted card credit shows.
  const listed = new Map<CardBill, { amountCents: number; onTimeCents: number }>();
  for (const state of states) {
    for (const listing of providerListings(state, providerBills, rows, movements, today)) {
      const bill = billInWindow(state, listing.date);
      if (!bill) continue;
      const entry = listed.get(bill) ?? { amountCents: 0, onTimeCents: 0 };
      entry.amountCents += listing.amountCents;
      if (listing.date <= nextBusinessDay(bill.dueDate)) entry.onTimeCents += listing.amountCents;
      listed.set(bill, entry);
    }
  }
  for (const state of states) {
    if (!state.days) continue;
    const settled = state.bills.filter((bill) => bill.source !== 'PROJECTED');
    const own = settled.map((bill) => bill.paidCents + (listed.get(bill)?.amountCents ?? 0));
    const paid = carryOverpayments(
      settled.map((bill, index) => ({ totalCents: bill.totalCents, paidCents: own[index] ?? 0 })),
    );
    settled.forEach((bill, index) => {
      const total = paid[index] ?? bill.paidCents;
      // Carried from older bills means paid before this one closed: on time.
      const carriedIn = Math.max(0, total - (own[index] ?? 0));
      const onTime = Math.min(
        total,
        bill.paidOnTimeCents + (listed.get(bill)?.onTimeCents ?? 0) + carriedIn,
      );
      bill.paidCents = total;
      bill.paidOnTimeCents = onTime;
      bill.status = billStatus(bill, today, bill.totalCents, total, {
        minimumPaymentCents: bill.minimumPaymentCents,
        onTimePaidCents: onTime,
      });
    });
  }
  return { accounts, states };
}

/** Days apart two records of one payment may be (a PENDING and a POSTED copy, a listing). */
const MAX_PAYMENT_LAG_DAYS = 5;

/** The bank-side leg of each transfer pair (the debit that paid a card): date and bank login. */
async function loadPairedDebits(
  tx: Tx,
  workspaceId: string,
  pairIds: readonly string[],
): Promise<Map<string, { date: DateOnly; connectionId: string | null }>> {
  if (pairIds.length === 0) return new Map();
  const legs = await tx.transaction.findMany({
    where: { workspaceId, transferPairId: { in: [...pairIds] }, amountCents: { lt: 0 } },
    select: { transferPairId: true, date: true, account: { select: { connectionId: true } } },
  });
  const debits = new Map<string, { date: DateOnly; connectionId: string | null }>();
  for (const leg of legs) {
    if (!leg.transferPairId) continue;
    debits.set(leg.transferPairId, {
      date: toDateOnly(leg.date),
      connectionId: leg.account.connectionId,
    });
  }
  return debits;
}

interface Listing {
  id: string;
  accountId: string;
  date: DateOnly;
  amountCents: number;
}

/**
 * Payments the bank lists on a card's bills (Pluggy's `payments[]`): strong evidence that the
 * card was paid on that date. Only those dated up to today that land in a bill the card shows,
 * and not already shown by the card itself: a card transaction with the listing's own id, or
 * a counted payment credit of the same amount a few days apart (one to one).
 */
function providerListings(
  state: CardState,
  providerBills: readonly { accountId: string; payments: unknown }[],
  rows: readonly { accountId: string; externalId: string | null }[],
  movements: ReadonlyMap<string, readonly CardMovement[]>,
  today: DateOnly,
): Listing[] {
  if (!state.days) return [];
  const reported = new Map<string, Listing>();
  for (const bill of providerBills) {
    if (bill.accountId !== state.accountId || !Array.isArray(bill.payments)) continue;
    for (const entry of bill.payments) {
      const payment = providerPaymentOf(entry);
      if (!payment || payment.date > today || !billInWindow(state, payment.date)) continue;
      reported.set(payment.id, { ...payment, accountId: state.accountId });
    }
  }
  if (reported.size === 0) return [];
  const ownIds = new Set(
    rows.flatMap((row) =>
      row.accountId === state.accountId && row.externalId ? [row.externalId] : [],
    ),
  );
  const listings = [...reported.values()].filter((listing) => !ownIds.has(listing.id));
  const counted = (movements.get(state.accountId) ?? [])
    .filter((movement) => movement.isPayment)
    .map((movement) => ({ ...movement, accountId: state.accountId }));
  const shown = new Set(matchCopies(listings, counted, { days: MAX_PAYMENT_LAG_DAYS }).keys());
  return listings.filter((listing) => !shown.has(listing.id));
}

/** The bill (not projected) whose payment window holds `date`: from its closing to the next. */
function billInWindow(state: CardState, date: DateOnly): CardBill | undefined {
  const days = state.days;
  if (!days) return undefined;
  return state.bills.find((bill) => {
    if (bill.source === 'PROJECTED') return false;
    const nextClosing = billOfMonth(addMonths(bill.month, 1), days).closingDate;
    return date >= bill.closingDate && date < nextClosing;
  });
}

/** A provider bill payment as stored (`{ externalId, date, amountCents }`), or null. */
function providerPaymentOf(
  entry: unknown,
): { id: string; date: DateOnly; amountCents: number } | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const { externalId, date, amountCents } = entry as Record<string, unknown>;
  if (typeof externalId !== 'string' || typeof date !== 'string') return null;
  if (typeof amountCents !== 'number' || amountCents <= 0) return null;
  return { id: externalId, date: date.slice(0, 10), amountCents };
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
