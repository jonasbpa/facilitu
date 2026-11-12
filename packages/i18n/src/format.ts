import { defaultLocale } from './resources.js';

/** Real minus sign (U+2212), as required by docs/design-system.md. */
export const MINUS_SIGN = '−';
const NO_BREAK_SPACE = ' ';
const HIDDEN_DIGITS = '••••';
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Default time zone for dates shown to the household. */
export const defaultTimeZone = 'America/Sao_Paulo';

export interface MoneyFormatOptions {
  locale?: string;
  currency?: string;
  /** `auto` signs only negative values; `always` also puts "+" before positive ones. */
  sign?: 'auto' | 'always';
  /** "Ocultar valores": renders "R$ ••••" without the sign or digits. */
  hidden?: boolean;
}

const numberFormats = new Map<string, Intl.NumberFormat>();
const dateFormats = new Map<string, Intl.DateTimeFormat>();

/**
 * Formatters are reused: creating one is slow on Hermes for Android, and screens format on every
 * render.
 */
export function numberFormat(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, options);
    numberFormats.set(key, format);
  }
  return format;
}

function dateFormat(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    dateFormats.set(key, format);
  }
  return format;
}

function currencyFormat(locale: string, currency: string): Intl.NumberFormat {
  return numberFormat(locale, { style: 'currency', currency });
}

/**
 * Formats integer cents as money: `formatMoney(123456)` is "R$ 1.234,56" and
 * `formatMoney(-8990)` is "− R$ 89,90" (real minus sign and a no-break space after it).
 * Movements use `sign: 'always'`, so incoming money reads "+ R$ 3.200,00".
 */
export function formatMoney(cents: number, options: MoneyFormatOptions = {}): string {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`cents must be a safe integer, got ${String(cents)}`);
  }
  const { locale = defaultLocale, currency = 'BRL', sign = 'auto', hidden = false } = options;
  const format = currencyFormat(locale, currency);

  if (hidden) {
    let digitsShown = false;
    return format
      .formatToParts(0)
      .map((part) => {
        if (['integer', 'group', 'decimal', 'fraction'].includes(part.type)) {
          if (digitsShown) return '';
          digitsShown = true;
          return HIDDEN_DIGITS;
        }
        return part.value;
      })
      .join('');
  }

  const body = format.format(Math.abs(cents) / 100);
  const prefix = cents < 0 ? MINUS_SIGN : cents > 0 && sign === 'always' ? '+' : '';
  return prefix ? `${prefix}${NO_BREAK_SPACE}${body}` : body;
}

/**
 * - `list`: "04 nov", in lists and table rows
 * - `sentence`: "4 de novembro", inside running text
 * - `form`: "04/11/2026", in forms and exports
 */
export type DateStyle = 'list' | 'sentence' | 'form';

export interface DateFormatOptions {
  locale?: string;
  timeZone?: string;
}

const dateStyles: Record<DateStyle, Intl.DateTimeFormatOptions> = {
  list: { day: '2-digit', month: 'short' },
  sentence: { day: 'numeric', month: 'long' },
  form: { day: '2-digit', month: '2-digit', year: 'numeric' },
};

/**
 * Formats a date for display. Date-only strings (`2026-11-04`, as bills and transactions use)
 * are calendar dates and are never shifted by time zone.
 */
export function formatDate(
  value: Date | string | number,
  style: DateStyle,
  { locale = defaultLocale, timeZone = defaultTimeZone }: DateFormatOptions = {},
): string {
  let date: Date;
  let zone = timeZone;
  const dateOnly = typeof value === 'string' ? DATE_ONLY.exec(value) : null;
  if (dateOnly) {
    const [, year, month, day] = dateOnly.map(Number);
    date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
    zone = 'UTC';
  } else {
    date = value instanceof Date ? value : new Date(value);
  }
  if (Number.isNaN(date.getTime())) {
    throw new RangeError(`invalid date: ${String(value)}`);
  }

  const format = dateFormat(locale, { ...dateStyles[style], timeZone: zone });
  if (style !== 'list') return format.format(date);

  // pt-BR renders "04 de nov."; the design system wants "04 nov".
  const parts = format.formatToParts(date);
  const day = parts.find((part) => part.type === 'day')?.value ?? '';
  const month = (parts.find((part) => part.type === 'month')?.value ?? '').replace(/\.$/, '');
  return `${day} ${month}`;
}

/** Formats a ratio as a percentage: `formatPercent(0.82)` is "82%". */
export function formatPercent(
  ratio: number,
  { locale = defaultLocale, maximumFractionDigits = 0 } = {},
): string {
  return numberFormat(locale, { style: 'percent', maximumFractionDigits }).format(ratio);
}

/**
 * Formats a `YYYY-MM` month: `long` is "novembro de 2026", `short` is "nov 2026" (chart axes and
 * bill names).
 */
export function formatMonth(
  month: string,
  style: 'long' | 'short',
  { locale = defaultLocale } = {},
): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) throw new RangeError(`invalid month: ${month}`);
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  if (style === 'long') {
    return dateFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  }
  const name = dateFormat(locale, { month: 'short', timeZone: 'UTC' })
    .format(date)
    .replace(/\.$/, '');
  return `${name} ${match[1] ?? ''}`;
}

const lastDayOf = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * Formats an inclusive span of `YYYY-MM-DD` dates as short as it reads clearly:
 * "novembro de 2026" (one month), "2026" (a calendar year), "2024 – 2026" (whole years),
 * "set – nov 2026" (whole months),
 * "04 nov – 15 nov 2026" (days), "20/11/2025 – 05/01/2026" (days across years).
 */
export function formatDateRange(from: string, to: string, { locale = defaultLocale } = {}): string {
  const start = DATE_ONLY.exec(from);
  const end = DATE_ONLY.exec(to);
  if (!start || !end) throw new RangeError(`invalid range: ${from} – ${to}`);
  const [, fy = 0, fm = 1, fd = 1] = start.map(Number);
  const [, ty = 0, tm = 1, td = 1] = end.map(Number);
  const fromMonth = from.slice(0, 7);
  const toMonth = to.slice(0, 7);
  const sameYear = fy === ty;
  if (fd === 1 && td === lastDayOf(ty, tm)) {
    if (fromMonth === toMonth) return formatMonth(fromMonth, 'long', { locale });
    if (fm === 1 && tm === 12) return sameYear ? String(fy) : `${String(fy)} – ${String(ty)}`;
    const first = formatMonth(fromMonth, 'short', { locale });
    const last = formatMonth(toMonth, 'short', { locale });
    return sameYear ? `${first.replace(/ \d+$/, '')} – ${last}` : `${first} – ${last}`;
  }
  if (sameYear) {
    return `${formatDate(from, 'list', { locale })} – ${formatDate(to, 'list', { locale })} ${String(ty)}`;
  }
  return `${formatDate(from, 'form', { locale })} – ${formatDate(to, 'form', { locale })}`;
}
