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
  isExternalBillPayment,
  isStructuredCardPayment,
  sameOutflow,
  matchCopies,
  minCostMaxMatching,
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
  paidToleranceCents,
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
        replacedById: true,
        hiddenBySync: true,
        categorySource: true,
        category: { select: { key: true } },
      },
    }),
    tx.creditCardBill.findMany({
      where: { workspaceId, accountId: { in: accounts.map((account) => account.id) } },
    }),
    loadBankBillPayments(tx, workspaceId, since, today),
  ]);
  // Money dated after today (a scheduled payment, a PENDING credit ahead of time) has not
  // moved yet: it neither pays nor reduces a bill.
  const current = rows.filter((row) => !(row.amountCents > 0n && toDateOnly(row.date) > today));
  const { duplicates, replacements } = pendingPaymentDuplicates(current);
  // The pair each card credit carries, inherited from the PENDING copy it replaced.
  const pairOf = new Map<string, string>();
  for (const row of current) {
    const pairId = row.transferPairId ?? replacements.get(row.id)?.pairId ?? null;
    if (pairId && row.amountCents > 0n && !duplicates.has(row.id)) pairOf.set(row.id, pairId);
  }
  const debitDateOfPair = await loadPairedDebitDates(tx, workspaceId, [
    ...new Set(pairOf.values()),
  ]);
  // A pair whose debit is scheduled after today has paid nothing yet, and nothing else about
  // that credit (its category, a copy of it) may count it before the debit settles.
  const scheduled = new Set<string>();
  for (const [rowId, pairId] of pairOf) {
    const debitDate = debitDateOfPair.get(pairId);
    if (debitDate && debitDate > today) {
      pairOf.delete(rowId);
      scheduled.add(rowId);
    }
  }
  /** PENDING credits that only count once a present bank debit stands for them. */
  const provisional = new Set<string>();

  const daysByAccount = new Map(accounts.map((account) => [account.id, daysOf(account)]));
  const installmentRows: InstallmentMovement[] = [];
  const movements = new Map<string, CardMovement[]>();
  for (const row of current) {
    if (duplicates.has(row.id)) continue;
    const date = toDateOnly(row.date);
    const amountCents = centsFromDb(row.amountCents);
    const list = movements.get(row.accountId) ?? [];
    if (amountCents > 0) {
      // One classification for the whole credit: a refund (ESTORNO, "Estorno …") is never a
      // payment, even with an old pair; a payment shown by its structured fields, a pair or a
      // confirmed copy counts; a payment shown by its text alone (C6 "Inclusao de Pagamento",
      // Inter "PAGAMENTO ON LINE") is unconfirmed until it pairs, and stays out of the bill.
      const kind = cardCreditKind({ ...row, categoryKey: row.category?.key ?? null });
      if (scheduled.has(row.id) && kind !== 'NOT_PAYMENT') continue;
      const confirmed =
        kind !== 'NOT_PAYMENT' &&
        (pairOf.has(row.id) ||
          replacements.get(row.id)?.payment === true ||
          row.category?.key === 'card_payment' ||
          isStructuredCardPayment(row));
      if (!confirmed && kind === 'PAYMENT') continue;
      // A PENDING credit without a settled pair is the bank's promise: it pays a bill only once
      // a debit that already left a bank account stands for it.
      if (confirmed && row.status === 'PENDING' && !pairOf.has(row.id)) provisional.add(row.id);
      list.push({
        id: row.id,
        date,
        amountCents,
        isPayment: confirmed,
        categoryId: row.categoryId,
      });
      movements.set(row.accountId, list);
      continue;
    }
    list.push({ id: row.id, date, amountCents, isPayment: false, categoryId: row.categoryId });
    movements.set(row.accountId, list);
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
  // A payment belongs to the bill that closed before the money left the bank, whatever date
  // the card side carries (Inter posts it later; a credit can also be dated before its debit):
  // the credit takes its debit's date. An unpaired credit takes the date of the debit it
  // accounts for.
  //
  // Who owns each piece of evidence is decided once, strongest first: the bank's list of
  // payments on a card's bills (Pluggy payments[]) claims the debit that made it, then confirms
  // a PENDING credit; only then do unpaired credits and debits account for each other.
  const listings = providerListings(providerBills, movements, provisional, daysByAccount, today);
  const { claims, remaining: unclaimedDebits } = claimListedDebits(
    listings,
    bankPayments,
    accounts,
  );
  // A listing and its PENDING copy on the card are one payment: with a claimed debit, the
  // listing counts on the debit's date and the copy is dropped; without one, the copy counts,
  // on the date the bank says it was paid.
  const copyOf = matchListingsToProvisional(listings, movements, provisional);
  const confirmedByBank = new Map<string, DateOnly>();
  const absorbed = new Set<string>();
  for (const listing of listings) {
    const credit = copyOf.get(listing.id);
    if (!credit) continue;
    listing.confirms = credit;
    if (claims.has(listing.id)) absorbed.add(credit);
    else confirmedByBank.set(credit, listing.date);
  }
  const unpairedCredits = [...movements.entries()].flatMap(([accountId, list]) =>
    list
      .filter(
        (movement) =>
          movement.isPayment &&
          !pairOf.has(movement.id) &&
          !confirmedByBank.has(movement.id) &&
          !absorbed.has(movement.id),
      )
      .map((movement) => ({ ...movement, accountId })),
  );
  const { remaining: openBankPayments, debitDateOfCredit } = withoutCountedCredits(
    unclaimedDebits,
    unpairedCredits,
    accounts,
  );
  for (const [accountId, list] of movements) {
    movements.set(
      accountId,
      list.filter(
        (movement) =>
          !absorbed.has(movement.id) &&
          (!provisional.has(movement.id) ||
            debitDateOfCredit.has(movement.id) ||
            confirmedByBank.has(movement.id)),
      ),
    );
  }
  for (const list of movements.values()) {
    for (const movement of list) {
      if (!movement.isPayment) continue;
      const pairId = pairOf.get(movement.id);
      const debitDate =
        (pairId ? debitDateOfPair.get(pairId) : undefined) ??
        debitDateOfCredit.get(movement.id) ??
        confirmedByBank.get(movement.id);
      if (debitDate) movement.date = debitDate;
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
        status: billStatus(
          bill,
          today,
          bill.totalCents + pending,
          bill.paidCents,
          paymentsTracked,
          {
            onTimePaidCents: bill.paidOnTimeCents,
          },
        ),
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
        status: billStatus(
          { ...bill, dueDate },
          today,
          totalCents,
          bill.paidCents,
          paymentsTracked,
          {
            onTimePaidCents: paidOnTimeCents,
          },
        ),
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

  // The bank's own list of payments first: a debit it names belongs to that card, so the
  // fallback never gives the same money to another card too.
  const evidence = new Map<CardBill, Received>();
  // Listed payments: a claimed debit counts on its own date, the others on the listed date.
  const stateOf = new Map(states.map((state) => [state.accountId, state]));
  const unplaced: BankBillPayment[] = [];
  for (const listing of listings) {
    const claimed = claims.get(listing.id);
    // A listing that confirmed a PENDING credit is that credit, already counted.
    if (listing.confirms && !claimed) continue;
    const state = stateOf.get(listing.accountId);
    const date = claimed?.date ?? listing.date;
    const bill = state ? billInWindow(state, date) : undefined;
    if (bill) receive(evidence, bill, date, listing.amountCents);
    // No bill of this card to put it in: the debit is not this card's to keep.
    else if (claimed) unplaced.push(claimed);
  }
  assignBankPayments(states, accounts, [...openBankPayments, ...unplaced], today, evidence);
  for (const state of states) {
    if (!state.days) continue;
    // The card's feed shows payments: then its past bills can be overdue. A bank debit only
    // vouches for the bill it paid, never for older bills of a feed without payments.
    const cardTracked = (movements.get(state.accountId) ?? []).some(
      (movement) => movement.isPayment,
    );
    const settled = state.bills.filter((bill) => bill.source !== 'PROJECTED');
    const own = settled.map((bill) => bill.paidCents + (evidence.get(bill)?.amountCents ?? 0));
    const paid = carryOverpayments(
      settled.map((bill, index) => ({ totalCents: bill.totalCents, paidCents: own[index] ?? 0 })),
    );
    settled.forEach((bill, index) => {
      const received = evidence.get(bill);
      const tracked = cardTracked || (received?.amountCents ?? 0) > 0;
      const total = paid[index] ?? bill.paidCents;
      // Carried from older bills means paid before this one closed: on time.
      const carriedIn = Math.max(0, total - (own[index] ?? 0));
      const onTime = Math.min(
        total,
        bill.paidOnTimeCents + (received?.onTimeCents ?? 0) + carriedIn,
      );
      bill.paidCents = total;
      bill.paidOnTimeCents = onTime;
      bill.status = billStatus(bill, today, bill.totalCents, total, tracked, {
        minimumPaymentCents: bill.minimumPaymentCents,
        onTimePaidCents: onTime,
      });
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
  /** Can pay another bank's bill (a boleto, an explicit Pix/TED bill payment). */
  external: boolean;
}

/**
 * Money that left one of the household's bank accounts to pay a card bill and has not paired
 * with a card credit yet (docs/architecture.md, "Card bill payments"). Only settled debits up
 * to `today`: a scheduled payment (PENDING) or one typed with a future date has not paid yet.
 * A settled debit whose PENDING copy already paired with a card credit is that same payment;
 * each PENDING copy accounts for one settled debit.
 */
async function loadBankBillPayments(
  tx: Tx,
  workspaceId: string,
  since: Date,
  today: DateOnly,
): Promise<BankBillPayment[]> {
  const [rows, pairedPending] = await Promise.all([
    tx.transaction.findMany({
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
        merchantKey: true,
        providerCategory: true,
        operationType: true,
        category: { select: { key: true } },
        account: { select: { connectionId: true } },
      },
    }),
    tx.transaction.findMany({
      where: {
        workspaceId,
        account: { type: { not: 'CREDIT_CARD' } },
        amountCents: { lt: 0 },
        status: 'PENDING',
        transferPairId: { not: null },
        ignored: false,
        date: { gte: since, lte: fromDateOnly(today) },
      },
      select: {
        id: true,
        accountId: true,
        date: true,
        amountCents: true,
        transferPairId: true,
        replacedById: true,
        hiddenBySync: true,
        descriptionRaw: true,
        merchantKey: true,
        providerCategory: true,
        operationType: true,
        category: { select: { key: true } },
      },
    }),
  ]);
  const signalsOf = (row: (typeof rows)[number] | (typeof pairedPending)[number]) => ({
    ...row,
    categoryKey: row.category?.key ?? null,
  });
  const billPayments = rows.filter((row) => isBillPaymentOutflow(signalsOf(row)));
  // Only a PENDING bill payment that paired with a card credit stands for a settled one.
  // A PENDING debit a person showed again (still marked, not hidden by the sync) is theirs:
  // it never stands for a settled one.
  const pendingPayments = pairedPending.filter(
    (row) =>
      isBillPaymentOutflow(signalsOf(row)) && !(row.replacedById !== null && !row.hiddenBySync),
  );
  const cardLegs = pendingPayments.length
    ? await tx.transaction.findMany({
        where: {
          workspaceId,
          transferPairId: { in: pendingPayments.flatMap((row) => row.transferPairId ?? []) },
          account: { type: 'CREDIT_CARD' },
        },
        select: { transferPairId: true },
      })
    : [];
  const paidCards = new Set(cardLegs.map((leg) => leg.transferPairId));
  const asCopy = (row: (typeof rows)[number] | (typeof pairedPending)[number]) => ({
    ...signalsOf(row),
    date: toDateOnly(row.date),
    amountCents: centsFromDb(row.amountCents),
  });
  const copies = matchCopies(
    pendingPayments.filter((row) => paidCards.has(row.transferPairId)).map(asCopy),
    billPayments.map(asCopy),
    { days: MAX_PAYMENT_LAG_DAYS, allow: sameOutflow },
  );
  const settledCopies = new Set(copies.values());
  return billPayments
    .filter((row) => !settledCopies.has(row.id))
    .map((row) => ({
      id: row.id,
      accountId: row.accountId,
      date: toDateOnly(row.date),
      amountCents: centsFromDb(row.amountCents),
      connectionId: row.account.connectionId,
      external: isExternalBillPayment(signalsOf(row)),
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
 * the same payment, unless each paired with its own debit. The same one-to-one reconciliation
 * transfer matching uses (`matchCopies`), whatever order the rows come in. A copy a person
 * showed again after the sync hid it is theirs and never dropped. The PENDING copy is dropped;
 * its POSTED replacement inherits its pair id and, when the PENDING copy counted as a payment,
 * that it is one.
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
    replacedById: string | null;
    hiddenBySync: boolean;
    category: { key: string | null } | null;
  }[],
): {
  duplicates: Set<string>;
  replacements: Map<string, { pairId: string | null; payment: boolean }>;
} {
  type Row = (typeof rows)[number];
  const signals = (row: Row) => ({ ...row, categoryKey: row.category?.key ?? null });
  const paymentLike = rows.filter(
    (row) =>
      row.amountCents > 0n &&
      cardCreditKind(signals(row)) !== 'NOT_PAYMENT' &&
      (row.transferPairId !== null || cardCreditKind(signals(row)) === 'PAYMENT'),
  );
  const copyOf = (row: Row) => ({
    ...row,
    date: toDateOnly(row.date),
    amountCents: centsFromDb(row.amountCents),
  });
  // Visible and still marked: a person showed it again.
  const shown = (row: Row) => row.replacedById !== null && !row.hiddenBySync;
  const byId = new Map(paymentLike.map((row) => [row.id, row]));
  const pairs = matchCopies(
    paymentLike.filter((row) => row.status === 'PENDING' && !shown(row)).map(copyOf),
    paymentLike.filter((row) => row.status === 'POSTED').map(copyOf),
    {
      days: MAX_PAYMENT_LAG_DAYS,
      // Two credits each paired with its own debit are two payments, not one replaced.
      allow: (pending, posted) => pending.transferPairId === null || posted.transferPairId === null,
    },
  );

  const duplicates = new Set<string>();
  const replacements = new Map<string, { pairId: string | null; payment: boolean }>();
  for (const [pendingId, postedId] of pairs) {
    const row = byId.get(pendingId);
    const replacement = byId.get(postedId);
    if (!row || !replacement) continue;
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
 * that is another card's own payment. A minimum-cost maximum matching per amount, so the
 * nearest pair never leaves a credit and a debit both counted. Returns the debits left and, for
 * each credit, the date of the debit it accounts for.
 */
function withoutCountedCredits(
  payments: readonly BankBillPayment[],
  credits: readonly { id: string; accountId: string; date: DateOnly; amountCents: number }[],
  accounts: readonly CardAccountRow[],
): { remaining: BankBillPayment[]; debitDateOfCredit: Map<string, DateOnly> } {
  const connectionOf = new Map(accounts.map((account) => [account.id, account.connectionId]));
  const cardLogins = new Set(accounts.map((account) => account.connectionId).filter(Boolean));
  const byAmount = new Map<number, BankBillPayment[]>();
  for (const payment of payments) {
    const list = byAmount.get(-payment.amountCents) ?? [];
    list.push(payment);
    byAmount.set(-payment.amountCents, list);
  }
  const paymentById = new Map(payments.map((payment) => [payment.id, payment]));
  const edges = credits.flatMap((credit) => {
    const connectionId = connectionOf.get(credit.accountId) ?? null;
    return (byAmount.get(credit.amountCents) ?? []).flatMap((payment) => {
      const distance = Math.abs(daysBetween(credit.date, payment.date));
      if (distance > MAX_PAYMENT_LAG_DAYS) return [];
      const sameLogin = connectionId !== null && payment.connectionId === connectionId;
      // Another card's own debit never stands for this card's credit, unless it is the kind of
      // debit that pays another bank's bill (the same rule transfer matching uses).
      if (
        !sameLogin &&
        payment.connectionId &&
        cardLogins.has(payment.connectionId) &&
        !payment.external
      ) {
        return [];
      }
      return [{ left: credit.id, right: payment.id, cost: (sameLogin ? 0 : 1000) + distance }];
    });
  });
  const debitDateOfCredit = new Map<string, DateOnly>();
  const counted = new Set<string>();
  for (const [creditId, paymentId] of minCostMaxMatching(edges)) {
    const payment = paymentById.get(paymentId);
    if (!payment) continue;
    counted.add(paymentId);
    debitDateOfCredit.set(creditId, payment.date);
  }
  return {
    remaining: payments.filter((payment) => !counted.has(payment.id)),
    debitDateOfCredit,
  };
}

/** What bank-side evidence gives one bill. */
interface Received {
  amountCents: number;
  /** The part paid by the due date (next business day included). */
  onTimeCents: number;
  /** Each payment, to tell them from the same payment reported elsewhere. */
  payments: { date: DateOnly; amountCents: number }[];
}

function receive(
  received: Map<CardBill, Received>,
  bill: CardBill,
  date: DateOnly,
  amountCents: number,
): void {
  const current = received.get(bill) ?? { amountCents: 0, onTimeCents: 0, payments: [] };
  current.amountCents += amountCents;
  if (date <= nextBusinessDay(bill.dueDate)) current.onTimeCents += amountCents;
  current.payments.push({ date, amountCents });
  received.set(bill, current);
}

/**
 * Until the card side of a payment arrives (Inter posts it days later), the outflow from the
 * bank account pays the bill. An outflow pays the bill that closed before it, as card credits
 * do, or the next bill when paid ahead of its closing. From the card's own bank login any
 * amount counts (partial and minimum payments); from another bank only the bill's total, what
 * is left of it, or its minimum, so an unrelated payment never settles the wrong card. Each
 * outflow pays one bill. What is left of a bill always counts overpayments carried from older
 * bills, card or bank side.
 *
 * Three steps: own-login debits in preference order; then another bank's exact payments as a
 * maximum assignment, so one payment taking the wrong bill never strands another that only fits
 * there; then payments that only fit once an earlier one left the right remainder (minimum,
 * then the rest). Ambiguous payments that fit nothing stay out.
 */
function assignBankPayments(
  states: readonly CardState[],
  accounts: readonly CardAccountRow[],
  payments: readonly BankBillPayment[],
  today: DateOnly,
  received: Map<CardBill, Received>,
): Map<CardBill, Received> {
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
        paidCents: each.paidCents + (received.get(each)?.amountCents ?? 0),
      })),
    );
    return carried[settled.indexOf(bill)] ?? bill.paidCents;
  };

  interface Candidate {
    payment: BankBillPayment;
    bill: CardBill;
    sameLogin: boolean;
    ahead: boolean;
    rank: number[];
  }
  const candidates: Candidate[] = [];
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
        candidates.push({
          payment,
          bill,
          sameLogin,
          ahead,
          rank: [
            // The bill that closed before the payment comes first, as for card credits; any
            // excess carries forward. Paying ahead only applies once that bill is paid.
            ahead ? 1 : 0,
            fitsBill(amount, bill, paidOf(bill)) ? 0 : 1,
            Math.abs(daysBetween(bill.dueDate, payment.date)),
          ],
        });
      }
    }
  }
  const byRank = (a: Candidate, b: Candidate) => {
    for (let index = 0; index < a.rank.length; index += 1) {
      const diff = (a.rank[index] ?? 0) - (b.rank[index] ?? 0);
      if (diff !== 0) return diff;
    }
    return a.payment.id.localeCompare(b.payment.id) || a.bill.month.localeCompare(b.bill.month);
  };
  const used = new Set<string>();
  const take = (candidate: Candidate) => {
    used.add(candidate.payment.id);
    receive(received, candidate.bill, candidate.payment.date, -candidate.payment.amountCents);
  };

  // 1. The card's own login.
  for (const candidate of candidates.filter((each) => each.sameLogin).sort(byRank)) {
    if (used.has(candidate.payment.id)) continue;
    // A debit paid ahead is kept even when the bill owes nothing yet: it carries forward.
    if (settled(candidate.bill, paidOf(candidate.bill))) {
      if (!candidate.ahead) continue;
    }
    take(candidate);
  }

  // 2. Another bank's exact payments, assigned together.
  const external = candidates.filter((each) => !each.sameLogin && !used.has(each.payment.id));
  const billKey = new Map<CardBill, string>();
  const billOfKey = new Map<string, CardBill>();
  for (const candidate of external) {
    if (billKey.has(candidate.bill)) continue;
    const key = `bill:${String(billKey.size)}`;
    billKey.set(candidate.bill, key);
    billOfKey.set(key, candidate.bill);
  }
  const exactEdges = external.flatMap((candidate) => {
    const paid = paidOf(candidate.bill);
    if (settled(candidate.bill, paid)) return [];
    if (!fitsBill(-candidate.payment.amountCents, candidate.bill, paid)) return [];
    const [ahead = 0, , distance = 0] = candidate.rank;
    return [
      {
        left: candidate.payment.id,
        right: billKey.get(candidate.bill) ?? '',
        cost: ahead * 1000 + distance,
      },
    ];
  });
  const paymentById = new Map(payments.map((payment) => [payment.id, payment]));
  for (const [paymentId, key] of minCostMaxMatching(exactEdges)) {
    const payment = paymentById.get(paymentId);
    const bill = billOfKey.get(key);
    if (!payment || !bill) continue;
    used.add(paymentId);
    receive(received, bill, payment.date, -payment.amountCents);
  }

  // 3. Payments that fit once an earlier one left the right remainder.
  const rest = external.filter((each) => !used.has(each.payment.id)).sort(byRank);
  for (let changed = true; changed;) {
    changed = false;
    for (const candidate of rest) {
      if (used.has(candidate.payment.id)) continue;
      const paid = paidOf(candidate.bill);
      if (settled(candidate.bill, paid)) continue;
      if (!fitsBill(-candidate.payment.amountCents, candidate.bill, paid)) continue;
      take(candidate);
      changed = true;
    }
  }
  return received;
}

