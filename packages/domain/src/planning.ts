import { addDays, type DateOnly } from './dates.js';
import type { Cents } from './money.js';
import { addMonths, dayInMonth, type Month, monthOf } from './months.js';

/**
 * Planning (Phase 6, docs/PLAN.md): recurring entries, the cash flow forecast and the
 * emergency fund target. Pure functions; the api feeds them balances, bills and entries.
 */

/** Income or expense the household marked as recurring (salary, rent, school). */
export interface RecurringRule {
  id: string;
  name: string;
  /** Signed: positive income, negative expense. */
  amountCents: Cents;
  /** Day of the month; 31 means the last day in shorter months. */
  dayOfMonth: number;
  startMonth: Month | null;
  endMonth: Month | null;
}

export interface ForecastBill {
  accountId: string;
  dueDate: DateOnly;
  /** What is still owed, positive. */
  amountCents: Cents;
}

export interface ForecastEvent {
  kind: 'recurring' | 'bill';
  /** Recurring entry id or card account id. */
  refId: string;
  label: string;
  amountCents: Cents;
}

export interface ForecastDay {
  date: DateOnly;
  balanceCents: Cents;
  events: ForecastEvent[];
}

export interface Forecast {
  startBalanceCents: Cents;
  days: ForecastDay[];
  lowest: { date: DateOnly; balanceCents: Cents };
  endBalanceCents: Cents;
  incomeCents: Cents;
  expenseCents: Cents;
}

/** Dates a recurring entry falls on, after `after` and up to `until` (inclusive). */
export function occurrences(rule: RecurringRule, after: DateOnly, until: DateOnly): DateOnly[] {
  const dates: DateOnly[] = [];
  for (let month = monthOf(after); month <= monthOf(until); month = addMonths(month, 1)) {
    if (rule.startMonth && month < rule.startMonth) continue;
    if (rule.endMonth && month > rule.endMonth) break;
    const date = dayInMonth(month, rule.dayOfMonth);
    if (date > after && date <= until) dates.push(date);
  }
  return dates;
}

/**
 * Day-by-day balance of the household's cash accounts (checking, savings, cash) from tomorrow
 * to `today + horizonDays`: recurring entries on their days and card bills on their due dates.
 * Today's entries are assumed already reflected in the balances.
 */
export function forecastCashFlow({
  today,
  horizonDays,
  startBalanceCents,
  recurring,
  bills,
  billLabel = () => '',
}: {
  today: DateOnly;
  horizonDays: number;
  startBalanceCents: Cents;
  recurring: readonly RecurringRule[];
  bills: readonly ForecastBill[];
  billLabel?: (bill: ForecastBill) => string;
}): Forecast {
  const until = addDays(today, horizonDays);
  const events = new Map<DateOnly, ForecastEvent[]>();
  const push = (date: DateOnly, event: ForecastEvent) => {
    const list = events.get(date) ?? [];
    list.push(event);
    events.set(date, list);
  };
  for (const rule of recurring) {
    for (const date of occurrences(rule, today, until)) {
      push(date, {
        kind: 'recurring',
        refId: rule.id,
        label: rule.name,
        amountCents: rule.amountCents,
      });
    }
  }
  for (const bill of bills) {
    if (bill.amountCents <= 0 || bill.dueDate > until) continue;
    // A bill already due and unpaid weighs on tomorrow.
    const date = bill.dueDate > today ? bill.dueDate : addDays(today, 1);
    push(date, {
      kind: 'bill',
      refId: bill.accountId,
      label: billLabel(bill),
      amountCents: -bill.amountCents,
    });
  }

  const days: ForecastDay[] = [];
  let balance = startBalanceCents;
  let lowest = { date: today, balanceCents: startBalanceCents };
  let incomeCents = 0;
  let expenseCents = 0;
  for (let offset = 1; offset <= horizonDays; offset += 1) {
    const date = addDays(today, offset);
    const dayEvents = events.get(date) ?? [];
    for (const event of dayEvents) {
      balance += event.amountCents;
      if (event.amountCents > 0) incomeCents += event.amountCents;
      else expenseCents -= event.amountCents;
    }
    days.push({ date, balanceCents: balance, events: dayEvents });
    if (balance < lowest.balanceCents) lowest = { date, balanceCents: balance };
  }
  return {
    startBalanceCents,
    days,
    lowest,
    endBalanceCents: balance,
    incomeCents,
    expenseCents,
  };
}

/**
 * Emergency fund target: `months` of the household's average monthly spending. Months with
 * no spending at all (before the data starts) do not pull the average down.
 */
export function emergencyFundTarget(monthlyExpenses: readonly Cents[], months = 6): Cents {
  const used = monthlyExpenses.filter((value) => value > 0);
  if (used.length === 0) return 0;
  const average = used.reduce((sum, value) => sum + value, 0) / used.length;
  return Math.round(average) * months;
}

/**
 * Monthly amount still needed to reach a goal by its date (null without a date, 0 when
 * reached). Counts the target month itself.
 */
export function monthlyNeeded(
  targetCents: Cents,
  currentCents: Cents,
  today: DateOnly,
  targetDate: DateOnly | null,
): Cents | null {
  if (currentCents >= targetCents) return 0;
  if (!targetDate) return null;
  const months = Math.max(
    1,
    (Number(targetDate.slice(0, 4)) - Number(today.slice(0, 4))) * 12 +
      Number(targetDate.slice(5, 7)) -
      Number(today.slice(5, 7)) +
      1,
  );
  return Math.ceil((targetCents - currentCents) / months);
}

/** Budget state for the meter and alerts: under 80%, from 80% (warning), past 100%. */
export function budgetLevel(spentCents: Cents, limitCents: Cents): 'ok' | 'warning' | 'over' {
  if (limitCents <= 0) return spentCents > 0 ? 'over' : 'ok';
  const ratio = spentCents / limitCents;
  if (ratio > 1) return 'over';
  if (ratio >= 0.8) return 'warning';
  return 'ok';
}
