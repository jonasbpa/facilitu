import { formatMoney, MINUS_SIGN, numberFormat } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';

import { useHideValues } from '../lib/hide-values-context';
import { useT } from '../lib/i18n';
import { type ColorName, useTheme } from '../lib/theme';
import { Col, LinkText, Row, Text } from './ui';

/**
 * The web's chart kit on the phone (docs/design-system.md, dataviz rules): thin columns on one
 * baseline, hairline gridlines, a value on tap instead of a hover tooltip, and a table twin for
 * every chart. Text always wears text tokens; only marks carry series colors.
 */

export interface Series {
  key: string;
  label: string;
  color: ColorName;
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
    return `R$ ${numberFormat('pt-BR', { maximumFractionDigits: 1 }).format(reais / 1000)} mil`;
  }
  return `R$ ${numberFormat('pt-BR', { maximumFractionDigits: 0 }).format(reais)}`;
}

function Legend({ series }: { series: readonly Series[] }) {
  const { colors } = useTheme();
  if (series.length < 2) return null;
  return (
    <Row gap={space[4]} wrap>
      {series.map((entry) => (
        <Row key={entry.key} gap={6}>
          <View
            style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: colors[entry.color] }}
          />
          <Text variant="caption" color="inkMuted">
            {entry.label}
          </Text>
        </Row>
      ))}
    </Row>
  );
}

