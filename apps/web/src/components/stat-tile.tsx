import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { cx } from '../lib/cx';

const tileTones = {
  positive: 'bg-positive-soft text-positive',
  neutral: 'bg-surface-sunken text-ink',
  brand: 'bg-brand-soft text-brand',
} as const;

/** One headline figure with its icon plate; place inside a <dl>. */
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
  return (
    <div className="flex items-center gap-3 rounded-md border border-line bg-surface-raised p-4">
      <span
        aria-hidden
        className={cx(
          'flex size-10 shrink-0 items-center justify-center rounded-full',
          tileTones[tone],
        )}
      >
        <Icon className="size-5" strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-col">
        <dt className="text-body-strong text-ink-muted">{label}</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2">{value}</dd>
        {detail ? (
          <dd className="truncate text-caption text-ink-muted normal-case">{detail}</dd>
        ) : null}
      </div>
    </div>
  );
}
