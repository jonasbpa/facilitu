import { type DateOnly, daysBetween, nextBusinessDay } from './dates.js';
import type { Cents } from './money.js';
import { addMonths, dayInMonth, type Month, monthOf, monthsBetween } from './months.js';
import { foldText, merchantKeyOf } from './text.js';

/**
 * Credit card bills, installments and commitments. Bills are derived from transactions plus
 * each card's closing and due day, because MeuPluggy returns the Bills product only for a few
 * connectors; provider bills, when present, override the totals.
 *
 * Convention: a bill is named by the month it closes in. A purchase made before the closing
 * date belongs to that bill; one made on the closing day or later goes to the next bill (what
 * Brazilian issuers call "melhor dia de compra").
 */
export interface CardDays {
  closingDay: number;
  dueDay: number;
}

export interface BillPeriod {
  /** Month the bill closes in, `YYYY-MM`. */
  month: Month;
  /** First purchase day of the cycle (the previous closing date). */
  startDate: DateOnly;
  closingDate: DateOnly;
  dueDate: DateOnly;
}

/**
 * OPEN until the bill closes; PAID once strong evidence covers it; CLOSED while it may still be
 * paid on time (or the minimum was paid on time); UNCONFIRMED after the due date when nothing
 * strong shows the payment ("pagamento não confirmado"): the app does not guess paid or late.
 */
export type BillStatus = 'OPEN' | 'CLOSED' | 'PAID' | 'UNCONFIRMED';

/** Due date of the bill that closes on `closingDate`: same month when due after closing. */
export function dueDateFor(closingDate: DateOnly, days: CardDays): DateOnly {
  const month = monthOf(closingDate);
  const closingDay = Number(closingDate.slice(8, 10));
  return days.dueDay > closingDay
    ? dayInMonth(month, days.dueDay)
    : dayInMonth(addMonths(month, 1), days.dueDay);
}

/** The bill that closes in `month`. */
export function billOfMonth(month: Month, days: CardDays): BillPeriod {
  const closingDate = dayInMonth(month, days.closingDay);
  return {
    month,
    startDate: dayInMonth(addMonths(month, -1), days.closingDay),
    closingDate,
    dueDate: dueDateFor(closingDate, days),
  };
}

/** The bill a purchase made on `date` lands in. */
export function billForDate(date: DateOnly, days: CardDays): BillPeriod {
  const month = monthOf(date);
  const closing = dayInMonth(month, days.closingDay);
  return billOfMonth(date < closing ? month : addMonths(month, 1), days);
}

/** The bill still open on `today` (the one today's purchases go to). */
export function openBill(today: DateOnly, days: CardDays): BillPeriod {
  return billForDate(today, days);
}

/**
 * Best purchase day: buying on the closing day pushes the charge to the next bill, which gives
 * the longest time until payment. Also returns how many days a purchase today waits to be paid.
 */
export function bestPurchaseDay(
  today: DateOnly,
  days: CardDays,
): { day: number; daysToPayToday: number; nextBestDate: DateOnly } {
  const month = monthOf(today);
  const thisMonthClosing = dayInMonth(month, days.closingDay);
  const nextBestDate =
    today <= thisMonthClosing ? thisMonthClosing : dayInMonth(addMonths(month, 1), days.closingDay);
  return {
    day: days.closingDay,
    daysToPayToday: daysBetween(today, billForDate(today, days).dueDate),
    nextBestDate,
  };
}

/** A card movement as bills read it. */
export interface CardMovement {
  id: string;
  date: DateOnly;
  /** Negative = purchase or charge, positive = refund or payment. */
  amountCents: Cents;
  /** Bill payments (transfer pairs, the card_payment category) pay bills instead of adding up. */
  isPayment: boolean;
  categoryId: string | null;
}

export interface DerivedBill extends BillPeriod {
  /** What the bill asks for: purchases and charges minus refunds, positive when owed. */
  totalCents: Cents;
  /** Payments made from closing until the next closing. */
  paidCents: Cents;
  /** The part of `paidCents` paid by the due date (next business day included). */
  paidOnTimeCents: Cents;
  status: BillStatus;
  /** Owed amount per category, positive, largest first. */
  byCategory: { categoryId: string | null; totalCents: Cents }[];
  transactionCount: number;
}

