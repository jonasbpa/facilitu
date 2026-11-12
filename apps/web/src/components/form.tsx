import { formatDate, formatMonth } from '@facilitu/i18n';
import {
  addMonths,
  formatMoneyInput,
  isValidRange,
  MAX_PERIOD_YEARS,
  maskMoneyInput,
  monthsPeriod,
  normalizePeriod,
  type Period,
  periodMonth,
  periodRange,
  shiftPeriod,
  thisMonth,
  wholeMonths,
  wholeYears,
  yearsPeriod,
} from '@facilitu/domain';
import * as CheckboxPrimitive from '@radix-ui/react-checkbox';
import * as Popover from '@radix-ui/react-popover';
import * as SelectPrimitive from '@radix-ui/react-select';
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileText,
  Minus,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import {
  type ControlSize,
  controlHeight,
  controlStyles,
  monthLabel,
  parseMonth,
  periodLabel,
  shiftMonth,
  toMonth,
} from '../lib/controls';
import { cx, focusRing } from '../lib/cx';
import { usePortalContainer } from '../lib/portal-container';

/* ---------------------------------------------------------------------------------------------
 * Shared look. Every control is one of two heights so toolbars line up with buttons:
 * `md` (40px) in forms and page headers, `sm` (36px) in toolbars and filter bars.
 * ------------------------------------------------------------------------------------------- */

/** The floating layer of every menu and picker: raised, bordered, with the one big shadow. */
const floatingStyles = 'z-50 rounded-md border border-line bg-surface-raised text-ink shadow-lg';

interface FieldShellProps {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode;
}

/** Label above, hint or error below, wired with ids for screen readers. */
export function FieldShell({ label, hint, error, children }: FieldShellProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1.5">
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

/* --------------------------------------------- Text --------------------------------------- */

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

export interface MoneyFieldProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'value' | 'onChange' | 'type' | 'inputMode'
> {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  /** Integer cents. */
  value: number;
  onValueChange: (cents: number) => void;
  /** Typing "-" flips the sign (balances); off for amounts whose sign comes from elsewhere. */
  allowNegative?: boolean;
}

/**
 * Money typed like a cash register: starts at "0,00" and each digit pushes in from the right,
 * so "2324" reads 23,24. The caret always sits at the end, where the digits land.
 */
export function MoneyField({
  label,
  hint,
  error,
  value,
  onValueChange,
  allowNegative = false,
  className,
  ...props
}: MoneyFieldProps) {
  const [pendingMinus, setPendingMinus] = useState(false);
  const negative = value < 0 || (value === 0 && pendingMinus);
  const text = formatMoneyInput(value, negative);
  const toEnd = (input: HTMLInputElement) => {
    const end = input.value.length;
    if (input.selectionStart !== end || input.selectionEnd !== end) {
      input.setSelectionRange(end, end);
    }
  };
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <input
          id={id}
          type="text"
          inputMode={allowNegative ? 'text' : 'numeric'}
          autoComplete="off"
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={cx(controlStyles, 'h-10 w-full text-right tabular-nums', className)}
          {...props}
          value={text}
          onChange={(event) => {
            const input = event.currentTarget;
            const next = maskMoneyInput(input.value, allowNegative);
            setPendingMinus(next.negative);
            onValueChange(next.cents);
            requestAnimationFrame(() => toEnd(input));
          }}
          onFocus={(event) => {
            const input = event.currentTarget;
            requestAnimationFrame(() => toEnd(input));
            props.onFocus?.(event);
          }}
          onClick={(event) => {
            toEnd(event.currentTarget);
            props.onClick?.(event);
          }}
          onKeyUp={(event) => {
            toEnd(event.currentTarget);
            props.onKeyUp?.(event);
          }}
        />
      )}
    </FieldShell>
  );
}

/** A bare multi-line input, for when the label is placed by hand. */
export function TextArea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cx(controlStyles, 'w-full py-2', className)} {...props} />;
}

export interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'size' | 'onChange' | 'value'
> {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  size?: ControlSize;
}

