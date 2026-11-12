import { LoaderCircle, X } from 'lucide-react';
import {
  type ButtonHTMLAttributes,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { cx, focusRing } from '../lib/cx';

import { type ButtonVariant, buttonClass } from '../lib/controls';
import { usePageTitle } from '../lib/page-title';
import { PortalContainer } from '../lib/portal-container';

export {
  Checkbox,
  CheckboxField,
  DateField,
  FieldShell,
  MoneyField,
  FileDrop,
  MonthField,
  MonthPicker,
  PeriodPicker,
  MultiSelect,
  type MultiSelectOption,
  SearchInput,
  SegmentedControl,
  Select,
  SelectField,
  SelectGroup,
  SelectItem,
  Switch,
  TextArea,
  TextField,
} from './form';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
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
      className={buttonClass(variant, size, className)}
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

export function Card({
  children,
  className,
  flush = false,
  as: Tag = 'section',
}: {
  children: ReactNode;
  className?: string;
  /** No inner padding: for lists and tables that run edge to edge. */
  flush?: boolean;
  as?: 'section' | 'div' | 'article';
}) {
  return (
    <Tag
      className={cx(
        'rounded-md border border-line bg-surface-raised',
        flush ? 'overflow-hidden' : 'p-4',
        className,
      )}
    >
      {children}
    </Tag>
  );
}

/** Page title in Bricolage Grotesque; on phones it moves to the top bar and the actions stay. */
export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  usePageTitle(title);
  return (
    <header
      className={cx(
        'flex flex-wrap items-center justify-between gap-4',
        actions ? undefined : 'max-md:contents',
      )}
    >
      <h1 className="font-display text-display-title text-ink max-md:sr-only">{title}</h1>
      {/* Phones: the actions fill the row in equal parts, as the Android app's buttons. */}
      {actions ? (
        <div className="flex flex-wrap gap-2 max-md:w-full max-md:[&>*]:flex-1">{actions}</div>
      ) : null}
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
  icon,
}: {
  title: string;
  body?: string;
  actions?: ReactNode;
  /** A Lucide icon element shown on a plate above the title. */
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-md border border-dashed border-line-strong p-6">
      {icon ? (
        <span
          aria-hidden
          className="flex size-10 items-center justify-center rounded-full bg-brand-soft text-brand"
        >
          {icon}
        </span>
      ) : null}
      <h2 className="text-heading text-ink">{title}</h2>
      {body ? <p className="text-ink-muted">{body}</p> : null}
      {/* Phones: the actions fill the row in equal parts, as the Android app's buttons. */}
      {actions ? (
        <div className="flex flex-wrap gap-2 max-md:w-full max-md:[&>*]:flex-1">{actions}</div>
      ) : null}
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

/**
 * Modal built on the native <dialog>: focus trap, Escape and inert background for free.
 * Menus and pickers inside portal into the dialog, since the top layer hides anything else.
 */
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
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const ref = useRef<HTMLDialogElement>(null);
  const [node, setNode] = useState<HTMLDialogElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={(element) => {
        ref.current = element;
        setNode(element);
      }}
      aria-labelledby={titleId}
      onClose={onClose}
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-line bg-surface-raised p-0 text-ink shadow-lg backdrop:bg-surface-sunken/80 backdrop:backdrop-blur-sm"
    >
      {open ? (
        <PortalContainer value={node}>
          <div className="flex flex-col gap-5 p-6">
            <div className="flex items-start justify-between gap-4">
              <h2 id={titleId} className="text-heading">
                {title}
              </h2>
              <IconButton
                label={t('common.close')}
                size="sm"
                onClick={onClose}
                className="-mt-1.5 -mr-2"
              >
                <X aria-hidden className="size-5" />
              </IconButton>
            </div>
            {children}
          </div>
        </PortalContainer>
      ) : null}
    </dialog>
  );
}