/**
 * Rounding and IOF cents a payment may fall short of the bill: 1% of it, at most R$ 1. A small
 * bill gets no slack, so paying nothing never settles a positive bill.
 */
export function paidToleranceCents(totalCents: Cents): Cents {
  return Math.min(100, Math.floor(Math.max(totalCents, 0) / 100));
}

export interface BillStatusOptions {
  /** The bank's minimum payment: paying at least that much by the due date settles the bill's status. */
  minimumPaymentCents?: Cents | null;
  /** What was paid by the due date (next business day included); `paidCents` when unknown. */
  onTimePaidCents?: Cents;
}

export function billStatus(
  bill: BillPeriod,
  today: DateOnly,
  totalCents: Cents,
  paidCents: Cents,
  { minimumPaymentCents = null, onTimePaidCents = paidCents }: BillStatusOptions = {},
): BillStatus {
  if (today < bill.closingDate) return 'OPEN';
  if (totalCents <= 0 || paidCents >= totalCents - paidToleranceCents(totalCents)) return 'PAID';
  const minimumPaid =
    minimumPaymentCents !== null &&
    minimumPaymentCents > 0 &&
    // The whole minimum, by the due date: the tolerance only applies to the full bill.
    onTimePaidCents >= minimumPaymentCents;
  // A due date on a weekend or bank holiday can be paid on the next business day.
  if (today > nextBusinessDay(bill.dueDate) && !minimumPaid) return 'UNCONFIRMED';
  return 'CLOSED';
}

/**
 * Spreads what was paid over consecutive bills, oldest first. A payment counts toward the bill
 * that closed before it; what it pays beyond that bill (paying the next bill before it closes,
 * or paying more than asked) carries to the next one instead of vanishing. A bill whose total
 * is not known (`totalUnknown`) keeps everything it receives: nothing proves a surplus. Returns
 * the paid amount per bill, same order.
 */
export function carryOverpayments(
  bills: readonly { totalCents: Cents; paidCents: Cents; totalUnknown?: boolean }[],
): Cents[] {
  let carry = 0;
  return bills.map((bill, index) => {
    const available = bill.paidCents + carry;
    const isLast = index === bills.length - 1;
    const owed = Math.max(bill.totalCents, 0);
    if (isLast || available <= owed || bill.totalUnknown) {
      carry = 0;
      return available;
    }
    carry = available - owed;
    return owed;
  });
}

/**
 * Bills from `fromMonth` to `toMonth` (oldest first) built from the card's movements. Payments
 * count toward the bill that closed before them.
 */
export function deriveBills(
  movements: readonly CardMovement[],
  days: CardDays,
  range: { fromMonth: Month; toMonth: Month },
  today: DateOnly,
): DerivedBill[] {
  const bills: DerivedBill[] = [];
  for (let month = range.fromMonth; month <= range.toMonth; month = addMonths(month, 1)) {
    const period = billOfMonth(month, days);
    const next = billOfMonth(addMonths(month, 1), days);
    let totalCents = 0;
    let paidCents = 0;
    let paidOnTimeCents = 0;
    const lastOnTime = nextBusinessDay(period.dueDate);
    let transactionCount = 0;
    const categories = new Map<string | null, Cents>();
    for (const movement of movements) {
      if (movement.isPayment) {
        if (movement.date >= period.closingDate && movement.date < next.closingDate) {
          paidCents += movement.amountCents;
          if (movement.date <= lastOnTime) paidOnTimeCents += movement.amountCents;
        }
        continue;
      }
      if (movement.date < period.startDate || movement.date >= period.closingDate) continue;
      totalCents -= movement.amountCents;
      transactionCount += 1;
      categories.set(
        movement.categoryId,
        (categories.get(movement.categoryId) ?? 0) - movement.amountCents,
      );
    }
    bills.push({
      ...period,
      totalCents,
      paidCents,
      paidOnTimeCents,
      status: billStatus(period, today, totalCents, paidCents, {
        onTimePaidCents: paidOnTimeCents,
      }),
      byCategory: [...categories]
        .map(([categoryId, total]) => ({ categoryId, totalCents: total }))
        .filter((entry) => entry.totalCents !== 0)
        .sort((a, b) => b.totalCents - a.totalCents),
      transactionCount,
    });
  }
  return bills;
}

