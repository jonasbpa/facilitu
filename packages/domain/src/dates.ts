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

/** Easter Sunday of `year` (anonymous Gregorian algorithm). */
function easter(year: number): DateOnly {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const holidayCache = new Map<number, Set<DateOnly>>();

/** Days Brazilian banks do not open nationwide: national holidays plus Carnival. */
function bankHolidays(year: number): Set<DateOnly> {
  let holidays = holidayCache.get(year);
  if (!holidays) {
    const sunday = easter(year);
    const fixed = ['01-01', '04-21', '05-01', '09-07', '10-12', '11-02', '11-15', '11-20', '12-25'];
    holidays = new Set([
      ...fixed.map((day) => `${year}-${day}`),
      addDays(sunday, -48),
      addDays(sunday, -47),
      addDays(sunday, -2),
      addDays(sunday, 60),
    ]);
    holidayCache.set(year, holidays);
  }
  return holidays;
}

/** Whether banks open on `value`: not a weekend nor a national bank holiday. */
export function isBusinessDay(value: DateOnly): boolean {
  const weekday = fromDateOnly(value).getUTCDay();
  return weekday !== 0 && weekday !== 6 && !bankHolidays(Number(value.slice(0, 4))).has(value);
}

/** `value` itself when banks open on it, otherwise the next day they do. */
export function nextBusinessDay(value: DateOnly): DateOnly {
  let day = value;
  while (!isBusinessDay(day)) day = addDays(day, 1);
  return day;
}