interface Listing {
  id: string;
  accountId: string;
  date: DateOnly;
  amountCents: number;
  /** The PENDING copy of this payment on the card, if any (from `matchListingsToProvisional`). */
  confirms?: string;
}

/**
 * Payments the bank lists on a card's bills (Pluggy's `payments[]`), dated up to today and not
 * already shown by a settled payment credit of that card (same amount, a few days apart, one
 * to one).
 */
function providerListings(
  providerBills: readonly { accountId: string; payments: unknown }[],
  movements: ReadonlyMap<string, readonly CardMovement[]>,
  provisional: ReadonlySet<string>,
  daysByAccount: ReadonlyMap<string, CardDays | null>,
  today: DateOnly,
): Listing[] {
  const byCard = new Map<string, Map<string, Listing>>();
  for (const bill of providerBills) {
    if (!Array.isArray(bill.payments)) continue;
    for (const entry of bill.payments) {
      const payment = providerPaymentOf(entry);
      if (!payment || payment.date > today) continue;
      // Only a listing that lands in a bill this card shows may hold evidence (and a debit).
      const days = daysByAccount.get(bill.accountId);
      if (!days || !inShownWindow(payment.date, days, today)) continue;
      const list = byCard.get(bill.accountId) ?? new Map<string, Listing>();
      list.set(payment.id, {
        ...payment,
        id: `${bill.accountId}:${payment.id}`,
        accountId: bill.accountId,
      });
      byCard.set(bill.accountId, list);
    }
  }
  const listings: Listing[] = [];
  for (const [accountId, reported] of byCard) {
    const firm = (movements.get(accountId) ?? [])
      .filter((movement) => movement.isPayment && !provisional.has(movement.id))
      .map((movement) => ({ ...movement, accountId }));
    const shown = new Set(
      matchCopies([...reported.values()], firm, { days: MAX_PAYMENT_LAG_DAYS }).keys(),
    );
    for (const listing of reported.values()) if (!shown.has(listing.id)) listings.push(listing);
  }
  return listings;
}

