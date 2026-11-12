import { formatMoney, MINUS_SIGN } from '@facilitu/i18n';
import { type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cx, focusRing } from '../lib/cx';
import { useHideValues } from '../lib/hide-values-context';

/**
 * Small chart kit (docs/design-system.md, dataviz rules): thin columns with a 4px rounded data
 * end on one baseline, hairline gridlines, a tooltip on hover and keyboard focus, and a table
 * twin for every chart. Text always wears text tokens; only marks carry series colors.
 */

export interface Series {
  key: string;
  label: string;
  /** Tailwind background class of the series mark, e.g. `bg-cat-1`. */
  markClass: string;
}

export interface ColumnDatum {
  key: string;
  /** Tooltip and table label. */
  label: string;
  /** Shorter text under the column when the axis is crowded; `label` by default. */
  axisLabel?: string;
  /** Values per series key, in cents, never negative. */
  values: Record<string, number>;
}

function niceMax(value: number): number {
  if (value <= 0) return 100;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) {
    if (step * magnitude >= value) return step * magnitude;
  }
  return 10 * magnitude;
}

function compactMoney(cents: number, hidden: boolean): string {
  if (hidden) return formatMoney(cents, { hidden: true });
  if (cents < 0) return `${MINUS_SIGN}${compactMoney(-cents, false)}`;
  const reais = cents / 100;
  if (reais >= 1000) {
    return `R$ ${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(reais / 1000)} mil`;
  }
  return `R$ ${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(reais)}`;
}

