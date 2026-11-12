import { addDays, type DateOnly, daysBetween, isDateOnly } from './dates.js';
import { addMonths, isMonth, type Month, monthBounds, monthOf, monthsBetween } from './months.js';

/** An inclusive span of calendar dates. */
export interface DateRange {
  from: DateOnly;
  to: DateOnly;
}

/**
 * What a filter or a report covers: one month (the default everywhere), a whole year, or any
 * span of days. Whole-month spans stay `range`s; `normalizePeriod` turns exact months and
 * years back into their own kind.
 */
export type Period =
  | { kind: 'month'; month: Month }
  | { kind: 'year'; year: number }
  | { kind: 'range'; from: DateOnly; to: DateOnly };

/** The longest span the reports accept: ten years of days. */
export const MAX_PERIOD_YEARS = 10;
export const MAX_PERIOD_DAYS = MAX_PERIOD_YEARS * 366;

export function yearRange(year: number): DateRange {
  const padded = String(year).padStart(4, '0');
  return { from: `${padded}-01-01`, to: `${padded}-12-31` };
}

export function periodRange(period: Period): DateRange {
  switch (period.kind) {
    case 'month':
      return monthBounds(period.month);
    case 'year':
      return yearRange(period.year);
    case 'range':
      return { from: period.from, to: period.to };
  }
}

/**
 * How many whole calendar months the range covers when it starts on a 1st and ends on the
 * last day of a month; `null` for any other span.
 */
export function wholeMonths(range: DateRange): number | null {
  if (range.from.slice(8) !== '01') return null;
  const last = monthOf(range.to);
  if (monthBounds(last).to !== range.to) return null;
  const count = monthsBetween(monthOf(range.from), last) + 1;
  return count > 0 ? count : null;
}

/** How many whole calendar years the range covers (Jan 1st to Dec 31st); `null` otherwise. */
export function wholeYears(range: DateRange): number | null {
  if (range.from.slice(5) !== '01-01' || range.to.slice(5) !== '12-31') return null;
  const count = Number(range.to.slice(0, 4)) - Number(range.from.slice(0, 4)) + 1;
  return count > 0 ? count : null;
}

/** An exact month or calendar year becomes that kind; any other range stays a range. */
export function normalizePeriod(range: DateRange): Period {
  const months = wholeMonths(range);
  if (months === 1) return { kind: 'month', month: monthOf(range.from) };
  if (months === 12 && range.from.slice(5) === '01-01') {
    return { kind: 'year', year: Number(range.from.slice(0, 4)) };
  }
  return { kind: 'range', from: range.from, to: range.to };
}

/** From the first day of `first` to the last day of `last` (swapped when given backwards). */
export function monthsPeriod(first: Month, last: Month): Period {
  const [start, end] = first <= last ? [first, last] : [last, first];
  return normalizePeriod({ from: monthBounds(start).from, to: monthBounds(end).to });
}

/** From January of `first` to December of `last` (swapped when given backwards). */
export function yearsPeriod(first: number, last: number): Period {
  const [start, end] = first <= last ? [first, last] : [last, first];
  return normalizePeriod({ from: yearRange(start).from, to: yearRange(end).to });
}

/**
 * The period `delta` steps away: months and years by one, a span of whole months by its
 * number of months (Sep–Nov → Dec–Feb), any other span by its length in days.
 */
export function shiftPeriod(period: Period, delta: number): Period {
  switch (period.kind) {
    case 'month':
      return { kind: 'month', month: addMonths(period.month, delta) };
    case 'year':
      return { kind: 'year', year: period.year + delta };
    case 'range': {
      const months = wholeMonths(period);
      if (months !== null) {
        return {
          kind: 'range',
          from: monthBounds(addMonths(monthOf(period.from), delta * months)).from,
          to: monthBounds(addMonths(monthOf(period.to), delta * months)).to,
        };
      }
      const length = daysBetween(period.from, period.to) + 1;
      return {
        kind: 'range',
        from: addDays(period.from, delta * length),
        to: addDays(period.to, delta * length),
      };
    }
  }
}

/** The span of the same size right before, to compare with. */
export function previousRange(range: DateRange): DateRange {
  return periodRange(shiftPeriod({ kind: 'range', ...range }, -1));
}

/** The calendar months a range touches, oldest first. */
export function rangeMonths(range: DateRange): Month[] {
  const first = monthOf(range.from);
  const count = monthsBetween(first, monthOf(range.to)) + 1;
  return Array.from({ length: Math.max(count, 0) }, (_, index) => addMonths(first, index));
}

/** A valid range: real dates, in order, no longer than `MAX_PERIOD_DAYS`. */
export function isValidRange(range: DateRange): boolean {
  if (!isDateOnly(range.from) || !isDateOnly(range.to)) return false;
  const days = daysBetween(range.from, range.to);
  return days >= 0 && days < MAX_PERIOD_DAYS;
}

/** The period as URL search params (web) or route params (mobile). Unused keys are cleared. */
export interface PeriodSearch {
  month?: string | undefined;
  year?: number | string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

/** Reads a period from search params: a date range first, then a year, then a month. */
export function periodFromSearch(search: PeriodSearch, fallback: Month): Period {
  if (search.from && search.to) {
    const range = { from: search.from, to: search.to };
    if (isValidRange(range)) return normalizePeriod(range);
  }
  const year = Number(search.year);
  if (search.year !== undefined && Number.isInteger(year) && year >= 2000 && year <= 2100) {
    return { kind: 'year', year };
  }
  if (search.month && isMonth(search.month)) return { kind: 'month', month: search.month };
  return { kind: 'month', month: fallback };
}

export function periodToSearch(period: Period): {
  month: string | undefined;
  year: number | undefined;
  from: string | undefined;
  to: string | undefined;
} {
  return {
    month: period.kind === 'month' ? period.month : undefined,
    year: period.kind === 'year' ? period.year : undefined,
    from: period.kind === 'range' ? period.from : undefined,
    to: period.kind === 'range' ? period.to : undefined,
  };
}

/** The month a period is about when only one fits (exports, budget links): its last month. */
export function periodMonth(period: Period): Month {
  return monthOf(periodRange(period).to);
}
