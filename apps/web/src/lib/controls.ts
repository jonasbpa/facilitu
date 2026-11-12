import { type Period, periodRange } from '@facilitu/domain';
import { formatDateRange, formatMonth } from '@facilitu/i18n';

import { cx, focusRing } from './cx';

/* Every control is one of two heights so toolbars line up with buttons: `md` (40px) in forms
 * and page headers, `sm` (36px) in toolbars and filter bars. */

export type ControlSize = 'md' | 'sm';

export const controlHeight: Record<ControlSize, string> = { md: 'h-10', sm: 'h-9' };

export const controlStyles = cx(
  'rounded-sm border border-line-strong bg-surface-raised px-3 text-body text-ink transition-colors',
  'placeholder:text-ink-muted hover:border-ink-muted aria-[invalid=true]:border-danger',
  'disabled:cursor-not-allowed disabled:opacity-60',
  focusRing,
);

const buttonStyles = {
  primary: 'bg-brand text-on-brand hover:bg-brand-hover',
  secondary: 'border border-line-strong bg-surface-raised text-ink hover:bg-surface-sunken',
  ghost: 'text-ink-muted hover:bg-surface-sunken hover:text-ink',
  danger: 'bg-danger text-on-danger hover:opacity-90',
  /** A destructive action that is not the main one: remove, leave, disconnect. */
  dangerGhost: 'text-danger hover:bg-danger-soft',
} as const;

export type ButtonVariant = keyof typeof buttonStyles;

/** Button look, also for elements that are not <button> such as download links. */
export function buttonClass(
  variant: ButtonVariant = 'primary',
  size: ControlSize = 'md',
  className?: string,
): string {
  return cx(
    'inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium whitespace-nowrap transition-colors',
    'disabled:cursor-not-allowed disabled:opacity-60',
    size === 'md' ? 'h-10 px-4 text-body' : 'h-9 px-3 text-body',
    buttonStyles[variant],
    focusRing,
    className,
  );
}

const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function parseMonth(month: string): { year: number; month: number } {
  const match = MONTH_RE.exec(month);
  return { year: Number(match?.[1] ?? 1970), month: Number(match?.[2] ?? 1) };
}

export function toMonth(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** `YYYY-MM` moved by a number of months. */
export function shiftMonth(month: string, delta: number): string {
  const parsed = parseMonth(month);
  const index = parsed.year * 12 + (parsed.month - 1) + delta;
  return toMonth(Math.floor(index / 12), (index % 12) + 1);
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Novembro de 2026" for the trigger: the long month, sentence case. */
export function monthLabel(month: string): string {
  return MONTH_RE.test(month) ? capitalize(formatMonth(month, 'long')) : '';
}

/** The trigger of the period picker: "Novembro de 2026", "2026", "Set – nov 2026". */
export function periodLabel(period: Period): string {
  const { from, to } = periodRange(period);
  return capitalize(formatDateRange(from, to));
}