/** Legend for two or more series: a swatch shaped like the mark, then the name. */
export function Legend({ series }: { series: readonly Series[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-4 text-caption text-ink-muted normal-case">
      {series.map((entry) => (
        <li key={entry.key} className="flex items-center gap-1.5">
          <span aria-hidden className={cx('size-2.5 rounded-xs', entry.markClass)} />
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

/** Chart card body with the chart / table toggle. */
export function ChartFrame({
  title,
  description,
  table,
  children,
  actions,
}: {
  title: string;
  description?: string | undefined;
  table: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [asTable, setAsTable] = useState(false);
  return (
    <figure className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <figcaption className="flex flex-col gap-0.5">
          <span className="text-heading text-ink">{title}</span>
          {description ? <span className="text-ink-muted">{description}</span> : null}
        </figcaption>
        <div className="flex items-center gap-2">
          {actions}
          <button
            type="button"
            className={cx(
              'rounded-sm text-caption text-link underline underline-offset-4',
              focusRing,
            )}
            onClick={() => setAsTable((value) => !value)}
          >
            {asTable ? t('charts.showChart') : t('charts.showTable')}
          </button>
        </div>
      </div>
      {asTable ? table : children}
    </figure>
  );
}

/** Columns over time (or any ordered category), one or two series side by side. */
export function ColumnChart({
  data,
  series,
  height = 160,
  label,
}: {
  data: readonly ColumnDatum[];
  series: readonly Series[];
  height?: number;
  /** Accessible name of the plot. */
  label: string;
}) {
  const { hidden } = useHideValues();
  const tooltipId = useId();
  const [active, setActive] = useState<string | null>(null);
  const max = niceMax(
    Math.max(0, ...data.flatMap((datum) => series.map((entry) => datum.values[entry.key] ?? 0))),
  );
  const ticks = [max, max / 2, 0];
  const activeDatum = data.find((datum) => datum.key === active);

  return (
    <div className="flex flex-col gap-2">
      <Legend series={series} />
      <div className="relative flex gap-2" role="group" aria-label={label}>
        <div
          aria-hidden
          className="flex shrink-0 flex-col justify-between text-right text-caption text-ink-muted normal-case tabular-nums"
          style={{ height }}
        >
          {ticks.map((tick) => (
            <span key={tick} className="-translate-y-1/2 first:translate-y-0 last:translate-y-0">
              {compactMoney(tick, hidden)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          <div
            aria-hidden
            className="absolute inset-x-0 top-0 flex flex-col justify-between"
            style={{ height }}
          >
            {ticks.map((tick) => (
              <span key={tick} className="h-px w-full bg-line" />
            ))}
          </div>
          <div className="relative flex items-end justify-around gap-1" style={{ height }}>
            {data.map((datum) => (
              <button
                key={datum.key}
                type="button"
                aria-describedby={active === datum.key ? tooltipId : undefined}
                aria-label={`${datum.label}: ${series
                  .map(
                    (entry) =>
                      `${series.length > 1 ? `${entry.label} ` : ''}${formatMoney(datum.values[entry.key] ?? 0, { hidden })}`,
                  )
                  .join(', ')}`}
                onPointerEnter={() => setActive(datum.key)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(datum.key)}
                onBlur={() => setActive(null)}
                className={cx(
                  'flex h-full flex-1 items-end justify-center gap-0.5 rounded-sm px-0.5 hover:bg-surface-sunken/60',
                  focusRing,
                )}
              >
                {series.map((entry) => {
                  const value = datum.values[entry.key] ?? 0;
                  return (
                    <span
                      key={entry.key}
                      aria-hidden
                      className={cx('w-full max-w-6 rounded-t-[4px]', entry.markClass)}
                      style={{
                        height: `${String(Math.max(value > 0 ? 2 : 0, (value / max) * 100))}%`,
                      }}
                    />
                  );
                })}
              </button>
            ))}
          </div>
          <div aria-hidden className="mt-1 flex justify-around gap-1">
            {data.map((datum) => (
              <span
                key={datum.key}
                className={cx(
                  'flex-1 text-caption text-ink-muted normal-case',
                  // A sparse axis (a year per January) spills into the empty slots beside it.
                  datum.axisLabel === undefined
                    ? 'truncate text-center'
                    : 'w-0 overflow-visible text-left whitespace-nowrap',
                )}
              >
                {datum.axisLabel ?? datum.label}
              </span>
            ))}
          </div>
          {activeDatum ? (
            <div
              id={tooltipId}
              role="tooltip"
              className="pointer-events-none absolute top-0 left-1/2 z-10 -translate-x-1/2 rounded-md border border-line bg-surface-raised px-3 py-2 shadow-md"
            >
              <p className="text-caption text-ink-muted normal-case">{activeDatum.label}</p>
              {series.map((entry) => (
                <p key={entry.key} className="flex items-center gap-2">
                  {series.length > 1 ? (
                    <span aria-hidden className={cx('h-0.5 w-3 rounded-full', entry.markClass)} />
                  ) : null}
                  <span className="text-body-strong tabular-nums">
                    {formatMoney(activeDatum.values[entry.key] ?? 0, { hidden })}
                  </span>
                  {series.length > 1 ? (
                    <span className="text-caption text-ink-muted normal-case">{entry.label}</span>
                  ) : null}
                </p>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The table twin of a column chart. */
export function ColumnTable({
  data,
  series,
  firstColumn,
}: {
  data: readonly ColumnDatum[];
  series: readonly Series[];
  firstColumn: string;
}) {
  const { hidden } = useHideValues();
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left">
        <thead className="bg-surface-sunken text-caption text-ink-muted uppercase">
          <tr>
            <th className="px-3 py-2 font-medium">{firstColumn}</th>
            {series.map((entry) => (
              <th key={entry.key} className="px-3 py-2 text-right font-medium">
                {entry.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {data.map((datum) => (
            <tr key={datum.key}>
              <td className="px-3 py-2">{datum.label}</td>
              {series.map((entry) => (
                <td key={entry.key} className="px-3 py-2 text-right tabular-nums">
                  {formatMoney(datum.values[entry.key] ?? 0, { hidden })}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface BarListItem {
  key: string;
  label: ReactNode;
  /** Cents, positive. */
  value: number;
  markClass: string;
  /** Optional link or action wrapping the row. */
  href?: string | undefined;
}

/**
 * Ranked horizontal bars (part of a whole): label, thin bar, value at the tip. Rows carry their
 * own labels, so one hue is enough; a hue per row would repeat once there are more than six.
 */
export function BarList({ items, total }: { items: readonly BarListItem[]; total?: number }) {
  const { hidden } = useHideValues();
  const max = Math.max(1, ...items.map((item) => item.value));
  const sum = total ?? items.reduce((acc, item) => acc + item.value, 0);
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item.key} className="flex flex-col gap-1">
          <div className="flex items-baseline justify-between gap-3">
            <span className="min-w-0 truncate">{item.label}</span>
            <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
              <span className="text-body-strong">{formatMoney(item.value, { hidden })}</span>
              {sum > 0 ? (
                <span className="text-caption text-ink-muted">
                  {new Intl.NumberFormat('pt-BR', { style: 'percent' }).format(item.value / sum)}
                </span>
              ) : null}
            </span>
          </div>
          <span aria-hidden className="h-2 w-full rounded-full bg-surface-sunken">
            <span
              className={cx('block h-2 rounded-full', item.markClass)}
              style={{ width: `${String(Math.max(1, (item.value / max) * 100))}%` }}
            />
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Progress against a limit (budgets, goals). The fill carries the state: brand under 80%,
 * warning from 80%, danger past 100%; the label always says it in words too.
 */
export function Meter({
  value,
  max,
  label,
  tone,
}: {
  value: number;
  max: number;
  label: string;
  tone?: 'brand' | 'warning' | 'danger' | 'positive';
}) {
  const ratio = max > 0 ? value / max : 0;
  const state = tone ?? (ratio > 1 ? 'danger' : ratio >= 0.8 ? 'warning' : 'brand');
  const fill = {
    brand: 'bg-brand',
    warning: 'bg-warning',
    danger: 'bg-danger',
    positive: 'bg-positive',
  }[state];
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.max(max, 1)}
      aria-valuenow={Math.min(value, Math.max(max, 1))}
      className="block h-2 w-full rounded-full bg-surface-sunken"
    >
      <span
        className={cx('block h-2 rounded-full', fill)}
        style={{ width: `${String(Math.min(100, Math.max(ratio > 0 ? 2 : 0, ratio * 100)))}%` }}
      />
    </span>
  );
}

export interface LinePoint {
  key: string;
  /** Axis and tooltip label. */
  label: string;
  /** Cents; may be negative. */
  value: number;
}

function niceRange(values: readonly number[]): [number, number] {
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const span = niceMax(Math.max(max, -min));
  return [min < 0 ? -niceMax(-min) : 0, max > 0 ? niceMax(max) : min < 0 ? 0 : span];
}

/**
 * One series over time: a 2px line with a 10% wash, a zero line when values cross it, and a
 * crosshair that snaps to the nearest point (pointer, or arrow keys once focused).
 */
export function LineChart({
  points,
  label,
  height = 180,
  strokeClass = 'stroke-brand',
  fillClass = 'fill-brand/10',
  dotClass = 'bg-brand',
  tickEvery = 1,
}: {
  points: readonly LinePoint[];
  label: string;
  height?: number;
  strokeClass?: string;
  fillClass?: string;
  dotClass?: string;
  /** Show every n-th x label (daily series). */
  tickEvery?: number;
}) {
  const { hidden } = useHideValues();
  const [active, setActive] = useState<number | null>(null);
  const tooltipId = useId();
  const [low, high] = niceRange(points.map((point) => point.value));
  const span = high - low || 1;
  const width = 600;
  const x = (index: number) =>
    points.length <= 1 ? width / 2 : (index / (points.length - 1)) * width;
  const y = (value: number) => ((high - value) / span) * height;
  const path = points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`,
    )
    .join(' ');
  const area = `${path} L${x(points.length - 1).toFixed(1)},${y(Math.max(low, 0)).toFixed(1)} L${x(0).toFixed(1)},${y(Math.max(low, 0)).toFixed(1)} Z`;
  const ticks = low < 0 && high > 0 ? [high, 0, low] : [high, (high + low) / 2, low];
  const current = active === null ? null : points[active];

  function pick(event: { clientX: number; currentTarget: HTMLElement }) {
    const box = event.currentTarget.getBoundingClientRect();
    const ratio = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setActive(Math.round(ratio * (points.length - 1)));
  }

  return (
    <div className="flex gap-2">
      <div
        aria-hidden
        className="flex shrink-0 flex-col justify-between text-right text-caption text-ink-muted normal-case tabular-nums"
        style={{ height }}
      >
        {ticks.map((tick) => (
          <span key={tick}>{compactMoney(tick, hidden)}</span>
        ))}
      </div>
      <div className="relative min-w-0 flex-1">
        <div
          role="group"
          tabIndex={0}
          aria-label={label}
          aria-describedby={current ? tooltipId : undefined}
          className={cx('relative rounded-sm', focusRing)}
          style={{ height }}
          onPointerMove={pick}
          onPointerDown={pick}
          onPointerLeave={() => setActive(null)}
          onBlur={() => setActive(null)}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            const step = event.key === 'ArrowRight' ? 1 : -1;
            setActive((index) =>
              Math.min(
                points.length - 1,
                Math.max(0, (index ?? (step > 0 ? -1 : points.length)) + step),
              ),
            );
          }}
        >
          <svg
            aria-hidden
            viewBox={`0 0 ${String(width)} ${String(height)}`}
            preserveAspectRatio="none"
            className="absolute inset-0 h-full w-full overflow-visible"
          >
            {ticks.map((tick) => (
              <line
                key={tick}
                x1={0}
                x2={width}
                y1={y(tick)}
                y2={y(tick)}
                className={tick === 0 ? 'stroke-line-strong' : 'stroke-line'}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            <path d={area} className={fillClass} stroke="none" />
            <path
              d={path}
              fill="none"
              className={strokeClass}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>
          {current && active !== null ? (
            <>
              <span
                aria-hidden
                className="pointer-events-none absolute top-0 h-full w-px bg-line-strong"
                style={{ left: `${String((x(active) / width) * 100)}%` }}
              />
              <span
                aria-hidden
                className={cx(
                  'pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface-raised',
                  dotClass,
                )}
                style={{
                  left: `${String((x(active) / width) * 100)}%`,
                  top: `${String((y(current.value) / height) * 100)}%`,
                }}
              />
              <div
                id={tooltipId}
                role="tooltip"
                className="pointer-events-none absolute -top-2 z-10 -translate-x-1/2 -translate-y-full rounded-md border border-line bg-surface-raised px-3 py-2 whitespace-nowrap shadow-md"
                style={{
                  left: `${String(Math.min(85, Math.max(15, (x(active) / width) * 100)))}%`,
                }}
              >
                <p className="text-body-strong tabular-nums">
                  {formatMoney(current.value, { hidden })}
                </p>
                <p className="text-caption text-ink-muted normal-case">{current.label}</p>
              </div>
            </>
          ) : null}
        </div>
        <div aria-hidden className="mt-1 flex justify-between gap-1">
          {points
            .filter((_, index) => index % tickEvery === 0 || index === points.length - 1)
            .map((point) => (
              <span key={point.key} className="truncate text-caption text-ink-muted normal-case">
                {point.label}
              </span>
            ))}
        </div>
      </div>
    </div>
  );
}

/** Table twin of a line chart. */
export function LineTable({
  points,
  firstColumn,
  valueColumn,
}: {
  points: readonly LinePoint[];
  firstColumn: string;
  valueColumn: string;
}) {
  const { hidden } = useHideValues();
  return (
    <div className="max-h-80 overflow-auto">
      <table className="w-full text-left">
        <thead className="sticky top-0 bg-surface-sunken text-caption text-ink-muted uppercase">
          <tr>
            <th className="px-3 py-2 font-medium">{firstColumn}</th>
            <th className="px-3 py-2 text-right font-medium">{valueColumn}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {points.map((point) => (
            <tr key={point.key}>
              <td className="px-3 py-2">{point.label}</td>
              <td className="px-3 py-2 text-right tabular-nums">
                {formatMoney(point.value, { hidden })}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
