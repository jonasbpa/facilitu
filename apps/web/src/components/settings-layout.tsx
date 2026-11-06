import type { ReactNode } from 'react';

import { cx } from '../lib/cx';

/**
 * One block of a settings page: title and why it matters on top, the controls in the middle,
 * and an optional footer bar that holds the block's save action.
 */
export function SettingsSection({
  title,
  description,
  children,
  footer,
  tone = 'default',
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  tone?: 'default' | 'danger';
}) {
  return (
    <section
      className={cx(
        'overflow-hidden rounded-md border bg-surface-raised',
        tone === 'danger' ? 'border-danger/40' : 'border-line',
      )}
    >
      <header className="flex flex-col gap-1 px-5 pt-5">
        <h2 className={cx('text-heading', tone === 'danger' && 'text-danger')}>{title}</h2>
        {description ? <p className="text-ink-muted">{description}</p> : null}
      </header>
      {children ? <div className="flex flex-col gap-4 px-5 pt-4 pb-5">{children}</div> : null}
      {footer ? (
        <footer className="flex flex-wrap items-center justify-end gap-3 border-t border-line bg-surface-sunken/60 px-5 py-3">
          {footer}
        </footer>
      ) : null}
    </section>
  );
}

/** A setting on one line: what it is on the left, its control on the right. */
export function SettingRow({
  label,
  description,
  htmlFor,
  children,
}: {
  label: string;
  description?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-6 border-t border-line pt-4 first:border-t-0 first:pt-0">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={htmlFor} className="text-body-strong text-ink">
          {label}
        </label>
        {description ? <p className="text-ink-muted">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}

/** Initials on a round plate: people and households. */
export function Avatar({ name, size = 'md' }: { name: string; size?: 'sm' | 'md' }) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const text = (words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '');
  return (
    <span
      aria-hidden
      className={cx(
        'flex shrink-0 items-center justify-center rounded-full bg-brand-soft font-semibold text-brand uppercase',
        size === 'md' ? 'size-9 text-caption' : 'size-6 text-[11px]',
      )}
    >
      {text || '?'}
    </span>
  );
}