/** A search box with the magnifier inside and a button to clear it. */
export function SearchInput({
  label,
  value,
  onValueChange,
  size = 'sm',
  className,
  ...props
}: SearchInputProps) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <div className={cx('relative flex min-w-0 items-center', className)}>
      <Search aria-hidden className="pointer-events-none absolute left-3 size-4 text-ink-muted" />
      <input
        type="search"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        className={cx(
          controlStyles,
          controlHeight[size],
          'w-full pr-9 pl-9 [&::-webkit-search-cancel-button]:hidden',
        )}
        {...props}
      />
      {value ? (
        <button
          type="button"
          aria-label={t('picker.clear')}
          title={t('picker.clear')}
          onClick={() => onValueChange('')}
          className={cx(
            'absolute right-1.5 inline-flex size-6 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-sunken hover:text-ink',
            focusRing,
          )}
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

/* --------------------------------------------- Select ------------------------------------- */

/** Radix forbids an empty item value; "" (no choice, "all") travels under this name. */
const EMPTY = '__empty__';
const toRadix = (value: string) => (value === '' ? EMPTY : value);
const fromRadix = (value: string) => (value === EMPTY ? '' : value);

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  children: ReactNode;
  /** Accessible name when no visible label points at the trigger. */
  label?: string | undefined;
  placeholder?: string | undefined;
  size?: ControlSize;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  id?: string | undefined;
  'aria-describedby'?: string | undefined;
  className?: string | undefined;
}

/** A themed listbox: same height as buttons, our chevron, a floating menu with a check. */
export function Select({
  value,
  onValueChange,
  children,
  label,
  placeholder,
  size = 'md',
  disabled,
  invalid,
  id,
  className,
  'aria-describedby': describedBy,
}: SelectProps) {
  const container = usePortalContainer();
  return (
    <SelectPrimitive.Root
      // With a placeholder, "" means nothing chosen yet; Radix shows the placeholder for "".
      value={value === '' && placeholder !== undefined ? '' : toRadix(value)}
      onValueChange={(next) => onValueChange(fromRadix(next))}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        id={id}
        aria-label={label}
        aria-describedby={describedBy}
        aria-invalid={invalid ? true : undefined}
        className={cx(
          controlStyles,
          controlHeight[size],
          'group inline-flex min-w-0 items-center justify-between gap-2 text-left',
          'data-[placeholder]:text-ink-muted',
          className,
        )}
      >
        <span className="truncate">
          <SelectPrimitive.Value placeholder={placeholder} />
        </span>
        <SelectPrimitive.Icon asChild>
          <ChevronDown
            aria-hidden
            className="size-4 shrink-0 text-ink-muted transition-transform group-data-[state=open]:rotate-180"
          />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={container}>
        <SelectPrimitive.Content
          position="popper"
          sideOffset={4}
          collisionPadding={8}
          className={cx(
            floatingStyles,
            'max-h-[min(24rem,var(--radix-select-content-available-height))] min-w-[var(--radix-select-trigger-width)] overflow-hidden',
          )}
        >
          <SelectPrimitive.ScrollUpButton className="flex h-6 items-center justify-center text-ink-muted">
            <ChevronDown aria-hidden className="size-4 rotate-180" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="p-1">{children}</SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="flex h-6 items-center justify-center text-ink-muted">
            <ChevronDown aria-hidden className="size-4" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

export function SelectItem({
  value,
  children,
  disabled,
  indent = false,
}: {
  value: string;
  children: ReactNode;
  disabled?: boolean | undefined;
  /** A child entry under a group's parent (subcategories). */
  indent?: boolean;
}) {
  return (
    <SelectPrimitive.Item
      value={toRadix(value)}
      disabled={disabled}
      className={cx(
        'relative flex min-h-9 items-center gap-2 rounded-sm py-1.5 pr-8 text-body text-ink outline-none select-none',
        indent ? 'pl-6' : 'pl-2',
        'data-[highlighted]:bg-surface-sunken data-[state=checked]:font-medium data-[state=checked]:text-brand',
        'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
      )}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectPrimitive.ItemIndicator className="absolute right-2 inline-flex">
        <Check aria-hidden className="size-4" />
      </SelectPrimitive.ItemIndicator>
    </SelectPrimitive.Item>
  );
}

export function SelectGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <SelectPrimitive.Group className="pt-1 not-first:mt-1 not-first:border-t not-first:border-line">
      <SelectPrimitive.Label className="px-2 pt-1.5 pb-1 text-caption text-ink-muted uppercase">
        {label}
      </SelectPrimitive.Label>
      {children}
    </SelectPrimitive.Group>
  );
}

export interface SelectFieldProps extends Omit<SelectProps, 'label' | 'id' | 'invalid'> {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
}

export function SelectField({ label, hint, error, className, ...props }: SelectFieldProps) {
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <Select
          id={id}
          aria-describedby={describedBy}
          invalid={Boolean(error)}
          className={cx('w-full', className)}
          {...props}
        />
      )}
    </FieldShell>
  );
}

/* --------------------------------------------- MultiSelect -------------------------------- */

export interface MultiSelectOption {
  value: string;
  label: string;
  /** A heading the option sits under (parent category); consecutive options share it. */
  group?: string | undefined;
  /** A child entry under its group's parent (subcategories). */
  indent?: boolean | undefined;
  /** Background class of a color dot before the label (category color). */
  mark?: string | undefined;
}

/**
 * A filter that takes several values: a trigger like a Select that opens a checklist. Nothing
 * checked means no filter, so the trigger then shows `allLabel`.
 */