/**
 * Each listed payment claims the bank debit that made it (same amount, a few days apart, one
 * to one across every card): from the card's own login first, then a login without a card,
 * then another card's login only when the debit can pay another bank's bill (a boleto or an
 * explicit Pix/TED bill payment); never another card's own automatic debit. Returns the claimed
 * debit per listing and the debits left.
 */
function claimListedDebits(
  listings: readonly Listing[],
  debits: readonly BankBillPayment[],
  accounts: readonly CardAccountRow[],
): { claims: Map<string, BankBillPayment>; remaining: BankBillPayment[] } {
  const connectionOf = new Map(accounts.map((account) => [account.id, account.connectionId]));
  const cardLogins = new Set(
    accounts.flatMap((account) => (account.connectionId ? [account.connectionId] : [])),
  );
  const edges = listings.flatMap((listing) => {
    const login = connectionOf.get(listing.accountId) ?? null;
    return debits.flatMap((debit) => {
      if (-debit.amountCents !== listing.amountCents) return [];
      const distance = Math.abs(daysBetween(debit.date, listing.date));
      if (distance > MAX_PAYMENT_LAG_DAYS) return [];
      const rank = payerRank(debit, login, cardLogins);
      return rank === null ? [] : [{ left: listing.id, right: debit.id, cost: rank + distance }];
    });
  });
  const byId = new Map(debits.map((debit) => [debit.id, debit]));
  const claims = new Map<string, BankBillPayment>();
  for (const [listingId, debitId] of minCostMaxMatching(edges)) {
    const debit = byId.get(debitId);
    if (debit) claims.set(listingId, debit);
  }
  const claimed = new Set([...claims.values()].map((debit) => debit.id));
  return { claims, remaining: debits.filter((debit) => !claimed.has(debit.id)) };
}

