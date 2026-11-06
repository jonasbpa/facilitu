/**
 * Calendar dates as `YYYY-MM-DD` strings (bills and transactions are dates, not instants), with
 * arithmetic in UTC so no time zone can shift a day.
 */
export type DateOnly = string;

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateOnly(value: string): value is DateOnly {
  const match = DATE_ONLY.exec(value);
  if (!match) return false;
  const [, year, month, day] = match.map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month && date.getUTCDate() === day
  );
}

export function toDateOnly(date: Date): DateOnly {
  return date.toISOString().slice(0, 10);
}

export function fromDateOnly(value: DateOnly): Date {
  if (!isDateOnly(value)) throw new RangeError(`invalid date: ${String(value)}`);
  return new Date(`${value}T00:00:00.000Z`);
}

export function addDays(value: DateOnly, days: number): DateOnly {
  const date = fromDateOnly(value);
  date.setUTCDate(date.getUTCDate() + days);
  return toDateOnly(date);
}

/** Whole days from `a` to `b` (negative when `b` is earlier). */
export function daysBetween(a: DateOnly, b: DateOnly): number {
  return Math.round((fromDateOnly(b).getTime() - fromDateOnly(a).getTime()) / 86_400_000);
}

// Reused: creating a formatter is slow on Hermes for Android.
const todayFormats = new Map<string, Intl.DateTimeFormat>();

/** Today in a time zone (the household's), as a calendar date. */
export function todayIn(timeZone = 'America/Sao_Paulo', now = new Date()): DateOnly {
  let format = todayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    todayFormats.set(timeZone, format);
  }
  return format.format(now);
}