export function MultiSelect({
  label,
  allLabel,
  values,
  onValuesChange,
  options,
  size = 'md',
  className,
}: {
  label: string;
  allLabel: string;
  values: readonly string[];
  onValuesChange: (values: string[]) => void;
  options: readonly MultiSelectOption[];
  size?: ControlSize;
  className?: string | undefined;
}) {
  const container = usePortalContainer();
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const chosen = new Set(values);
  const first = options.find((option) => chosen.has(option.value));
  const summary =
    values.length === 0
      ? allLabel
      : values.length === 1 && first
        ? first.label
        : t('picker.selectedCount', { count: values.length });
  const toggle = (value: string, on: boolean) =>
    onValuesChange(on ? [...values, value] : values.filter((candidate) => candidate !== value));
  return (
    <Popover.Root>
      <Popover.Trigger
        aria-label={`${label}: ${summary}`}
        className={triggerStyles(size, cx('group justify-between', className))}
      >
        <span className="flex min-w-0 items-center gap-2">
          {values.length === 1 && first?.mark ? (
            <span aria-hidden className={cx('size-2 shrink-0 rounded-full', first.mark)} />
          ) : null}
          <span className="truncate">{summary}</span>
        </span>
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-ink-muted transition-transform group-data-[state=open]:rotate-180"
        />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Content
          sideOffset={4}
          align="start"
          collisionPadding={8}
          className={cx(
            floatingStyles,
            'flex max-h-[min(24rem,var(--radix-popover-content-available-height))] w-64 flex-col',
          )}
        >
          <ul aria-label={label} className="flex-1 overflow-y-auto p-1">
            {options.map((option, index) => {
              const heading =
                option.group !== undefined && option.group !== options[index - 1]?.group
                  ? option.group
                  : null;
              return (
                <li key={option.value}>
                  {heading !== null ? (
                    <span
                      className={cx(
                        'block px-2 pt-1.5 pb-1 text-caption text-ink-muted uppercase',
                        index > 0 && 'mt-1 border-t border-line pt-2',
                      )}
                    >
                      {heading}
                    </span>
                  ) : null}
                  <label
                    className={cx(
                      'flex min-h-9 cursor-pointer items-center gap-2 rounded-sm py-1.5 pr-2 text-body text-ink hover:bg-surface-sunken',
                      option.indent ? 'pl-6' : 'pl-2',
                    )}
                  >
                    <Checkbox
                      checked={chosen.has(option.value)}
                      onCheckedChange={(on) => toggle(option.value, on)}
                    />
                    {option.mark ? (
                      <span
                        aria-hidden
                        className={cx('size-2 shrink-0 rounded-full', option.mark)}
                      />
                    ) : null}
                    <span className="truncate">{option.label}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          {values.length > 0 ? (
            <div className="border-t border-line p-1">
              <button
                type="button"
                onClick={() => onValuesChange([])}
                className={cx(
                  'flex h-9 w-full items-center rounded-sm px-2 text-body text-link hover:bg-surface-sunken',
                  focusRing,
                )}
              >
                {t('picker.clearSelection')}
              </button>
            </div>
          ) : null}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/* --------------------------------------------- Checkbox ----------------------------------- */

export interface CheckboxProps {
  checked: boolean | 'indeterminate';
  onCheckedChange: (checked: boolean) => void;
  /** Accessible name when there is no visible label. */
  label?: string | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
  /** Raw click, for range selection with Shift. Runs before onCheckedChange. */
  onClick?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
  className?: string | undefined;
}

export function Checkbox({
  checked,
  onCheckedChange,
  label,
  id,
  disabled,
  onClick,
  className,
}: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      id={id}
      checked={checked}
      onCheckedChange={(next) => onCheckedChange(next === true)}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      className={cx(
        'peer inline-flex size-[18px] shrink-0 items-center justify-center rounded-[5px] border border-line-strong bg-surface-raised transition-colors',
        'hover:border-brand data-[state=checked]:border-brand data-[state=checked]:bg-brand',
        'data-[state=indeterminate]:border-brand data-[state=indeterminate]:bg-brand',
        'text-on-brand disabled:cursor-not-allowed disabled:opacity-60',
        focusRing,
        className,
      )}
    >
      <CheckboxPrimitive.Indicator>
        {checked === 'indeterminate' ? (
          <Minus aria-hidden className="size-3.5" strokeWidth={3} />
        ) : (
          <Check aria-hidden className="size-3.5" strokeWidth={3} />
        )}
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

/** A checkbox with its label on the right; the whole line is clickable. */
export function CheckboxField({
  label,
  hint,
  checked,
  onCheckedChange,
  disabled,
}: {
  label: string;
  hint?: string | undefined;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean | undefined;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        className="mt-0.5"
      />
      <div className="flex flex-col gap-0.5">
        <label htmlFor={id} className="text-body text-ink select-none">
          {label}
        </label>
        {hint ? <p className="text-caption text-ink-muted normal-case">{hint}</p> : null}
      </div>
    </div>
  );
}

/* --------------------------------------------- Segmented control -------------------------- */

export interface Segment<Value extends string> {
  value: Value;
  label: string;
  icon?: ReactNode;
}

/** Two to four mutually exclusive choices shown side by side (a radio group). */
export function SegmentedControl<Value extends string>({
  label,
  value,
  onValueChange,
  options,
  size = 'sm',
  disabled = false,
  className,
}: {
  label: string;
  value: Value;
  onValueChange: (value: Value) => void;
  options: readonly Segment<Value>[];
  size?: ControlSize;
  disabled?: boolean;
  className?: string | undefined;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const move = (event: KeyboardEvent, index: number) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : -1;
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    const option = options[next];
    if (!option) return;
    onValueChange(option.value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cx(
        'inline-flex items-center gap-0.5 rounded-sm border border-line-strong bg-surface-sunken p-0.5',
        // Phones: the full width, equal segments, as in the Android app.
        'max-md:flex max-md:w-full max-md:overflow-x-auto',
        controlHeight[size],
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      {options.map((option, index) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => {
              refs.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            tabIndex={active ? 0 : -1}
            onClick={() => onValueChange(option.value)}
            onKeyDown={(event) => move(event, index)}
            className={cx(
              'inline-flex h-full items-center gap-1.5 rounded-[4px] px-3 text-body whitespace-nowrap transition-colors',
              'max-md:flex-1 max-md:justify-center max-md:px-2',
              active
                ? 'bg-surface-raised font-medium text-ink shadow-sm'
                : 'text-ink-muted hover:text-ink',
              focusRing,
            )}
          >
            {option.icon}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/* --------------------------------------------- Month picker ------------------------------- */

function MonthGrid({
  value,
  onSelect,
  range,
  embedded = false,
  isDisabled,
}: {
  /** Inside another picker: no padding of its own, the parent's width. */
  embedded?: boolean;
  value: string;
  onSelect: (month: string) => void;
  /** Months that cannot be picked (a period past the longest allowed). */
  isDisabled?: ((month: string) => boolean) | undefined;
  /** Months between these two (inclusive) are tinted; both ends read as selected. */
  range?: { first: string; last: string } | undefined;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const selected = parseMonth(value);
  const [year, setYear] = useState(selected.year);
  const now = new Date();
  const current = toMonth(now.getFullYear(), now.getMonth() + 1);
  return (
    <div className={cx('flex flex-col gap-2', embedded ? 'w-full' : 'w-64 p-3')}>
      <div className="flex items-center justify-between">
        <PickerNav label={t('picker.previousYear')} onClick={() => setYear(year - 1)} back />
        <span className="text-body-strong tabular-nums">{year}</span>
        <PickerNav label={t('picker.nextYear')} onClick={() => setYear(year + 1)} />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {Array.from({ length: 12 }, (_, index) => {
          const month = toMonth(year, index + 1);
          const active = range ? month === range.first || month === range.last : month === value;
          const inside = Boolean(range && month > range.first && month < range.last);
          const disabled = isDisabled?.(month) ?? false;
          return (
            <button
              key={month}
              type="button"
              aria-pressed={active}
              aria-label={monthLabel(month)}
              disabled={disabled}
              onClick={() => onSelect(month)}
              className={cx(
                'h-9 rounded-sm text-body capitalize transition-colors',
                active
                  ? 'bg-brand font-medium text-on-brand'
                  : disabled
                    ? 'cursor-not-allowed text-ink-muted opacity-40'
                    : inside
                      ? 'bg-brand-soft text-ink'
                      : 'text-ink hover:bg-surface-sunken',
                !active && month === current && 'ring-1 ring-brand ring-inset',
                focusRing,
              )}
            >
              {formatMonth(month, 'short').split(' ')[0]}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PickerNav({
  label,
  onClick,
  back = false,
}: {
  label: string;
  onClick: () => void;
  back?: boolean;
}) {
  const Icon = back ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cx(
        'inline-flex size-8 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-sunken hover:text-ink',
        focusRing,
      )}
    >
      <Icon aria-hidden className="size-4" />
    </button>
  );
}

const triggerStyles = (size: ControlSize, className?: string) =>
  cx(
    controlStyles,
    controlHeight[size],
    'inline-flex min-w-0 items-center gap-2 text-left',
    'data-[state=open]:border-brand',
    className,
  );

/**
 * A month chooser for page headers and filter bars: arrows step one month, the middle opens
 * a year grid. Values are `YYYY-MM`.
 */
export function MonthPicker({
  value,
  onValueChange,
  label,
  size = 'sm',
  className,
}: {
  value: string;
  onValueChange: (month: string) => void;
  label: string;
  size?: ControlSize;
  className?: string | undefined;
}) {
  const container = usePortalContainer();
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [open, setOpen] = useState(false);
  const step = cx(
    'inline-flex shrink-0 items-center justify-center rounded-sm border border-line-strong bg-surface-raised text-ink-muted transition-colors',
    'hover:border-ink-muted hover:text-ink',
    size === 'md' ? 'size-10' : 'size-9',
    // Phones: bare chevrons at both ends, as in the Android app.
    'max-md:border-0 max-md:bg-transparent max-md:text-ink',
    focusRing,
  );
  return (
    <div
      role="group"
      aria-label={label}
      className={cx('inline-flex items-center gap-1 max-md:flex max-md:w-full', className)}
    >
      <button
        type="button"
        aria-label={t('picker.previousMonth')}
        title={t('picker.previousMonth')}
        onClick={() => onValueChange(shiftMonth(value, -1))}
        className={step}
      >
        <ChevronLeft aria-hidden className="size-4" />
      </button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          className={triggerStyles(
            size,
            'min-w-44 justify-center max-md:min-w-0 max-md:flex-1 max-md:border-0 max-md:bg-transparent max-md:font-semibold',
          )}
        >
          <CalendarDays aria-hidden className="size-4 shrink-0 text-ink-muted max-md:hidden" />
          <span className="truncate font-medium">{monthLabel(value)}</span>
        </Popover.Trigger>
        <Popover.Portal container={container}>
          <Popover.Content sideOffset={4} collisionPadding={8} className={floatingStyles}>
            <MonthGrid
              value={value}
              onSelect={(month) => {
                onValueChange(month);
                setOpen(false);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button
        type="button"
        aria-label={t('picker.nextMonth')}
        title={t('picker.nextMonth')}
        onClick={() => onValueChange(shiftMonth(value, 1))}
        className={step}
      >
        <ChevronRight aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/** A month in a form: label above, the year grid in a popover. */
export function MonthField({
  label,
  hint,
  error,
  value,
  onValueChange,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  value: string;
  onValueChange: (month: string) => void;
}) {
  const container = usePortalContainer();
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [open, setOpen] = useState(false);
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            id={id}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            className={triggerStyles('md', 'w-full justify-between')}
          >
            <span className={cx('truncate', !value && 'text-ink-muted')}>
              {value ? monthLabel(value) : t('picker.chooseMonth')}
            </span>
            <CalendarDays aria-hidden className="size-4 shrink-0 text-ink-muted" />
          </Popover.Trigger>
          <Popover.Portal container={container}>
            <Popover.Content
              sideOffset={4}
              align="start"
              collisionPadding={8}
              className={floatingStyles}
            >
              <MonthGrid
                value={value}
                onSelect={(month) => {
                  onValueChange(month);
                  setOpen(false);
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </FieldShell>
  );
}

/* --------------------------------------------- Date picker -------------------------------- */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function addDays(date: string, days: number): string {
  const match = DATE_RE.exec(date);
  const value = new Date(
    Date.UTC(Number(match?.[1] ?? 1970), Number(match?.[2] ?? 1) - 1, Number(match?.[3] ?? 1)),
  );
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function todayIso(): string {
  const now = new Date();
  return isoDate(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Sunday-first weekday initials in pt-BR: D S T Q Q S S. */
function weekdayInitials(): string[] {
  const format = new Intl.DateTimeFormat('pt-BR', { weekday: 'narrow', timeZone: 'UTC' });
  // 2026-11-01 is a Sunday.
  return Array.from({ length: 7 }, (_, index) =>
    format.format(new Date(Date.UTC(2026, 10, 1 + index))).toUpperCase(),
  );
}

function Calendar({
  value,
  onSelect,
  range,
  embedded = false,
  isDisabled,
}: {
  /** Inside another picker: no padding of its own, the parent's width. */
  embedded?: boolean;
  value: string;
  onSelect: (date: string) => void;
  /** Days that cannot be picked (a period past the longest allowed). */
  isDisabled?: ((date: string) => boolean) | undefined;
  /** Days between these two (inclusive) are tinted; both ends read as selected. */
  range?: { from: string; to: string } | undefined;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const today = todayIso();
  const [focused, setFocused] = useState(DATE_RE.test(value) ? value : today);
  const month = focused.slice(0, 7);
  const grid = useRef<HTMLDivElement>(null);
  const shouldFocus = useRef(false);

  useEffect(() => {
    if (!shouldFocus.current) return;
    shouldFocus.current = false;
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${focused}"]`)?.focus();
  }, [focused]);

  const { year, month: monthNumber } = parseMonth(month);
  const first = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: first }, () => null),
    ...Array.from({ length: days }, (_, index) => isoDate(year, monthNumber, index + 1)),
  ];

  const onKeyDown = (event: KeyboardEvent) => {
    const moves: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
    };
    const delta = moves[event.key];
    if (delta === undefined) return;
    event.preventDefault();
    shouldFocus.current = true;
    setFocused(addDays(focused, delta));
  };

  const goMonth = (delta: number) => setFocused(`${shiftMonth(month, delta)}-01`);

  return (
    <div className={cx('flex flex-col gap-2', embedded ? 'w-full' : 'w-72 p-3')}>
      <div className="flex items-center justify-between">
        <PickerNav label={t('picker.previousMonth')} onClick={() => goMonth(-1)} back />
        <span className="text-body-strong" aria-live="polite">
          {monthLabel(month)}
        </span>
        <PickerNav label={t('picker.nextMonth')} onClick={() => goMonth(1)} />
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center" aria-hidden>
        {weekdayInitials().map((day, index) => (
          <span key={index} className="py-1 text-caption text-ink-muted">
            {day}
          </span>
        ))}
      </div>
      <div ref={grid} role="grid" className="grid grid-cols-7 gap-0.5" onKeyDown={onKeyDown}>
        {cells.map((date, index) => {
          if (!date) return <span key={`blank-${index}`} />;
          const active = range ? date === range.from || date === range.to : date === value;
          const inside = Boolean(range && date > range.from && date < range.to);
          const disabled = isDisabled?.(date) ?? false;
          return (
            <button
              key={date}
              type="button"
              data-date={date}
              tabIndex={date === focused ? 0 : -1}
              aria-pressed={active}
              aria-label={formatDate(date, 'sentence')}
              disabled={disabled}
              onClick={() => onSelect(date)}
              className={cx(
                'h-9 rounded-sm text-body tabular-nums transition-colors',
                active
                  ? 'bg-brand font-medium text-on-brand'
                  : disabled
                    ? 'cursor-not-allowed text-ink-muted opacity-40'
                    : inside
                      ? 'bg-brand-soft text-ink'
                      : 'text-ink hover:bg-surface-sunken',
                !active && date === today && 'ring-1 ring-brand ring-inset',
                focusRing,
              )}
            >
              {Number(date.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** A calendar date in a form. Values are `YYYY-MM-DD`; the trigger reads "04/11/2026". */
export function DateField({
  label,
  hint,
  error,
  value,
  onValueChange,
  clearable = false,
  disabled = false,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  value: string;
  onValueChange: (date: string) => void;
  /** Optional dates get a "Limpar data" action. */
  clearable?: boolean;
  disabled?: boolean;
}) {
  const container = usePortalContainer();
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [open, setOpen] = useState(false);
  return (
    <FieldShell label={label} hint={hint} error={error}>
      {({ id, describedBy }) => (
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            id={id}
            disabled={disabled}
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            className={triggerStyles('md', 'w-full justify-between')}
          >
            <span className={cx('truncate tabular-nums', !value && 'text-ink-muted')}>
              {DATE_RE.test(value) ? formatDate(value, 'form') : t('picker.chooseDate')}
            </span>
            <CalendarDays aria-hidden className="size-4 shrink-0 text-ink-muted" />
          </Popover.Trigger>
          <Popover.Portal container={container}>
            <Popover.Content
              sideOffset={4}
              align="start"
              collisionPadding={8}
              className={floatingStyles}
            >
              <Calendar
                value={value}
                onSelect={(date) => {
                  onValueChange(date);
                  setOpen(false);
                }}
              />
              {clearable && value ? (
                <div className="flex justify-end border-t border-line px-3 py-2">
                  <button
                    type="button"
                    onClick={() => {
                      onValueChange('');
                      setOpen(false);
                    }}
                    className={cx(
                      'rounded-sm text-caption text-ink-muted hover:text-ink',
                      focusRing,
                    )}
                  >
                    {t('picker.clearDate')}
                  </button>
                </div>
              ) : null}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </FieldShell>
  );
}

/* --------------------------------------------- Period picker ------------------------------ */

type PeriodTab = 'days' | 'months' | 'years';

const tabKey = { days: 'Days', months: 'Months', years: 'Years' } as const;

function periodTab(period: Period): PeriodTab {
  if (period.kind === 'month') return 'months';
  if (period.kind === 'year') return 'years';
  if (wholeYears(period) !== null) return 'years';
  return wholeMonths(period) === null ? 'days' : 'months';
}

function YearGrid({
  range,
  onSelect,
  isDisabled,
}: {
  /** Years between these two (inclusive) are tinted; both ends read as selected. */
  range: { first: number; last: number } | undefined;
  onSelect: (year: number) => void;
  /** Years that cannot be picked (a period past the longest allowed). */
  isDisabled?: ((year: number) => boolean) | undefined;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const current = new Date().getFullYear();
  // Pages of 12 years; the first page ends at the current year (or the chosen one, if later).
  const [last, setLast] = useState(Math.max(range?.last ?? current, current));
  const years = Array.from({ length: 12 }, (_, index) => last - 11 + index);
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <PickerNav label={t('picker.previousYears')} onClick={() => setLast(last - 12)} back />
        <span className="text-body-strong tabular-nums">
          {years[0]} – {years.at(-1)}
        </span>
        <PickerNav label={t('picker.nextYears')} onClick={() => setLast(last + 12)} />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {years.map((year) => {
          const active = Boolean(range && (year === range.first || year === range.last));
          const inside = Boolean(range && year > range.first && year < range.last);
          const disabled = isDisabled?.(year) ?? false;
          return (
            <button
              key={year}
              type="button"
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onSelect(year)}
              className={cx(
                'h-9 rounded-sm text-body tabular-nums transition-colors',
                active
                  ? 'bg-brand font-medium text-on-brand'
                  : disabled
                    ? 'cursor-not-allowed text-ink-muted opacity-40'
                    : inside
                      ? 'bg-brand-soft text-ink'
                      : 'text-ink hover:bg-surface-sunken',
                !active && year === current && 'ring-1 ring-brand ring-inset',
                focusRing,
              )}
            >
              {year}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * The popover body: days, months or years. The first tap applies that one day, month or year
 * and keeps the popover open; a second tap stretches it into a period and closes.
 */
function PeriodChooser({
  value,
  onPreview,
  onSelect,
}: {
  value: Period;
  /** A choice that may still grow into a period: applied, the popover stays open. */
  onPreview: (period: Period) => void;
  onSelect: (period: Period) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [tab, setTab] = useState<PeriodTab>(periodTab(value));
  const range = periodRange(value);
  const shown = periodTab(value) === tab;
  // The first tap of a possible period, waiting for a second one.
  const [start, setStart] = useState<string | null>(null);
  const now = thisMonth();
  const lastMonths = (count: number) => monthsPeriod(addMonths(now, 1 - count), now);
  // Once the first end is down, ends that would make the period too long are off.
  const tooLong = (unit: string, span: (first: string) => Period) =>
    start !== null && start !== unit && !isValidRange(periodRange(span(start)));
  const daySpan = (date: string) => (first: string) => {
    const [from, to] = first <= date ? [first, date] : [date, first];
    return normalizePeriod({ from, to });
  };
  const monthSpan = (month: string) => (first: string) => monthsPeriod(first, month);
  const yearSpan = (year: number) => (first: string) => yearsPeriod(Number(first), year);
  const pick = (unit: string, single: Period, span: (first: string) => Period) => {
    if (start === unit) {
      onSelect(single);
    } else if (start === null) {
      setStart(unit);
      onPreview(single);
    } else {
      onSelect(span(start));
    }
  };
  return (
    <div className="flex w-72 flex-col gap-3 p-3">
      <SegmentedControl
        size="sm"
        label={t('picker.periodKind')}
        value={tab}
        onValueChange={(next) => {
          setStart(null);
          setTab(next);
        }}
        options={[
          { value: 'days', label: t('picker.periodKinds.days') },
          { value: 'months', label: t('picker.periodKinds.months') },
          { value: 'years', label: t('picker.periodKinds.years') },
        ]}
        className="flex w-full [&>button]:flex-1 [&>button]:justify-center [&>button]:px-1"
      />
      <p className="text-caption text-ink-muted normal-case" aria-live="polite">
        {t(start ? `picker.extend${tabKey[tab]}` : `picker.pick${tabKey[tab]}`)}{' '}
        {t('picker.maxPeriod', { years: MAX_PERIOD_YEARS })}
      </p>
      {tab === 'days' ? (
        <Calendar
          embedded
          value={range.from}
          range={shown ? range : { from: '', to: '' }}
          isDisabled={(date) => tooLong(date, daySpan(date))}
          onSelect={(date) => pick(date, { kind: 'range', from: date, to: date }, daySpan(date))}
        />
      ) : null}
      {tab === 'months' ? (
        <>
          <MonthGrid
            embedded
            value={periodMonth(value)}
            range={
              shown
                ? { first: range.from.slice(0, 7), last: range.to.slice(0, 7) }
                : { first: '', last: '' }
            }
            isDisabled={(month) => tooLong(month, monthSpan(month))}
            onSelect={(month) => pick(month, { kind: 'month', month }, monthSpan(month))}
          />
          <div className="flex flex-wrap gap-1 border-t border-line pt-3">
            {[3, 6, 12].map((count) => (
              <button
                key={count}
                type="button"
                onClick={() => onSelect(lastMonths(count))}
                className={cx(
                  'h-8 rounded-sm border border-line-strong px-2 text-caption text-ink normal-case hover:bg-surface-sunken',
                  focusRing,
                )}
              >
                {t('picker.lastMonths', { count })}
              </button>
            ))}
          </div>
        </>
      ) : null}
      {tab === 'years' ? (
        <YearGrid
          range={
            shown
              ? { first: Number(range.from.slice(0, 4)), last: Number(range.to.slice(0, 4)) }
              : undefined
          }
          isDisabled={(year) => tooLong(String(year), yearSpan(year))}
          onSelect={(year) => pick(String(year), { kind: 'year', year }, yearSpan(year))}
        />
      ) : null}
    </div>
  );
}

/**
 * The period chooser for page headers and filter bars: arrows step one period back or forward
 * (a month, a year, or a span of the same size); the middle opens days, months and years, where
 * one tap picks one and a second tap stretches it into a period.
 */
export function PeriodPicker({
  value,
  onValueChange,
  label,
  size = 'sm',
  className,
}: {
  value: Period;
  onValueChange: (period: Period) => void;
  label: string;
  size?: ControlSize;
  className?: string | undefined;
}) {
  const container = usePortalContainer();
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [open, setOpen] = useState(false);
  const step = cx(
    'inline-flex shrink-0 items-center justify-center rounded-sm border border-line-strong bg-surface-raised text-ink-muted transition-colors',
    'hover:border-ink-muted hover:text-ink',
    size === 'md' ? 'size-10' : 'size-9',
    // Phones: bare chevrons at both ends, as in the Android app.
    'max-md:border-0 max-md:bg-transparent max-md:text-ink',
    focusRing,
  );
  const stepLabels = {
    month: ['picker.previousMonth', 'picker.nextMonth'],
    year: ['picker.previousYear', 'picker.nextYear'],
    range: ['picker.previousPeriod', 'picker.nextPeriod'],
  } as const;
  const [previousLabel, nextLabel] = stepLabels[value.kind];
  return (
    <div
      role="group"
      aria-label={label}
      className={cx('inline-flex items-center gap-1 max-md:flex max-md:w-full', className)}
    >
      <button
        type="button"
        aria-label={t(previousLabel)}
        title={t(previousLabel)}
        onClick={() => onValueChange(shiftPeriod(value, -1))}
        className={step}
      >
        <ChevronLeft aria-hidden className="size-4" />
      </button>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          className={triggerStyles(
            size,
            'min-w-44 justify-center max-md:min-w-0 max-md:flex-1 max-md:border-0 max-md:bg-transparent max-md:font-semibold',
          )}
        >
          <CalendarDays aria-hidden className="size-4 shrink-0 text-ink-muted max-md:hidden" />
          <span className="truncate font-medium">{periodLabel(value)}</span>
        </Popover.Trigger>
        <Popover.Portal container={container}>
          <Popover.Content sideOffset={4} collisionPadding={8} className={floatingStyles}>
            <PeriodChooser
              value={value}
              onPreview={onValueChange}
              onSelect={(period) => {
                onValueChange(period);
                setOpen(false);
              }}
            />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <button
        type="button"
        aria-label={t(nextLabel)}
        title={t(nextLabel)}
        onClick={() => onValueChange(shiftPeriod(value, 1))}
        className={step}
      >
        <ChevronRight aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/* --------------------------------------------- Switch ------------------------------------- */

/** An on/off setting that applies at once (no save button), as role="switch". */
export function Switch({
  checked,
  onCheckedChange,
  label,
  id,
  disabled,
}: {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string | undefined;
  id?: string | undefined;
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cx(
        'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full border transition-colors',
        checked ? 'border-brand bg-brand' : 'border-line-strong bg-surface-sunken',
        'disabled:cursor-not-allowed disabled:opacity-60',
        focusRing,
      )}
    >
      <span
        aria-hidden
        className={cx(
          'size-4 rounded-full shadow-sm transition-transform',
          checked ? 'translate-x-[19px] bg-on-brand' : 'translate-x-[3px] bg-ink-muted',
        )}
      />
    </button>
  );
}

/* --------------------------------------------- File drop ---------------------------------- */

/** Choose or drop one file; the native input stays hidden so the copy is ours (pt-BR). */
export function FileDrop({
  label,
  hint,
  accept,
  file,
  onFileChange,
}: {
  label: string;
  hint?: string | undefined;
  accept?: string | undefined;
  file: File | null;
  onFileChange: (file: File | null) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const size = file
    ? `${Math.max(1, Math.round(file.size / 1024)).toLocaleString('pt-BR')} KB`
    : '';
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-body-strong text-ink">{label}</span>
      <input
        ref={input}
        id={id}
        type="file"
        accept={accept}
        className="sr-only"
        onChange={(event) => onFileChange(event.target.files?.[0] ?? null)}
      />
      {file ? (
        <div className="flex items-center gap-3 rounded-sm border border-line-strong bg-surface-raised px-3 py-2.5">
          <FileText aria-hidden className="size-5 shrink-0 text-brand" strokeWidth={1.75} />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-strong">{file.name}</span>
            <span className="text-caption text-ink-muted normal-case">{size}</span>
          </span>
          <button
            type="button"
            aria-label={t('picker.removeFile')}
            title={t('picker.removeFile')}
            onClick={() => {
              onFileChange(null);
              if (input.current) input.current.value = '';
            }}
            className={cx(
              'inline-flex size-8 items-center justify-center rounded-sm text-ink-muted hover:bg-surface-sunken hover:text-ink',
              focusRing,
            )}
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      ) : (
        <label
          htmlFor={id}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            onFileChange(event.dataTransfer.files[0] ?? null);
          }}
          className={cx(
            'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-md border border-dashed px-4 py-8 text-center transition-colors',
            dragging
              ? 'border-brand bg-brand-soft'
              : 'border-line-strong bg-surface-sunken/50 hover:border-ink-muted',
            'has-[:focus-visible]:shadow-focus-ring',
          )}
        >
          <span
            aria-hidden
            className="flex size-10 items-center justify-center rounded-full bg-surface-raised text-ink-muted"
          >
            <Upload className="size-5" strokeWidth={1.75} />
          </span>
          <span>
            <span className="font-medium text-brand">{t('picker.chooseFile')}</span>{' '}
            <span className="text-ink-muted">{t('picker.dropHere')}</span>
          </span>
          {hint ? <span className="text-caption text-ink-muted normal-case">{hint}</span> : null}
        </label>
      )}
    </div>
  );
}
