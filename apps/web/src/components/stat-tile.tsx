import type { LucideIcon } from 'lucide-react';
import { createContext, type ReactNode, useContext } from 'react';

import { cx } from '../lib/cx';

const tileTones = {
  positive: 'bg-positive-soft text-positive',
  neutral: 'bg-surface-sunken text-ink',
  brand: 'bg-brand-soft text-brand',
} as const;

const CompactContext = createContext(false);

/**
 * A row of headline figures. `compact` folds them into one card of label/value lines on phones,
 * as the Android app shows its summaries.
 */
export function StatTiles({
  compact = false,
  footer,
  children,
}: {
  compact?: boolean;
  /** A note under the figures, such as how many entries they add up. */
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <CompactContext value={compact}>
      <dl
        className={cx(
          'grid gap-3 sm:grid-cols-3',
          compact &&
            'max-sm:gap-0 max-sm:rounded-md max-sm:border max-sm:border-line max-sm:bg-surface-raised max-sm:px-4 max-sm:py-2',
        )}
      >
        {children}
        {footer ? (
          <dd
            className={cx(
              'text-caption text-ink-muted normal-case sm:col-span-3',
              compact ? 'max-sm:pb-1 max-sm:text-right' : undefined,
            )}
          >
            {footer}
          </dd>
        ) : null}
      </dl>
    </CompactContext>
  );
}

/** One headline figure with its icon plate; place inside <StatTiles> or a <dl>. */
export function StatTile({
  icon: Icon,
  tone,
  label,
  value,
  detail,
}: {
  icon: LucideIcon;
  tone: keyof typeof tileTones;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
}) {
  const compact = useContext(CompactContext);
  return (
    <div
      className={cx(
        'flex items-center gap-3 rounded-md border border-line bg-surface-raised p-4',
        compact && 'max-sm:border-0 max-sm:bg-transparent max-sm:px-0 max-sm:py-2',
      )}
    >
      <span
        aria-hidden
        className={cx(
          'flex size-10 shrink-0 items-center justify-center rounded-full',
          compact && 'max-sm:size-8 max-sm:[&>svg]:size-4',
          tileTones[tone],
        )}
      >
        <Icon className="size-5" strokeWidth={1.75} />
      </span>
      <div
        className={cx(
          'flex min-w-0 flex-col',
          compact &&
            'max-sm:grid max-sm:flex-1 max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3',
        )}
      >
        <dt className="text-body-strong text-ink-muted">{label}</dt>
        <dd
          className={cx(
            'flex flex-wrap items-baseline gap-x-2',
            compact && 'max-sm:justify-end max-sm:[&>span]:text-amount max-sm:[&>span]:font-medium',
          )}
        >
          {value}
        </dd>
        {detail ? (
          <dd
            className={cx(
              'truncate text-caption text-ink-muted normal-case',
              compact && 'max-sm:col-span-2 max-sm:text-right',
            )}
          >
            {detail}
          </dd>
        ) : null}
      </div>
    </div>
  );
}