/** Chart card body with the chart / table toggle. */
export function ChartFrame({
  title,
  description,
  table,
  children,
}: {
  title: string;
  description?: string | undefined;
  table: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  const [asTable, setAsTable] = useState(false);
  return (
    <Col gap={space[3]}>
      <Col gap={2}>
        <Text variant="heading">{title}</Text>
        {description ? <Text color="inkMuted">{description}</Text> : null}
        <View style={{ alignSelf: 'flex-start' }}>
          <LinkText onPress={() => setAsTable((value) => !value)}>
            {asTable ? t('charts.showChart') : t('charts.showTable')}
          </LinkText>
        </View>
      </Col>
      {asTable ? table : children}
    </Col>
  );
}

/** Columns over time, one or two series side by side. Tap a column to read its values. */
export function ColumnChart({
  data,
  series,
  height = 150,
  label,
}: {
  data: readonly ColumnDatum[];
  series: readonly Series[];
  height?: number;
  label: string;
}) {
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const [active, setActive] = useState<string | null>(null);
  const max = niceMax(
    Math.max(0, ...data.flatMap((datum) => series.map((entry) => datum.values[entry.key] ?? 0))),
  );
  const activeDatum = data.find((datum) => datum.key === active);
  return (
    <Col gap={space[2]}>
      <Legend series={series} />
      <Text variant="caption" color="inkMuted" tabular>
        {activeDatum
          ? `${activeDatum.label}: ${series
              .map((entry) => formatMoney(activeDatum.values[entry.key] ?? 0, { hidden }))
              .join(' / ')}`
          : compactMoney(max, hidden)}
      </Text>
      <View
        accessibilityLabel={label}
        style={{
          height,
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: 2,
          borderBottomWidth: 1,
          borderTopWidth: 1,
          borderColor: colors.line,
        }}
      >
        {data.map((datum) => (
          <Pressable
            key={datum.key}
            accessibilityRole="button"
            accessibilityLabel={`${datum.label}: ${series
              .map(
                (entry) =>
                  `${series.length > 1 ? `${entry.label} ` : ''}${formatMoney(datum.values[entry.key] ?? 0, { hidden })}`,
              )
              .join(', ')}`}
            onPress={() => setActive((value) => (value === datum.key ? null : datum.key))}
            style={{
              flex: 1,
              height: '100%',
              flexDirection: 'row',
              alignItems: 'flex-end',
              justifyContent: 'center',
              gap: 1,
              backgroundColor: active === datum.key ? colors.surfaceSunken : 'transparent',
            }}
          >
            {series.map((entry) => {
              const value = datum.values[entry.key] ?? 0;
              return (
                <View
                  key={entry.key}
                  style={{
                    flex: 1,
                    maxWidth: 12,
                    height: `${String(Math.max(value > 0 ? 2 : 0, (value / max) * 100))}%`,
                    backgroundColor: colors[entry.color],
                    borderTopLeftRadius: 3,
                    borderTopRightRadius: 3,
                  }}
                />
              );
            })}
          </Pressable>
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 2 }}>
        {data.map((datum) =>
          datum.axisLabel === undefined ? (
            <Text
              key={datum.key}
              variant="caption"
              color="inkMuted"
              numberOfLines={1}
              style={{ flex: 1, textAlign: 'center', fontSize: 10 }}
            >
              {datum.label}
            </Text>
          ) : (
            // A sparse axis (a year per January) spills into the empty slots beside it.
            <View key={datum.key} style={{ flex: 1, height: 14 }}>
              <Text
                variant="caption"
                color="inkMuted"
                numberOfLines={1}
                style={{ position: 'absolute', left: 0, width: 40, fontSize: 10 }}
              >
                {datum.axisLabel}
              </Text>
            </View>
          ),
        )}
      </View>
    </Col>
  );
}

function TableRow({ cells, header = false }: { cells: readonly string[]; header?: boolean }) {
  const { colors } = useTheme();
  return (
    <Row
      gap={space[2]}
      style={{
        paddingHorizontal: space[2],
        paddingVertical: space[2],
        ...(header
          ? { backgroundColor: colors.surfaceSunken }
          : { borderBottomWidth: 1, borderBottomColor: colors.line }),
      }}
    >
      {cells.map((cell, index) => (
        <Text
          // Cells are positional and never reorder.
          key={index}
          variant={header ? 'caption' : 'body'}
          color={header ? 'inkMuted' : 'ink'}
          upper={header}
          tabular={index > 0}
          numberOfLines={1}
          style={{ flex: index === 0 ? 1 : 1.2, textAlign: index === 0 ? 'left' : 'right' }}
        >
          {cell}
        </Text>
      ))}
    </Row>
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
    <View>
      <TableRow header cells={[firstColumn, ...series.map((entry) => entry.label)]} />
      {data.map((datum) => (
        <TableRow
          key={datum.key}
          cells={[
            datum.label,
            ...series.map((entry) => formatMoney(datum.values[entry.key] ?? 0, { hidden })),
          ]}
        />
      ))}
    </View>
  );
}

export interface BarListItem {
  key: string;
  label: string;
  /** Cents, positive. */
  value: number;
  color: ColorName;
  onPress?: (() => void) | undefined;
}

/** Ranked horizontal bars (part of a whole): label, thin bar, value at the tip. */
export function BarList({ items, total }: { items: readonly BarListItem[]; total?: number }) {
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const max = Math.max(1, ...items.map((item) => item.value));
  const sum = total ?? items.reduce((acc, item) => acc + item.value, 0);
  return (
    <Col gap={space[3]}>
      {items.map((item) => (
        <Pressable
          key={item.key}
          disabled={!item.onPress}
          onPress={item.onPress}
          accessibilityRole={item.onPress ? 'button' : 'text'}
          style={{ gap: space[1] }}
        >
          <Row justify="space-between" gap={space[3]}>
            <Text numberOfLines={1} style={{ flexShrink: 1 }}>
              {item.label}
            </Text>
            <Row gap={space[2]}>
              <Text variant="bodyStrong" tabular>
                {formatMoney(item.value, { hidden })}
              </Text>
              {sum > 0 ? (
                <Text variant="caption" color="inkMuted" tabular>
                  {numberFormat('pt-BR', { style: 'percent' }).format(item.value / sum)}
                </Text>
              ) : null}
            </Row>
          </Row>
          <View
            style={{ height: 8, borderRadius: radius.full, backgroundColor: colors.surfaceSunken }}
          >
            <View
              style={{
                height: 8,
                borderRadius: radius.full,
                width: `${String(Math.max(1, (item.value / max) * 100))}%`,
                backgroundColor: colors[item.color],
              }}
            />
          </View>
        </Pressable>
      ))}
    </Col>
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
  const { colors } = useTheme();
  const ratio = max > 0 ? value / max : 0;
  const state = tone ?? (ratio > 1 ? 'danger' : ratio >= 0.8 ? 'warning' : 'brand');
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityValue={{
        min: 0,
        max: Math.max(max, 1),
        now: Math.min(value, Math.max(max, 1)),
      }}
      style={{ height: 8, borderRadius: radius.full, backgroundColor: colors.surfaceSunken }}
    >
      <View
        style={{
          height: 8,
          borderRadius: radius.full,
          backgroundColor: colors[state],
          width: `${String(Math.min(100, Math.max(ratio > 0 ? 2 : 0, ratio * 100)))}%`,
        }}
      />
    </View>
  );
}

export interface LinePoint {
  key: string;
  /** Axis and readout label. */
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
 * One series over time: a 2px line with a 10% wash and a zero line when values cross it. Drag a
 * finger over it to read a point.
 */
export function LineChart({
  points,
  label,
  height = 170,
  color = 'brand',
  tickEvery = 1,
}: {
  points: readonly LinePoint[];
  label: string;
  height?: number;
  color?: ColorName;
  /** Show every n-th x label (daily series). */
  tickEvery?: number;
}) {
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [low, high] = niceRange(points.map((point) => point.value));
  const span = high - low || 1;
  const x = (index: number) =>
    points.length <= 1 ? width / 2 : (index / (points.length - 1)) * width;
  const y = (value: number) => ((high - value) / span) * height;
  const path = points
    .map(
      (point, index) =>
        `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)},${y(point.value).toFixed(1)}`,
    )
    .join(' ');
  const base = y(Math.max(low, 0)).toFixed(1);
  const area = `${path} L${x(points.length - 1).toFixed(1)},${base} L${x(0).toFixed(1)},${base} Z`;
  const ticks = low < 0 && high > 0 ? [high, 0, low] : [high, (high + low) / 2, low];
  const current = active === null ? null : points[active];

  function pick(locationX: number) {
    if (width === 0) return;
    const ratio = Math.min(1, Math.max(0, locationX / width));
    setActive(Math.round(ratio * (points.length - 1)));
  }

  return (
    <Col gap={space[2]}>
      <Text variant="caption" color="inkMuted" tabular>
        {current
          ? `${current.label}: ${formatMoney(current.value, { hidden })}`
          : `${compactMoney(low, hidden)} a ${compactMoney(high, hidden)}`}
      </Text>
      <View
        accessibilityLabel={label}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderGrant={(event) => pick(event.nativeEvent.locationX)}
        onResponderMove={(event) => pick(event.nativeEvent.locationX)}
        onResponderRelease={() => setActive(null)}
        onResponderTerminate={() => setActive(null)}
        style={{ height }}
      >
        {width > 0 ? (
          <Svg width={width} height={height}>
            {ticks.map((tick) => (
              <Line
                key={tick}
                x1={0}
                x2={width}
                y1={y(tick)}
                y2={y(tick)}
                stroke={tick === 0 ? colors.lineStrong : colors.line}
                strokeWidth={1}
              />
            ))}
            <Path d={area} fill={colors[color]} fillOpacity={0.1} />
            <Path
              d={path}
              fill="none"
              stroke={colors[color]}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {active !== null ? (
              <Line
                x1={x(active)}
                x2={x(active)}
                y1={0}
                y2={height}
                stroke={colors.lineStrong}
                strokeWidth={1}
              />
            ) : null}
          </Svg>
        ) : null}
      </View>
      <Row justify="space-between" gap={space[1]}>
        {points
          .filter((_, index) => index % tickEvery === 0 || index === points.length - 1)
          .map((point) => (
            <Text key={point.key} variant="caption" color="inkMuted" numberOfLines={1}>
              {point.label}
            </Text>
          ))}
      </Row>
    </Col>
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
    <View>
      <TableRow header cells={[firstColumn, valueColumn]} />
      {points.map((point) => (
        <TableRow key={point.key} cells={[point.label, formatMoney(point.value, { hidden })]} />
      ))}
    </View>
  );
}
