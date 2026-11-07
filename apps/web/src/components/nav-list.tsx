import { Link } from '@tanstack/react-router';
import { ChevronRight, type LucideIcon } from 'lucide-react';

import { cx, focusRing } from '../lib/cx';
import { Card } from './ui';

export type NavListTo =
  | '/accounts'
  | '/budgets'
  | '/goals'
  | '/forecast'
  | '/net-worth'
  | '/report'
  | '/irpf'
  | '/assistant'
  | '/categories'
  | '/import'
  | '/settings';

export interface NavListItem {
  to: NavListTo;
  label: string;
  icon: LucideIcon;
}

/** A labeled card of screens, one row each, as the Android app's "Planejar" and "Mais" tabs. */
export function NavList({ label, items }: { label: string; items: readonly NavListItem[] }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="px-1 text-caption text-ink-muted uppercase">{label}</h2>
      <Card flush>
        <ul className="divide-y divide-line">
          {items.map(({ to, label: itemLabel, icon: Icon }) => (
            <li key={to}>
              <Link
                to={to}
                className={cx(
                  'flex min-h-13 items-center gap-3 px-4 py-2 text-body text-ink',
                  'hover:bg-surface-sunken',
                  focusRing,
                )}
              >
                <Icon aria-hidden className="size-5 shrink-0 text-ink-muted" strokeWidth={1.75} />
                <span className="flex-1">{itemLabel}</span>
                <ChevronRight
                  aria-hidden
                  className="size-[18px] text-ink-muted"
                  strokeWidth={1.75}
                />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}
