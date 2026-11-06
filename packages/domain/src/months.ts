import { todayIn } from './dates.js';

import { type DateOnly, isDateOnly } from './dates.js';

/** A calendar month, `YYYY-MM`. */
export type Month = string;

const MONTH = /^(\d{4})-(\d{2})$/;

export function isMonth(value: string): value is Month {
  const match = MONTH.exec(value);
  return Boolean(match && Number(match[2]) >= 1 && Number(match[2]) <= 12);
}

function parts(month: Month): [number, number] {
  const match = MONTH.exec(month);
  if (!match || !isMonth(month)) throw new RangeError(`invalid month: ${String(month)}`);
  return [Number(match[1]), Number(match[2])];
}

export function monthOf(date: DateOnly): Month {
  if (!isDateOnly(date)) throw new RangeError(`invalid date: ${String(date)}`);
  return date.slice(0, 7);
}

export function addMonths(month: Month, count: number): Month {
  const [year, monthNumber] = parts(month);
  const index = year * 12 + (monthNumber - 1) + count;
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/** Whole months from `a` to `b` (negative when `b` is earlier). */
export function monthsBetween(a: Month, b: Month): number {
  const [ya, ma] = parts(a);
  const [yb, mb] = parts(b);
  return yb * 12 + mb - (ya * 12 + ma);
}

export function daysInMonth(month: Month): number {
  const [year, monthNumber] = parts(month);
  return new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
}

/** A day of the month, clamped to the month's length (a card closing on the 31st, in April). */
export function dayInMonth(month: Month, day: number): DateOnly {
  const clamped = Math.min(Math.max(1, Math.trunc(day)), daysInMonth(month));
  return `${month}-${String(clamped).padStart(2, '0')}`;
}

/** First and last day of a month. */
export function monthBounds(month: Month): { from: DateOnly; to: DateOnly } {
  return { from: `${month}-01`, to: dayInMonth(month, 31) };
}

/** `count` consecutive months ending at `last` (oldest first). */
export function monthsUntil(last: Month, count: number): Month[] {
  return Array.from({ length: count }, (_, index) => addMonths(last, index - count + 1));
}

/** The current month in the household's time zone, as `YYYY-MM`. */
export function thisMonth(now = new Date()): string {
  return todayIn('America/Sao_Paulo', now).slice(0, 7);
}

/** First and last calendar day of a `YYYY-MM` month. */
export function monthRange(month: string): { from: string; to: string } {
  const [year = 0, monthNumber = 1] = month.split('-').map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}
