import { LoaderCircle } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cx, focusRing } from '../lib/cx';

const buttonStyles = {
  primary: 'bg-brand text-on-brand hover:bg-brand-hover disabled:opacity-60',
  secondary:
    'border border-line-strong bg-surface-raised text-ink hover:bg-surface-sunken disabled:opacity-60',
  ghost: 'text-ink hover:bg-surface-sunken disabled:opacity-60',
  danger: 'bg-danger text-on-danger hover:opacity-90 disabled:opacity-60',
} as const;

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: keyof typeof buttonStyles;
  size?: 'md' | 'sm';
  loading?: boolean;
  icon?: ReactNode;
}

/** A button triggers one action and is labelled with a pt-BR verb (design system). */
export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  icon,
  className,
  children,
  disabled,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors',
        size === 'md' ? 'h-10 px-4 text-body' : 'h-8 px-3 text-caption',
        buttonStyles[variant],
        focusRing,
        className,
      )}
      {...props}
    >
      {loading ? <LoaderCircle aria-hidden className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  /** Accessible name, also shown as the tooltip. */
  label: string;
  size?: 'md' | 'sm';
  children: ReactNode;
}

/** A square button with only an icon: the label goes to screen readers and the tooltip. */
export function IconButton({
  label,
  size = 'md',
  className,
  children,
  type = 'button',
  ...props
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors',
        'hover:bg-surface-sunken hover:text-ink disabled:opacity-60',
        size === 'md' ? 'size-10' : 'size-9',
        focusRing,
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

const controlStyles = cx(
  'rounded-sm border border-line-strong bg-surface-raised px-3 text-body text-ink',
  'placeholder:text-ink-muted aria-[invalid=true]:border-danger',
  focusRing,
);

interface FieldShellProps {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode;
}

function FieldShell({ label, hint, error, children }: FieldShellProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-body-strong text-ink">
        {label}
      </label>
      {children({ id, describedBy })}
      {hint && !error ? (
        <p id={hintId} className="text-caption text-ink-muted normal-case">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-caption text-danger normal-case">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export interface TextFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}

export function TextField({ label, hint, error, className, ...props }: TextFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <input
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={cx(controlStyles, 'h-10 w-full', className)}
          {...props}
        />
      )}
    </FieldShell>
  );
}

/** A bare multi-line input, for when the label is placed by hand. */
export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(controlStyles, 'w-full py-2', className)} {...props} />;
}

export interface SelectFieldProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: ReactNode;
}

export function SelectField({
  label,
  hint,
  error,
  className,
  children,
  ...props
}: SelectFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <select
          id={id}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={cx(controlStyles, 'h-10 w-full', className)}
          {...props}
        >
          {children}
        </select>
      )}
    </FieldShell>
  );
}

/** A bare select for toolbars, labelled for screen readers only. */
export function CompactSelect({
  label,
  className,
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string }) {
  return (
    <select
      aria-label={label}
      className={cx(controlStyles, 'h-9 max-w-full', className)}
      {...props}
    >
      {children}
    </select>
  );
}

export function Card({
  children,
  className,
  as: Tag = 'section',
}: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'article';
}) {
  return (
    <Tag className={cx('rounded-md border border-line bg-surface-raised p-4', className)}>
      {children}
    </Tag>
  );
}

/** Page title in Bricolage Grotesque: the one display face of the screen. */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-4">
      <h1 className="font-display text-display-title text-ink">{title}</h1>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

const pillStyles = {
  neutral: 'bg-surface-sunken text-ink-muted',
  positive: 'bg-positive-soft text-positive',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  brand: 'bg-brand-soft text-brand',
} as const;

/** A state in one or two words on a tinted ground; never color alone. */
export function StatusPill({
  tone = 'neutral',
  children,
}: {
  tone?: keyof typeof pillStyles;
  children: ReactNode;
}) {
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-caption uppercase',
        pillStyles[tone],
      )}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {children}
    </span>
  );
}

export function EmptyState({
  title,
  body,
  actions,
}: {
  title: string;
  body?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-line-strong p-6">
      <h2 className="text-heading text-ink">{title}</h2>
      {body ? <p className="text-ink-muted">{body}</p> : null}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

export function Loading() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <p role="status" className="flex items-center gap-2 text-ink-muted">
      <LoaderCircle aria-hidden className="size-4 animate-spin" />
      {t('common.loading')}
    </p>
  );
}

/** A message tied to a form or a request: errors in danger, confirmations in positive. */
export function Notice({
  tone,
  children,
}: {
  tone: 'danger' | 'positive' | 'warning';
  children: ReactNode;
}) {
  const styles = {
    danger: 'bg-danger-soft text-danger',
    positive: 'bg-positive-soft text-positive',
    warning: 'bg-warning-soft text-warning',
  } as const;
  return (
    <p
      role={tone === 'danger' ? 'alert' : 'status'}
      className={cx('rounded-sm px-3 py-2', styles[tone])}
    >
      {children}
    </p>
  );
}

/** Modal built on the native <dialog>: focus trap, Escape and inert background for free. */
export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface-raised p-0 text-ink shadow-lg backdrop:bg-ink/40"
    >
      {open ? (
        <div className="flex flex-col gap-4 p-6">
          <h2 id={titleId} className="text-heading">
            {title}
          </h2>
          {children}
        </div>
      ) : null}
    </dialog>
  );
}
