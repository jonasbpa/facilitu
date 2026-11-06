import type { Category } from '@facilitu/contracts';
import { formatMoney } from '@facilitu/i18n';

import { useCategoryName } from '../lib/category-name';
import { categoryMark } from '../lib/chart-colors';
import { useHideValues } from '../lib/hide-values-context';
import { cx } from '../lib/cx';

/**
 * A BRL value from integer cents with Facilitu's sign and color rules: incoming money is
 * positive and signed "+", expenses stay ink with a real minus sign, never red.
 */
export function Amount({
  cents,
  signed = false,
  display = false,
  size = 'amount',
  className,
}: {
  cents: number;
  /** Movements show "+" on incoming money; balances do not. */
  signed?: boolean;
  /** The one headline number of a screen. */
  display?: boolean;
  /** Type step for non-headline values: list amount (default), tile heading or caption. */
  size?: 'amount' | 'heading' | 'caption';
  className?: string;
}) {
  const { hidden } = useHideValues();
  const text = formatMoney(cents, { sign: signed ? 'always' : 'auto', hidden });
  return (
    <span
      className={cx(
        'whitespace-nowrap tabular-nums',
        display
          ? 'font-display text-display-balance'
          : { amount: 'text-amount', heading: 'text-heading', caption: 'text-caption' }[size],
        signed && cents > 0 && !hidden ? 'text-positive' : 'text-ink',
        className,
      )}
    >
      {text}
    </span>
  );
}

/** A transaction's category as a colored dot followed by its name. */
export function CategoryChip({
  category,
  categories,
}: {
  category: Category | undefined;
  categories: readonly Category[];
}) {
  const name = useCategoryName();
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-caption text-ink-muted normal-case">
      <span
        aria-hidden
        className={cx(
          'size-2 shrink-0 rounded-full',
          category ? categoryMark(category, categories) : 'border border-line-strong',
        )}
      />
      <span className="truncate">{name(category)}</span>
    </span>
  );
}
