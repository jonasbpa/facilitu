import type { Category } from '@facilitoo/contracts';
import { formatMoney } from '@facilitoo/i18n';

import { useCategoryName } from '../lib/category-name';
import { useHideValues } from '../lib/hide-values-context';
import { cx } from '../lib/cx';

/**
 * A BRL value from integer cents with Facilitoo's sign and color rules: incoming money is
 * positive and signed "+", expenses stay ink with a real minus sign, never red.
 */
export function Amount({
  cents,
  signed = false,
  display = false,
  className,
}: {
  cents: number;
  /** Movements show "+" on incoming money; balances do not. */
  signed?: boolean;
  /** The one headline number of a screen. */
  display?: boolean;
  className?: string;
}) {
  const { hidden } = useHideValues();
  const text = formatMoney(cents, { sign: signed ? 'always' : 'auto', hidden });
  return (
    <span
      className={cx(
        'whitespace-nowrap tabular-nums',
        display ? 'font-display text-display-balance' : 'text-amount',
        signed && cents > 0 && !hidden ? 'text-positive' : 'text-ink',
        className,
      )}
    >
      {text}
    </span>
  );
}

const categoryColors = ['bg-cat-1', 'bg-cat-2', 'bg-cat-3', 'bg-cat-4', 'bg-cat-5', 'bg-cat-6'];

/** Stable color per top-level category, from the six category tokens. */
function colorFor(category: Category, categories: readonly Category[]): string {
  const topId = category.parentId ?? category.id;
  const tops = categories.filter((candidate) => !candidate.parentId);
  const index = Math.max(
    0,
    tops.findIndex((candidate) => candidate.id === topId),
  );
  return categoryColors[index % categoryColors.length] ?? 'bg-cat-1';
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
          category ? colorFor(category, categories) : 'border border-line-strong',
        )}
      />
      <span className="truncate">{name(category)}</span>
    </span>
  );
}