// --- Installments ------------------------------------------------------------------------------

const INSTALLMENT_TEXT = /(?:parc(?:ela)?\.?\s*)?\(?(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})\)?\s*$/i;

/** "PARC 02/10", "2/10", "Parcela 3 de 12" at the end of a description → 2 of 10. */
export function parseInstallment(description: string): { number: number; total: number } | null {
  const match = INSTALLMENT_TEXT.exec(description.trim());
  if (!match) return null;
  const number = Number(match[1]);
  const total = Number(match[2]);
  return total >= 2 && total <= 99 && number >= 1 && number <= total ? { number, total } : null;
}

export interface InstallmentMovement {
  id: string;
  accountId: string;
  date: DateOnly;
  amountCents: Cents;
  description: string;
  merchantKey: string | null;
  installmentNumber: number;
  totalInstallments: number;
}

export interface InstallmentPlan {
  /** Stable id of the purchase: account, merchant, count, amount and first bill. */
  key: string;
  accountId: string;
  description: string;
  /** One installment, positive. */
  installmentCents: Cents;
  totalInstallments: number;
  /** Highest installment number seen. */
  paidInstallments: number;
  remainingInstallments: number;
  remainingCents: Cents;
  /** Bill month of the first installment and of the last one still to come. */
  firstBillMonth: Month;
  lastBillMonth: Month;
  transactionIds: string[];
}

/**
 * Groups installment rows into purchases. Pluggy gives `installmentNumber` and
 * `totalInstallments` but no purchase id (docs/architecture.md), so a purchase is the same
 * account, merchant, count and installment amount whose first bill is the same month.
 *
 * Banks date installments in two ways: each in its own cycle, or all on the purchase date. When
 * two different installments of a candidate share a date, they are read as purchase-dated;
 * otherwise each row's date is taken as the cycle it was billed in.
 *
 * The first installment often carries the rounding cents (R$ 100,04 then R$ 100,00), so amounts
 * up to one cent per installment apart are the same purchase. Two identical purchases (same
 * merchant, amount and first bill) are told apart by how many rows share an installment number.
 *
 * Installments with interest (Pix parcelado, "JUROS PARCELADO") follow the Price table: the
 * principal grows and the interest shrinks every month (R$ 50,40 + 9,60, then 53,40 + 6,60), so
 * amounts alone split one purchase. A plan that continues another one installment later (same
 * account, merchant and count) is read as the same purchase, priced by its latest installment;
 * see mergeAmortized.
 */