/**
 * How a debit fits as the payer of a card of `login`, lower is better; null = it cannot be: the
 * card's own login, a login without an active card, or another card's login only for a debit
 * that pays another bank's bill (`isExternalBillPayment`).
 */
function payerRank(
  debit: BankBillPayment,
  login: string | null,
  cardLogins: ReadonlySet<string>,
): number | null {
  if (login !== null && debit.connectionId === login) return 0;
  if (!debit.connectionId || !cardLogins.has(debit.connectionId)) return 1000;
  return debit.external ? 2000 : null;
}

/**
 * Each listed payment's PENDING copy on the same card (same amount, a few days apart, one to
 * one): listing id → credit id.
 */
function matchListingsToProvisional(
  listings: readonly Listing[],
  movements: ReadonlyMap<string, readonly CardMovement[]>,
  provisional: ReadonlySet<string>,
): Map<string, string> {
  const credits = [...movements.entries()].flatMap(([accountId, list]) =>
    list
      .filter((movement) => provisional.has(movement.id))
      .map((movement) => ({ ...movement, accountId })),
  );
  return matchCopies(listings, credits, { days: MAX_PAYMENT_LAG_DAYS });
}

/** Whether a payment on `date` falls in the window of a bill the card shows (12 back, open). */
function inShownWindow(date: DateOnly, days: CardDays, today: DateOnly): boolean {
  // Paid in the cycle after a bill closed: that bill. billForDate gives the cycle's own bill.
  const month = addMonths(billForDate(date, days).month, -1);
  const open = openBill(today, days).month;
  return month >= addMonths(open, -PAST_BILLS) && month <= open;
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

/** Whether a bill has all it asks for, with the same slack its status uses. */
function settled(bill: CardBill, paidCents: number): boolean {
  return bill.totalCents <= 0 || paidCents >= bill.totalCents - paidToleranceCents(bill.totalCents);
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
