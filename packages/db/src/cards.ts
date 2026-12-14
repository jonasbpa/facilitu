import {
  addDays,
  addMonths,
  billForDate,
  billOfMonth,
  billStatus,
  type CardDays,
  type CategoryKind,
  type CardPaymentLeg,
  cardCreditKind,
  isChargeReduction,
  carryOverpayments,
  cardIdentityAgrees,
  isCardPaymentPair,
  isConfirmedCardPayment,
  type CardMovement,
  cleanDescription,
  closingDateFromDue,
  type Commitment,
  type DateOnly,
  daysBetween,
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

import { loadAmbiguousCardLogins } from './card-logins.js';
import type { DataSource } from './generated/prisma/enums.js';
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
        providerId: true,
        parentId: true,
        date: true,
        amountCents: true,
        description: true,
        descriptionRaw: true,
        descriptionClean: true,
        merchantKey: true,
        categoryId: true,
        transferPairId: true,
        installmentNumber: true,
        totalInstallments: true,
        status: true,
        providerCategory: true,
        operationType: true,
        categorySource: true,
        source: true,
        category: { select: { key: true, kind: true } },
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
  const legsOfPair = await loadPairLegs(tx, workspaceId, pairIds);
  const ambiguousLogins = await loadAmbiguousCardLogins(tx);
  const loginOf = new Map(accounts.map((account) => [account.id, account.connectionId ?? null]));

  // Each card credit's pair, when both legs pass `isCardPaymentPair`. One debit is one payment:
  // when two pairs rest on the same debit (one row, or rows sharing an institution id), neither
  // counts.
  const pairedDebits = new Map<string, PairLeg>();
  for (const row of current) {
    if (row.amountCents <= 0n || !row.transferPairId) continue;
    const debit = pairedDebit(legsOfPair.get(row.transferPairId) ?? [], row.id);
    if (!debit) continue;
    const credit = {
      ...row,
      ...categorySignals(row),
      accountType: 'CREDIT_CARD',
      connectionId: loginOf.get(row.accountId) ?? null,
      date: toDateOnly(row.date),
      amountCents: centsFromDb(row.amountCents),
    };
    if (isCardPaymentPair(debit, credit, { today, ambiguousLogins }))
      pairedDebits.set(row.id, debit);
  }
  const debitKey = (debit: PairLeg) =>
    debit.providerId ? `${debit.accountId}|${debit.providerId}` : `row|${debit.id}`;
  const debitUses = new Map<string, number>();
  for (const debit of pairedDebits.values()) {
    debitUses.set(debitKey(debit), (debitUses.get(debitKey(debit)) ?? 0) + 1);
  }
  for (const [creditId, debit] of pairedDebits) {
    if ((debitUses.get(debitKey(debit)) ?? 0) > 1) pairedDebits.delete(creditId);
  }

  const daysByAccount = new Map(accounts.map((account) => [account.id, daysOf(account)]));
  const installmentRows: InstallmentMovement[] = [];
  const movements = new Map<string, CardMovement[]>();
  /** Every card credit, grouped by institution id after the loop. */
  const credits: CreditObservation[] = [];
  // An institution id seen both as money in and money out on one card is contradictory: none of
  // its rows moves the bill, neither as a charge nor as a payment or refund.
  // A split part is its original row's money: it carries that row's institution id here.
  const parents = await splitParents(tx, workspaceId, current);
  const identityOf = (row: { providerId: string | null; parentId: string | null }) =>
    row.providerId ?? (row.parentId ? (parents.get(row.parentId)?.providerId ?? null) : null);
  const aliasesOf = (row: {
    externalId: string | null;
    providerId: string | null;
    parentId: string | null;
  }) => {
    const parent = row.parentId ? parents.get(row.parentId) : undefined;
    return [row.externalId, row.providerId, parent?.externalId, parent?.providerId].filter(
      (id): id is string => !!id,
    );
  };
  const identityKey = (row: {
    accountId: string;
    providerId: string | null;
    parentId: string | null;
  }) => {
    const id = identityOf(row);
    return id ? `${row.accountId}|${id}` : null;
  };
  const directions = new Map<string, Set<boolean>>();
  for (const row of current) {
    const key = identityKey(row);
    if (!key) continue;
    const seen = directions.get(key) ?? new Set<boolean>();
    seen.add(row.amountCents > 0n);
    directions.set(key, seen);
  }
  const twoWay = (row: { accountId: string; providerId: string | null; parentId: string | null }) =>
    (directions.get(identityKey(row) ?? '')?.size ?? 0) > 1;
  /** Dates of contested charges, per card: a derived bill holding one is never proven paid. */
  const contestedCharges = new Map<string, DateOnly[]>();
  const holdsContestedCharge = (
    accountId: string,
    bill: { startDate: DateOnly; closingDate: DateOnly },
  ) =>
    (contestedCharges.get(accountId) ?? []).some(
      (date) => date >= bill.startDate && date < bill.closingDate,
    );
  for (const row of current) {
    const date = toDateOnly(row.date);
    const amountCents = centsFromDb(row.amountCents);
    const list = movements.get(row.accountId) ?? [];
    movements.set(row.accountId, list);
    if (amountCents > 0) {
      // A credit settles a bill only on strong evidence (docs/architecture.md): a stored pair
      // whose two legs pass the same check as matching (`isCardPaymentPair`: a qualified bill
      // payment of the card's own bank login, exact amount, at least one leg POSTED, a login
      // with one card), or a POSTED credit the bank posts as a payment (operation, "Credit card
      // payment", "Transfer - Internal") or a person categorised as one, unless something
      // explicit says refund, fee or cashback (`isConfirmedCardPayment`). A POSTED credit that is
      // explicitly a refund, cashback or fee reversal, or that a person categorised as a refund
      // (`isChargeReduction`), reduces the charges; anything else (a PENDING credit nobody
      // verified, a payment shown only by its text, an unexplained "AJUSTE") stays out of the
      // bill. Every credit carrying one institution id is one identity, decided together in
      // `countPayments`.
      const signals = { ...row, ...categorySignals(row) };
      const debit = pairedDebits.get(row.id);
      const paired = debit !== undefined;
      const confirmed = paired || (row.status === 'POSTED' && isConfirmedCardPayment(signals));
      // A credit that may be a payment (even one an old match tagged) is not a refund either.
      const kind = cardCreditKind(signals);
      credits.push({
        id: row.id,
        accountId: row.accountId,
        providerId: row.providerId,
        parentId: row.parentId,
        aliases: aliasesOf(row),
        amountCents,
        date,
        // A PENDING debit has not left the bank yet: it never dates the payment.
        debitDate: debit && debit.status !== 'PENDING' ? debit.date : null,
        seenDates: debit ? [date, debit.date] : [date],
        categoryId: row.categoryId,
        contested: twoWay(row),
        kind: confirmed
          ? 'PAYMENT'
          : kind === 'PAYMENT'
            ? 'UNVERIFIED_PAYMENT'
            : row.status === 'POSTED' && isChargeReduction(signals)
              ? 'REFUND'
              : 'UNVERIFIED',
      });
      continue;
    }
    if (twoWay(row)) {
      // Kept with its identity so a listing of it is known, and so its bill stays uncertain.
      credits.push({
        id: row.id,
        accountId: row.accountId,
        providerId: row.providerId,
        parentId: row.parentId,
        aliases: aliasesOf(row),
        amountCents,
        date,
        debitDate: null,
        seenDates: [date],
        categoryId: row.categoryId,
        contested: true,
        kind: 'UNVERIFIED',
      });
      // A late installment belongs to the bill before the one its date falls in, so a contested
      // one leaves both bills it may belong to with an unknown total.
      const days = daysByAccount.get(row.accountId);
      const installment =
        (row.installmentNumber && row.totalInstallments) || parseInstallment(row.descriptionRaw);
      const affected =
        installment && days ? [date, addDays(billForDate(date, days).startDate, -1)] : [date];
      contestedCharges.set(row.accountId, [
        ...(contestedCharges.get(row.accountId) ?? []),
        ...affected,
      ]);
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
  const { counted, unconfirmed } = countPayments(
    collapseSplitCopies(credits, parents),
    movements,
    daysByAccount,
  );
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
    // A bill whose only charge is contested is still a bill, of unknown total.
    const firstUsed = bills.findIndex(
      (bill) =>
        holdsContestedCharge(account.id, bill) ||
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

  // Payments the bank lists on its bills (Pluggy payments[]). A listing with the id of a counted
  // payment is that payment. Pluggy may also build a card row from bill data under another id,
  // so a listing within a few days of any date a counted card payment was seen on (its card row
  // or the debit it paired with) and not tied to it, in any bill, may be that payment: it is
  // contested and counts for nothing, neither paid nor on time. Only an uncontested listing is
  // a payment of its own.
  const listed = new Map<CardBill, { amountCents: number; onTimeCents: number }>();
  for (const state of states) {
    const payments = counted.get(state.accountId) ?? [];
    const { listings, conflicting } = providerListings(state, providerBills, today);
    const explained = new Set(
      payments.filter((payment) => listings.some((listing) => payment.aliases.has(listing.id))),
    );
    // Listings of the ids of one unconfirmed card identity are one payment: counted once when
    // they agree on the date and amount, not at all when they do not.
    const identities = unconfirmed.get(state.accountId) ?? [];
    const identityOf = (listing: Listing) =>
      identities.find((identity) => identity.aliases.has(listing.id));
    const torn = new Set(
      identities.filter((identity) => {
        // An id the bank reports with two dates or amounts contradicts every alias of it.
        if ([...identity.aliases].some((id) => conflicting.has(id))) return true;
        const own = listings.filter((listing) => identity.aliases.has(listing.id));
        return own.some(
          (listing) => listing.date !== own[0]?.date || listing.amountCents !== own[0]?.amountCents,
        );
      }),
    );
    const spent = new Set<UnconfirmedIdentity>();
    for (const listing of listings) {
      if (payments.some((payment) => payment.aliases.has(listing.id))) continue;
      const identity = identityOf(listing);
      if (identity && (torn.has(identity) || spent.has(identity))) continue;
      // The card row with the listing's id must be the same payment: its amount, a few days
      // apart, never a refund.
      const contradicted = identities.some(
        (identity) =>
          identity.aliases.has(listing.id) &&
          (identity.amountCents !== listing.amountCents ||
            identity.dates.some(
              (date) => Math.abs(daysBetween(date, listing.date)) > MAX_PAYMENT_LAG_DAYS,
            )),
      );
      if (contradicted) continue;
      const contested = payments.some(
        (payment) =>
          !explained.has(payment) &&
          payment.evidenceDates.some(
            (date) => Math.abs(daysBetween(date, listing.date)) <= MAX_PAYMENT_LAG_DAYS,
          ),
      );
      if (contested) continue;
      const bill = billInWindow(state, listing.date);
      if (!bill) continue;
      if (identity) spent.add(identity);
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
    // A derived total missing a contested charge is not known: it is never proven paid, and
    // nothing it receives passes on to the next bill.
    const unknown = settled.map(
      (bill) => bill.source === 'DERIVED' && holdsContestedCharge(state.accountId, bill),
    );
    const paid = carryOverpayments(
      settled.map((bill, index) => ({
        totalCents: bill.totalCents,
        paidCents: own[index] ?? 0,
        totalUnknown: unknown[index] ?? false,
      })),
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
      if (unknown[index] && bill.status === 'PAID') {
        bill.status = today > nextBusinessDay(bill.dueDate) ? 'UNCONFIRMED' : 'CLOSED';
      }
    });
  }
  return { accounts, states };
}

/** A row's category, and whether the bank reported it, as the payment and refund checks read it. */
export const categorySignals = (row: {
  category: { key: string | null; kind: CategoryKind } | null;
  source: DataSource;
}) => ({
  categoryKey: row.category?.key ?? null,
  categoryKind: row.category?.kind ?? null,
  fromBank: row.source === 'PROVIDER',
});

type PairLeg = CardPaymentLeg & { id: string; accountId: string; providerId: string | null };

/** Days apart a counted card payment and a listing without a shared id may be one payment. */
const MAX_PAYMENT_LAG_DAYS = 5;

/**
 * A credit on a card, before the observations of one institution id are grouped: a confirmed
 * payment (a qualified pair, or a POSTED credit the bank posts as a payment), a credit that may
 * be a payment but proves nothing (UNVERIFIED_PAYMENT), a PENDING credit that is neither
 * (UNVERIFIED), or a POSTED refund that lowers the charges.
 */
interface CreditObservation {
  id: string;
  accountId: string;
  providerId: string | null;
  /** The row it was split from, when it is a part. */
  parentId: string | null;
  /**
   * A split copy taken back as one observation: the parts that move its share (a payment's, or a
   * refund's), each with its own amount and category.
   */
  parts?: CreditShare[];
  /** Refund parts of a split copy that also pays: they lower the charges when it counts. */
  refundParts?: CreditShare[];
  /** Some of it is a refund: no listing of its ids is ever a payment of it. */
  refundEvidence?: boolean;
  /** The row a split copy came from: a stable order among copies. */
  splitFrom?: string;
  aliases: string[];
  amountCents: number;
  /** The date the card shows. */
  date: DateOnly;
  /** The date of the POSTED bank debit it pairs with; a PENDING debit dates nothing. */
  debitDate: DateOnly | null;
  /** Every date it was seen on: its card row and the debit it pairs with, PENDING or not. */
  seenDates: DateOnly[];
  categoryId: string | null;
  /** Its institution id is also money out on the card: it moves nothing. */
  contested: boolean;
  kind: 'PAYMENT' | 'UNVERIFIED_PAYMENT' | 'UNVERIFIED' | 'REFUND';
}

/**
 * A payment on a card: one institution id (or one row without it), known by every id and date
 * any of its observations was seen with, confirmed or not. When it pays nothing (its
 * observations disagree) it still explains and contests listings.
 */
interface CountedPayment {
  aliases: Set<string>;
  evidenceDates: DateOnly[];
}

/**
 * An identity on a card with no confirmed payment copy: what a listing of one of its ids must
 * match to count, its amount (null when its copies disagree or one is a refund) and dates.
 */
interface UnconfirmedIdentity {
  aliases: Set<string>;
  amountCents: number | null;
  dates: DateOnly[];
}

/** Whether every observation of an identity agrees on the amount and lies within one lag. */
function observationsAgree(group: readonly CreditObservation[]): boolean {
  const [first] = group;
  if (!first || group.some((credit) => credit.contested)) return false;
  const dates = group.flatMap((credit) => credit.seenDates).sort();
  return (
    group.every((credit) => credit.amountCents === first.amountCents) &&
    daysBetween(dates[0] ?? first.date, dates.at(-1) ?? first.date) <= MAX_PAYMENT_LAG_DAYS
  );
}

/**
 * One real payment is one unit of evidence (docs/architecture.md): the credits sharing an
 * institution id on a card are one identity, whatever their status or classification. An
 * identity with a confirmed observation pays once, on the date the money left: the date of the
 * POSTED debit it paired with, else the date of its confirmed card rows. An identity of refunds
 * lowers the charges once. Either moves nothing when its observations disagree: another amount,
 * dates further apart than one payment's lag, two debit dates or two confirmed card dates
 * without one, one observation a payment and another a refund (or one that looks like a
 * payment), or the id also seen as money out. Adds each counted payment and each uncontested
 * refund to its card's movements.
 */
function countPayments(
  credits: readonly CreditObservation[],
  movements: Map<string, CardMovement[]>,
  daysByAccount: ReadonlyMap<string, CardDays | null>,
): { counted: Map<string, CountedPayment[]>; unconfirmed: Map<string, UnconfirmedIdentity[]> } {
  const groups = new Map<string, CreditObservation[]>();
  for (const credit of credits) {
    const key = credit.providerId ? `${credit.accountId}|${credit.providerId}` : `row|${credit.id}`;
    const group = groups.get(key) ?? [];
    group.push(credit);
    groups.set(key, group);
  }
  const byDate = (a: CreditObservation, b: CreditObservation) =>
    a.date.localeCompare(b.date) || a.id.localeCompare(b.id);
  const byCard = new Map<string, CountedPayment[]>();
  const unconfirmed = new Map<string, UnconfirmedIdentity[]>();
  for (const group of groups.values()) {
    const confirmed = group.filter((credit) => credit.kind === 'PAYMENT').sort(byDate);
    const refunds = group.filter((credit) => credit.kind === 'REFUND').sort(byDate);
    const [first] = confirmed;
    if (!first) {
      // A contested identity is still known by its ids and dates, so no listing counts it.
      if (group.some((credit) => credit.contested)) {
        const list = byCard.get(group[0]?.accountId ?? '') ?? [];
        list.push({
          aliases: new Set(group.flatMap((credit) => credit.aliases)),
          evidenceDates: [...new Set(group.flatMap((credit) => credit.seenDates))],
        });
        byCard.set(group[0]?.accountId ?? '', list);
        continue;
      }
      // An unconfirmed identity still says what a listing of one of its ids may be: one payment
      // of its amount near its dates. Copies that disagree, or a refund, say it was not.
      const accountId = group[0]?.accountId ?? '';
      const list = unconfirmed.get(accountId) ?? [];
      list.push({
        aliases: new Set(group.flatMap((credit) => credit.aliases)),
        amountCents:
          observationsAgree(group) &&
          refunds.length === 0 &&
          !group.some((credit) => credit.refundEvidence)
            ? (group[0]?.amountCents ?? null)
            : null,
        dates: [...new Set(group.flatMap((credit) => credit.seenDates))],
      });
      unconfirmed.set(accountId, list);
      const [refund] = refunds;
      const days = refund ? daysByAccount.get(refund.accountId) : null;
      // Copies of one refund on both sides of a closing do not say which bill it lowers.
      const oneBill =
        !!days &&
        new Set(group.flatMap((credit) => credit.seenDates).map((d) => billForDate(d, days).month))
          .size === 1;
      const clean =
        refund &&
        oneBill &&
        !group.some((credit) => credit.kind === 'UNVERIFIED_PAYMENT') &&
        observationsAgree(group);
      if (!clean) continue;
      // Copies agree on the amount: a split copy's parts say how it divides among categories.
      const counted = splitAllocation(refunds) ?? refund;
      for (const share of counted.parts ?? [counted]) {
        movements.get(refund.accountId)?.push({
          id: share.id,
          date: counted.date,
          amountCents: share.amountCents,
          isPayment: false,
          categoryId: share.categoryId,
        });
      }
      continue;
    }
    const payment: CountedPayment = {
      aliases: new Set(group.flatMap((credit) => credit.aliases)),
      evidenceDates: [...new Set(group.flatMap((credit) => credit.seenDates))],
    };
    const list = byCard.get(first.accountId) ?? [];
    list.push(payment);
    byCard.set(first.accountId, list);

    // A payment belongs to the bill that closed before the money left the bank.
    const debitDates = new Set(confirmed.flatMap((credit) => credit.debitDate ?? []));
    const settledOn = debitDates.size > 0 ? debitDates : new Set(confirmed.map((c) => c.date));
    const [date] = settledOn;
    const agree = refunds.length === 0 && settledOn.size === 1 && observationsAgree(group);
    if (!agree || !date) continue;
    // Copies agree on the amount: a split copy's parts say what of it pays (a part someone
    // ignored pays nothing) and what of it is a refund.
    const counted = splitAllocation(confirmed) ?? first;
    movements.get(first.accountId)?.push({
      id: counted.id,
      date,
      amountCents: counted.parts
        ? counted.parts.reduce((sum, part) => sum + part.amountCents, 0)
        : counted.amountCents,
      isPayment: true,
      categoryId: counted.categoryId,
    });
    // Its refund parts lower the charges only when every copy's card date falls in one bill, as
    // for a refund: the debit dates the payment, not the refund.
    const days = daysByAccount.get(first.accountId);
    const refundBill =
      !!days && new Set(group.map((credit) => billForDate(credit.date, days).month)).size === 1;
    for (const share of refundBill ? (counted.refundParts ?? []) : []) {
      movements.get(first.accountId)?.push({
        id: share.id,
        date: counted.date,
        amountCents: share.amountCents,
        isPayment: false,
        categoryId: share.categoryId,
      });
    }
  }
  return { counted: byCard, unconfirmed };
}

/**
 * The split copy whose parts say how an agreeing identity divides, when one of its copies is
 * split: the member's allocation beats an unsplit copy, and among split copies the one split
 * from the first row (by id) is chosen, so the order of the copies never matters.
 */
function splitAllocation(observations: readonly CreditObservation[]) {
  return observations
    .filter((credit) => credit.parts && credit.splitFrom)
    .sort((a, b) => (a.splitFrom ?? '').localeCompare(b.splitFrom ?? ''))[0];
}

/** What one part of a split credit moves when it counts. */
type CreditShare = Pick<CreditObservation, 'id' | 'amountCents' | 'categoryId'>;

/** A row that card rows were split from: its institution identity and amount. */
interface SplitParent {
  externalId: string | null;
  providerId: string | null;
  amountCents: number;
}

/** The rows the given rows were split from, by id. */
async function splitParents(
  tx: Tx,
  workspaceId: string,
  rows: readonly { parentId: string | null }[],
): Promise<Map<string, SplitParent>> {
  const ids = [...new Set(rows.flatMap((row) => row.parentId ?? []))];
  if (ids.length === 0) return new Map();
  const found = await tx.transaction.findMany({
    where: { workspaceId, id: { in: ids } },
    select: { id: true, externalId: true, providerId: true, amountCents: true },
  });
  return new Map(
    found.map((parent) => [
      parent.id,
      {
        externalId: parent.externalId,
        providerId: parent.providerId,
        amountCents: centsFromDb(parent.amountCents),
      },
    ]),
  );
}

/**
 * Takes the parts of a bank row split by a person back as one observation of that row: its
 * institution ids and its amount, so it is decided with every other copy of the same id, and a
 * bank listing of the row's id is known as this credit. When it counts, each part moves its own
 * share (and category); a part someone ignored moves nothing. Parts that disagree on what they
 * are prove nothing together, except refund parts beside neutral ones: those refund their share.
 * Parts of a typed row (no ids) stay as they are.
 */
function collapseSplitCopies(
  credits: readonly CreditObservation[],
  parents: ReadonlyMap<string, SplitParent>,
): CreditObservation[] {
  const families = new Map<string, CreditObservation[]>();
  for (const credit of credits) {
    const parent = credit.parentId ? parents.get(credit.parentId) : undefined;
    if (!credit.parentId || !parent || !(parent.externalId || parent.providerId)) continue;
    const family = families.get(credit.parentId) ?? [];
    family.push(credit);
    families.set(credit.parentId, family);
  }
  const collapsed = new Map<string, CreditObservation>();
  for (const [parentId, family] of families) {
    const [first] = family;
    const parent = parents.get(parentId);
    if (!first || !parent) continue;
    const share = (part: CreditObservation): CreditShare => ({
      id: part.id,
      amountCents: part.amountCents,
      categoryId: part.categoryId,
    });
    const payments = family.filter((part) => part.kind === 'PAYMENT');
    const refunds = family.filter((part) => part.kind === 'REFUND');
    const mayPay = family.some((part) => part.kind === 'UNVERIFIED_PAYMENT');
    // Each part is what it was before the split: a payment part pays its share, a refund part
    // refunds its share, a neutral part moves nothing. A part that only looks like a payment
    // beside refund parts leaves the whole credit unexplained.
    const kind: CreditObservation['kind'] =
      payments.length > 0
        ? 'PAYMENT'
        : refunds.length > 0
          ? mayPay
            ? 'UNVERIFIED_PAYMENT'
            : 'REFUND'
          : mayPay
            ? 'UNVERIFIED_PAYMENT'
            : 'UNVERIFIED';
    const shares = kind === 'PAYMENT' ? payments : kind === 'REFUND' ? refunds : family;
    collapsed.set(parentId, {
      ...first,
      providerId: parent.providerId,
      aliases: [parent.externalId, parent.providerId].filter((id): id is string => !!id),
      amountCents: parent.amountCents,
      date: family.map((part) => part.date).sort()[0] ?? first.date,
      debitDate: family.find((part) => part.debitDate)?.debitDate ?? null,
      seenDates: [...new Set(family.flatMap((part) => part.seenDates))],
      contested: family.some((part) => part.contested),
      kind,
      splitFrom: parentId,
      refundEvidence: refunds.length > 0,
      ...(kind === 'PAYMENT' && refunds.length > 0 ? { refundParts: refunds.map(share) } : {}),
      parts: shares.map(share),
    });
  }
  const emitted = new Set<string>();
  return credits.flatMap((credit) => {
    const family = credit.parentId ? collapsed.get(credit.parentId) : undefined;
    if (!family || !credit.parentId) return [credit];
    if (emitted.has(credit.parentId)) return [];
    emitted.add(credit.parentId);
    return [family];
  });
}

/** Every leg of each transfer pair, as `isCardPaymentPair` needs it, by pair id. */
async function loadPairLegs(
  tx: Tx,
  workspaceId: string,
  pairIds: readonly string[],
): Promise<Map<string, (PairLeg & { usable: boolean })[]>> {
  if (pairIds.length === 0) return new Map();
  const legs = await tx.transaction.findMany({
    where: { workspaceId, transferPairId: { in: [...pairIds] } },
    select: {
      id: true,
      accountId: true,
      providerId: true,
      transferPairId: true,
      date: true,
      amountCents: true,
      status: true,
      ignored: true,
      isSplit: true,
      parentId: true,
      descriptionRaw: true,
      descriptionClean: true,
      providerCategory: true,
      operationType: true,
      categorySource: true,
      source: true,
      category: { select: { key: true, kind: true } },
      account: { select: { type: true, connectionId: true, name: true } },
    },
  });
  const byPair = new Map<string, (PairLeg & { usable: boolean })[]>();
  for (const leg of legs) {
    if (!leg.transferPairId) continue;
    const list = byPair.get(leg.transferPairId) ?? [];
    list.push({
      id: leg.id,
      accountId: leg.accountId,
      providerId: leg.providerId,
      accountType: leg.account.type,
      connectionId: leg.account.connectionId,
      accountName: leg.account.name,
      date: toDateOnly(leg.date),
      amountCents: centsFromDb(leg.amountCents),
      status: leg.status,
      descriptionRaw: leg.descriptionRaw,
      descriptionClean: leg.descriptionClean,
      providerCategory: leg.providerCategory,
      operationType: leg.operationType,
      ...categorySignals(leg),
      categorySource: leg.categorySource,
      // An ignored or split row is not money that moved as one payment.
      usable: !leg.ignored && !leg.isSplit && leg.parentId === null,
    });
    byPair.set(leg.transferPairId, list);
  }
  return byPair;
}

/** The other leg of a card credit's pair, only when the pair is exactly that leg and the credit. */
function pairedDebit(
  legs: readonly (PairLeg & { usable: boolean })[],
  creditId: string,
): PairLeg | undefined {
  if (legs.length !== 2 || !legs.some((leg) => leg.id === creditId)) return undefined;
  const other = legs.find((leg) => leg.id !== creditId);
  return other?.usable ? other : undefined;
}

/**
 * Releases the card payment pairs on the workspace's accounts (or only `accountId`'s) whose debits
 * carry one institution id on one account: one
 * debit identity is one payment, so the bill counts none of two pairs resting on it (as
 * `loadCardStates` decides) and neither may keep hiding its debit. Only pairs that pass
 * `isCardPaymentPair`, as the loader reads them, are claims; others are left as they are. Run
 * under the workspace's transfer-pair lock. Returns how many pairs were released.
 */
export async function releaseContestedDebitPairs(
  tx: Tx,
  workspaceId: string,
  accountId: string | null,
  today: DateOnly,
): Promise<number> {
  const debits = await tx.transaction.findMany({
    where: {
      workspaceId,
      ...(accountId ? { accountId } : {}),
      amountCents: { lt: 0n },
      transferPairId: { not: null },
      providerId: { not: null },
    },
    select: { accountId: true, providerId: true, transferPairId: true },
  });
  const pairsById = new Map<string, Set<string>>();
  for (const debit of debits) {
    if (!debit.providerId || !debit.transferPairId) continue;
    const key = `${debit.accountId}|${debit.providerId}`;
    const pairs = pairsById.get(key) ?? new Set<string>();
    pairs.add(debit.transferPairId);
    pairsById.set(key, pairs);
  }
  const shared = [...pairsById.values()].filter((pairs) => pairs.size > 1);
  if (shared.length === 0) return 0;
  const legsOfPair = await loadPairLegs(
    tx,
    workspaceId,
    shared.flatMap((pairs) => [...pairs]),
  );
  const ambiguousLogins = await loadAmbiguousCardLogins(tx);
  const claims = (pairId: string) => {
    const legs = legsOfPair.get(pairId) ?? [];
    const credit = legs.find((leg) => leg.accountType === 'CREDIT_CARD' && leg.amountCents > 0);
    const debit = credit?.usable ? pairedDebit(legs, credit.id) : undefined;
    return !!credit && !!debit && isCardPaymentPair(debit, credit, { today, ambiguousLogins });
  };
  const released = shared.flatMap((pairs) => {
    const claimed = [...pairs].filter(claims);
    return claimed.length > 1 ? claimed : [];
  });
  if (released.length === 0) return 0;
  await tx.transaction.updateMany({
    where: { workspaceId, transferPairId: { in: released } },
    data: { transferPairId: null },
  });
  return released.length;
}

/**
 * Whether a stored pair with a leg on a card is a card bill payment the bill counts, by the same
 * check as the loader (`isCardPaymentPair` on exactly two usable legs); null when no leg is on a
 * card. Sync asks it before keeping a pair it moved to another row.
 */
export async function storedCardPairCounts(
  tx: Tx,
  workspaceId: string,
  pairId: string,
  today: DateOnly,
): Promise<boolean | null> {
  const legs = (await loadPairLegs(tx, workspaceId, [pairId])).get(pairId) ?? [];
  if (!legs.some((leg) => leg.accountType === 'CREDIT_CARD')) return null;
  const credit = legs.find((leg) => leg.accountType === 'CREDIT_CARD' && leg.amountCents > 0);
  const debit = credit?.usable ? pairedDebit(legs, credit.id) : undefined;
  if (!credit || !debit) return false;
  if (
    !isCardPaymentPair(debit, credit, { today, ambiguousLogins: await loadAmbiguousCardLogins(tx) })
  )
    return false;
  // Every shown row of the credit's identity, as the bill reads it: one that disagrees makes
  // the bill count none of it.
  const observations = credit.providerId
    ? await tx.transaction.findMany({
        where: {
          workspaceId,
          accountId: credit.accountId,
          providerId: credit.providerId,
          ignored: false,
          isSplit: false,
          OR: [{ amountCents: { lte: 0n } }, { date: { lte: fromDateOnly(today) } }],
        },
        select: {
          date: true,
          amountCents: true,
          status: true,
          operationType: true,
          descriptionRaw: true,
          descriptionClean: true,
          providerCategory: true,
          categorySource: true,
          source: true,
          category: { select: { key: true, kind: true } },
        },
      })
    : [];
  return cardIdentityAgrees(
    observations.length === 0
      ? [credit]
      : observations.map((row) => ({
          ...row,
          ...categorySignals(row),
          date: toDateOnly(row.date),
          amountCents: centsFromDb(row.amountCents),
        })),
    debit.date,
  );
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
 * once per id; an id reported with two dates or amounts counts nothing and is returned in
 * `conflicting`, so the card identity it names counts nothing either.
 */
function providerListings(
  state: CardState,
  providerBills: readonly { accountId: string; payments: unknown }[],
  today: DateOnly,
): { listings: Listing[]; conflicting: Set<string> } {
  if (!state.days) return { listings: [], conflicting: new Set() };
  const reported = new Map<string, Listing>();
  // An id the bank reports with two dates or amounts is not one known payment: it counts nothing.
  const conflicting = new Set<string>();
  for (const bill of providerBills) {
    if (bill.accountId !== state.accountId || !Array.isArray(bill.payments)) continue;
    for (const entry of bill.payments) {
      const payment = providerPaymentOf(entry);
      if (!payment) continue;
      const previous = reported.get(payment.id);
      if (
        previous &&
        (previous.date !== payment.date || previous.amountCents !== payment.amountCents)
      ) {
        conflicting.add(payment.id);
      }
      reported.set(payment.id, { ...payment, accountId: state.accountId });
    }
  }
  const listings = [...reported.values()].filter(
    (payment) =>
      !conflicting.has(payment.id) && payment.date <= today && !!billInWindow(state, payment.date),
  );
  return { listings, conflicting };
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