export function groupInstallments(
  rows: readonly InstallmentMovement[],
  daysByAccount: ReadonlyMap<string, CardDays | null>,
): InstallmentPlan[] {
  const candidates = new Map<string, { amountCents: Cents; rows: InstallmentMovement[] }[]>();
  for (const row of rows) {
    if (row.amountCents >= 0 || row.totalInstallments < 2) continue;
    const merchant = row.merchantKey ?? merchantKeyOf(row.description) ?? foldText(row.description);
    const key = [row.accountId, merchant, row.totalInstallments].join('|');
    const groups = candidates.get(key) ?? [];
    const group = groups.find(
      (candidate) => Math.abs(candidate.amountCents - row.amountCents) <= row.totalInstallments,
    );
    if (group) group.rows.push(row);
    else groups.push({ amountCents: row.amountCents, rows: [row] });
    candidates.set(key, groups);
  }

  const plans = new Map<string, { prefix: string; rows: InstallmentMovement[]; first: Month }>();
  for (const [prefix, groups] of candidates) {
    for (const group of groups) {
      const base = `${prefix}|${-mostCommonAmount(group.rows)}`;
      const numbersByDate = new Map<DateOnly, Set<number>>();
      for (const row of group.rows) {
        const numbers = numbersByDate.get(row.date) ?? new Set<number>();
        numbers.add(row.installmentNumber);
        numbersByDate.set(row.date, numbers);
      }
      const purchaseDated = [...numbersByDate.values()].some((numbers) => numbers.size > 1);
      const seen = new Map<string, number>();
      const ordered = [...group.rows].sort(
        (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
      );
      for (const row of ordered) {
        const days = daysByAccount.get(row.accountId) ?? null;
        const billed = billedMonth(row.date, days);
        // Purchase-dated rows all sit in the first bill; cycle-dated ones step back n - 1 months.
        const first = purchaseDated ? billed : addMonths(billed, -(row.installmentNumber - 1));
        // The k-th row with this number in this plan belongs to the k-th identical purchase.
        const slot = `${first}|${row.installmentNumber}`;
        const copy = seen.get(slot) ?? 0;
        seen.set(slot, copy + 1);
        const id = copy === 0 ? `${base}|${first}` : `${base}|${first}|${copy + 1}`;
        const plan = plans.get(id) ?? { prefix, rows: [], first };
        plan.rows.push(row);
        plans.set(id, plan);
      }
    }
  }

  return [...mergeAmortized(plans, daysByAccount).entries()]
    .map(([key, plan]) => {
      const sample = plan.rows.reduce((a, b) =>
        b.installmentNumber > a.installmentNumber ? b : a,
      );
      const paid = sample.installmentNumber;
      const installmentCents = -sample.amountCents;
      const remaining = sample.totalInstallments - paid;
      return {
        key,
        accountId: sample.accountId,
        description: sample.description,
        installmentCents,
        totalInstallments: sample.totalInstallments,
        paidInstallments: paid,
        remainingInstallments: remaining,
        remainingCents: installmentCents * remaining,
        firstBillMonth: plan.first,
        lastBillMonth: addMonths(plan.first, sample.totalInstallments - 1),
        transactionIds: plan.rows.map((row) => row.id),
      };
    })
    .sort((a, b) => a.lastBillMonth.localeCompare(b.lastBillMonth) || a.key.localeCompare(b.key));
}

/**
 * Joins plans that are proven to be one purchase: same account, merchant and count, and the
 * plan picks up at the installment right after the last one the purchase has (1, 2, then 3,
 * never 1 then 3). Two shapes count as proof:
 * - same first bill: a Price-amortized purchase, whose amounts change every month;
 * - first bill one month later: the bank posted the installment after the bill it belongs to
 *   had closed (Inter), so its date sits one cycle late.
 * A gap in the numbers is never bridged: "JUROS PARCELADO" rows of every Pix parcelado share
 * one merchant, so a gap may hide a different purchase. A purchase bills one installment per
 * cycle, so a purchase that already has a row in the cycle of the plan's rows is not it: when
 * a younger purchase and an older one both post late, the older one's next installment would
 * otherwise read as the younger one's, on time. Plans are taken earliest installment first, so
 * the key of the purchase stays the one its first installment gave it.
 */
function mergeAmortized<T extends { prefix: string; rows: InstallmentMovement[]; first: Month }>(
  plans: ReadonlyMap<string, T>,
  daysByAccount: ReadonlyMap<string, CardDays | null>,
): Map<string, T> {
  const cyclesOf = (rows: readonly InstallmentMovement[]) =>
    rows.map((row) => billedMonth(row.date, daysByAccount.get(row.accountId) ?? null));
  const lowest = (plan: T) => Math.min(...plan.rows.map((row) => row.installmentNumber));
  const ordered = [...plans.entries()].sort(
    ([keyA, a], [keyB, b]) => lowest(a) - lowest(b) || keyA.localeCompare(keyB),
  );
  const merged = new Map<string, T>();
  const highest = new Map<string, number>();
  const cycles = new Map<string, Set<Month>>();
  for (const [key, plan] of ordered) {
    const own = plan.rows.map((row) => row.installmentNumber);
    const ownCycles = cyclesOf(plan.rows);
    const continues = ([targetKey, candidate]: [string, T]) =>
      candidate.prefix === plan.prefix &&
      Math.min(...own) === (highest.get(targetKey) ?? 0) + 1 &&
      !ownCycles.some((month) => cycles.get(targetKey)?.has(month));
    const candidates = [...merged.entries()].filter(continues);
    const target =
      candidates.find(([, candidate]) => candidate.first === plan.first) ??
      candidates.find(([, candidate]) => addMonths(candidate.first, 1) === plan.first);
    if (!target) {
      merged.set(key, { ...plan, rows: [...plan.rows] });
      highest.set(key, Math.max(...own));
      cycles.set(key, new Set(ownCycles));
      continue;
    }
    const [targetKey, candidate] = target;
    candidate.rows.push(...plan.rows);
    highest.set(targetKey, Math.max(...own));
    for (const month of ownCycles) cycles.get(targetKey)?.add(month);
  }
  return merged;
}

function mostCommonAmount(rows: readonly InstallmentMovement[]): Cents {
  const counts = new Map<Cents, number>();
  for (const row of rows) counts.set(row.amountCents, (counts.get(row.amountCents) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
}

function billedMonth(date: DateOnly, days: CardDays | null): Month {
  return days ? billForDate(date, days).month : monthOf(date);
}

export interface Commitment {
  month: Month;
  totalCents: Cents;
  byAccount: Record<string, Cents>;
}

/**
 * Installments still to come, per bill month, from `fromMonth` on: the money already committed
 * on the cards for the next months. Only installments after the last one seen are counted.
 */
export function projectCommitments(
  plans: readonly InstallmentPlan[],
  fromMonth: Month,
  months: number,
): Commitment[] {
  const result: Commitment[] = Array.from({ length: months }, (_, index) => ({
    month: addMonths(fromMonth, index),
    totalCents: 0,
    byAccount: {},
  }));
  for (const plan of plans) {
    for (let number = plan.paidInstallments + 1; number <= plan.totalInstallments; number += 1) {
      const month = addMonths(plan.firstBillMonth, number - 1);
      const index = monthsBetween(fromMonth, month);
      const slot = result[index];
      if (!slot) continue;
      slot.totalCents += plan.installmentCents;
      slot.byAccount[plan.accountId] =
        (slot.byAccount[plan.accountId] ?? 0) + plan.installmentCents;
    }
  }
  return result;
}

/** Days between a bill's due date and `today`, negative when it is still ahead. */
export function daysPastDue(bill: BillPeriod, today: DateOnly): number {
  return daysBetween(bill.dueDate, today);
}

/** The closing date a provider bill most likely had, from its due date and the card's days. */
export function closingDateFromDue(dueDate: DateOnly, days: CardDays): DateOnly {
  const month = monthOf(dueDate);
  const sameMonth = dayInMonth(month, days.closingDay);
  return days.dueDay > days.closingDay
    ? sameMonth
    : dayInMonth(addMonths(month, -1), days.closingDay);
}

export interface SimulatedInstallment {
  number: number;
  /** The bill it lands in, named by its closing month. */
  month: Month;
  dueDate: DateOnly;
  amountCents: Cents;
}

/**
 * A purchase of `totalCents` in `installments` equal parts made on `date`: which bill each part
 * lands in. Cents that do not divide go to the first part, as issuers do.
 */
export function simulateInstallments(
  date: DateOnly,
  days: CardDays,
  totalCents: Cents,
  installments: number,
): SimulatedInstallment[] {
  const count = Math.max(1, Math.trunc(installments));
  const base = Math.trunc(totalCents / count);
  const first = billForDate(date, days);
  return Array.from({ length: count }, (_, index) => {
    const bill = index === 0 ? first : billOfMonth(addMonths(first.month, index), days);
    return {
      number: index + 1,
      month: bill.month,
      dueDate: bill.dueDate,
      amountCents: index === 0 ? totalCents - base * (count - 1) : base,
    };
  });
}
