import {
  addMonths,
  isValidRange,
  MAX_PERIOD_YEARS,
  monthsPeriod,
  normalizePeriod,
  type Period,
  periodMonth,
  periodRange,
  shiftPeriod,
  thisMonth,
  todayIn,
  wholeMonths,
  wholeYears,
  yearsPeriod,
} from '@facilitu/domain';
import { formatDate, formatDateRange, formatMonth } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useT } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { Col, IconButton, Row, SegmentedControl, Sheet, Text } from './ui';

type PeriodTab = 'days' | 'months' | 'years';

const tabKey = { days: 'Days', months: 'Months', years: 'Years' } as const;

function periodTab(period: Period): PeriodTab {
  if (period.kind === 'month') return 'months';
  if (period.kind === 'year') return 'years';
  if (wholeYears(period) !== null) return 'years';
  return wholeMonths(period) === null ? 'days' : 'months';
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "Novembro de 2026", "2026", "Set – nov 2026", "04 nov – 15 nov 2026". */
function periodLabel(period: Period): string {
  const { from, to } = periodRange(period);
  return capitalize(formatDateRange(from, to));
}

const pad = (value: number) => String(value).padStart(2, '0');

/** One cell of the month, year and day grids. */
function Cell({
  label,
  accessibilityLabel,
  active,
  inside = false,
  current = false,
  columns,
  onPress,
  disabled = false,
}: {
  label: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  active: boolean;
  inside?: boolean;
  current?: boolean;
  columns: number;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ width: `${100 / columns}%`, padding: 2 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        accessibilityState={{ selected: active, disabled }}
        disabled={disabled}
        onPress={onPress}
        style={{
          opacity: disabled ? 0.35 : 1,
          minHeight: 40,
          borderRadius: radius.sm,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: active ? colors.brand : inside ? colors.brandSoft : 'transparent',
          borderWidth: current && !active ? 1 : 0,
          borderColor: colors.brand,
        }}
      >
        <Text
          variant={active ? 'bodyStrong' : 'body'}
          color={active ? 'onBrand' : 'ink'}
          tabular
          style={{ textTransform: 'capitalize' }}
        >
          {label}
        </Text>
      </Pressable>
    </View>
  );
}

function GridHeader({
  title,
  previous,
  next,
  onPrevious,
  onNext,
}: {
  title: string;
  previous: string;
  next: string;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <Row justify="space-between">
      <IconButton icon={ChevronLeft} label={previous} onPress={onPrevious} />
      <Text variant="bodyStrong" tabular>
        {title}
      </Text>
      <IconButton icon={ChevronRight} label={next} onPress={onNext} />
    </Row>
  );
}

function Grid({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>{children}</View>;
}

function MonthGrid({
  initial,
  selected,
  range,
  onSelect,
  isDisabled,
}: {
  initial: string;
  selected: string | null;
  range?: { first: string; last: string } | undefined;
  onSelect: (month: string) => void;
  isDisabled?: ((month: string) => boolean) | undefined;
}) {
  const t = useT();
  const [year, setYear] = useState(Number(initial.slice(0, 4)));
  const current = thisMonth();
  return (
    <Col gap={space[1]}>
      <GridHeader
        title={String(year)}
        previous={t('picker.previousYear')}
        next={t('picker.nextYear')}
        onPrevious={() => setYear(year - 1)}
        onNext={() => setYear(year + 1)}
      />
      <Grid>
        {Array.from({ length: 12 }, (_, index) => {
          const month = `${String(year)}-${pad(index + 1)}`;
          const active = range ? month === range.first || month === range.last : month === selected;
          return (
            <Cell
              key={month}
              columns={3}
              label={formatMonth(month, 'short').split(' ')[0] ?? month}
              accessibilityLabel={formatMonth(month, 'long')}
              active={active}
              inside={Boolean(range && month > range.first && month < range.last)}
              current={month === current}
              disabled={isDisabled?.(month) ?? false}
              onPress={() => onSelect(month)}
            />
          );
        })}
      </Grid>
    </Col>
  );
}

function YearGrid({
  range,
  onSelect,
  isDisabled,
}: {
  range: { first: number; last: number } | undefined;
  onSelect: (year: number) => void;
  isDisabled?: ((year: number) => boolean) | undefined;
}) {
  const t = useT();
  const current = Number(thisMonth().slice(0, 4));
  const [last, setLast] = useState(Math.max(range?.last ?? current, current));
  const years = Array.from({ length: 12 }, (_, index) => last - 11 + index);
  return (
    <Col gap={space[1]}>
      <GridHeader
        title={`${String(years[0])} – ${String(years.at(-1))}`}
        previous={t('picker.previousYears')}
        next={t('picker.nextYears')}
        onPrevious={() => setLast(last - 12)}
        onNext={() => setLast(last + 12)}
      />
      <Grid>
        {years.map((year) => (
          <Cell
            key={year}
            columns={3}
            label={String(year)}
            active={Boolean(range && (year === range.first || year === range.last))}
            inside={Boolean(range && year > range.first && year < range.last)}
            current={year === current}
            disabled={isDisabled?.(year) ?? false}
            onPress={() => onSelect(year)}
          />
        ))}
      </Grid>
    </Col>
  );
}

/** Sunday-first weekday initials in pt-BR: D S T Q Q S S. */
function weekdayInitials(): string[] {
  const format = new Intl.DateTimeFormat('pt-BR', { weekday: 'narrow', timeZone: 'UTC' });
  // 2026-11-01 is a Sunday.
  return Array.from({ length: 7 }, (_, index) =>
    format.format(new Date(Date.UTC(2026, 10, 1 + index))).toUpperCase(),
  );
}

function DayGrid({
  initial,
  range,
  onSelect,
  isDisabled,
}: {
  initial: string;
  range: { from: string; to: string };
  onSelect: (date: string) => void;
  isDisabled?: ((date: string) => boolean) | undefined;
}) {
  const t = useT();
  const [month, setMonth] = useState(initial.slice(0, 7));
  const today = todayIn();
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const first = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return (
    <Col gap={space[1]}>
      <GridHeader
        title={capitalize(formatMonth(month, 'long'))}
        previous={t('picker.previousMonth')}
        next={t('picker.nextMonth')}
        onPrevious={() => setMonth(addMonths(month, -1))}
        onNext={() => setMonth(addMonths(month, 1))}
      />
      <Grid>
        {weekdayInitials().map((day, index) => (
          <View key={index} style={{ width: `${100 / 7}%`, alignItems: 'center' }}>
            <Text variant="caption" color="inkMuted">
              {day}
            </Text>
          </View>
        ))}
        {Array.from({ length: first }, (_, index) => (
          <View key={`blank-${String(index)}`} style={{ width: `${100 / 7}%` }} />
        ))}
        {Array.from({ length: days }, (_, index) => {
          const date = `${month}-${pad(index + 1)}`;
          return (
            <Cell
              key={date}
              columns={7}
              label={String(index + 1)}
              accessibilityLabel={formatDate(date, 'sentence')}
              active={date === range.from || date === range.to}
              inside={date > range.from && date < range.to}
              current={date === today}
              disabled={isDisabled?.(date) ?? false}
              onPress={() => onSelect(date)}
            />
          );
        })}
      </Grid>
    </Col>
  );
}

function Shortcut({ label, onPress }: { label: string; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        minHeight: 36,
        paddingHorizontal: space[3],
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: colors.lineStrong,
        justifyContent: 'center',
      }}
    >
      <Text variant="caption">{label}</Text>
    </Pressable>
  );
}

/**
 * The sheet body: days, months or years. The first tap applies that one day, month or year and
 * keeps the sheet open; a second tap stretches it into a period and closes.
 */
function PeriodChooser({
  value,
  onPreview,
  onSelect,
}: {
  value: Period;
  /** A choice that may still grow into a period: applied, the sheet stays open. */
  onPreview: (period: Period) => void;
  onSelect: (period: Period) => void;
}) {
  const t = useT();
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
    <Col gap={space[3]}>
      <SegmentedControl
        label={t('picker.periodKind')}
        value={tab}
        onChange={(next) => {
          setStart(null);
          setTab(next);
        }}
        options={[
          { value: 'days', label: t('picker.periodKinds.days') },
          { value: 'months', label: t('picker.periodKinds.months') },
          { value: 'years', label: t('picker.periodKinds.years') },
        ]}
      />
      <Text variant="caption" color="inkMuted">
        {t(start ? `picker.extend${tabKey[tab]}` : `picker.pick${tabKey[tab]}`)}{' '}
        {t('picker.maxPeriod', { years: MAX_PERIOD_YEARS })}
      </Text>
      {tab === 'days' ? (
        <DayGrid
          initial={range.from}
          range={shown ? range : { from: '', to: '' }}
          isDisabled={(date) => tooLong(date, daySpan(date))}
          onSelect={(date) => pick(date, { kind: 'range', from: date, to: date }, daySpan(date))}
        />
      ) : null}
      {tab === 'months' ? (
        <>
          <MonthGrid
            initial={periodMonth(value)}
            selected={null}
            range={
              shown
                ? { first: range.from.slice(0, 7), last: range.to.slice(0, 7) }
                : { first: '', last: '' }
            }
            isDisabled={(month) => tooLong(month, monthSpan(month))}
            onSelect={(month) => pick(month, { kind: 'month', month }, monthSpan(month))}
          />
          <Row wrap gap={space[2]}>
            {[3, 6, 12].map((count) => (
              <Shortcut
                key={count}
                label={t('picker.lastMonths', { count })}
                onPress={() => onSelect(lastMonths(count))}
              />
            ))}
          </Row>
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
    </Col>
  );
}

/**
 * Replaces the web's period picker: arrows step one period back or forward (a month, a year,
 * or a span of the same size); the label opens a sheet with days, months and years, where one
 * tap picks one and a second tap stretches it into a period.
 */
export function PeriodStepper({
  value,
  onChange,
}: {
  value: Period;
  onChange: (period: Period) => void;
}) {
  const t = useT();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const stepLabels = {
    month: ['picker.previousMonth', 'picker.nextMonth'],
    year: ['picker.previousYear', 'picker.nextYear'],
    range: ['picker.previousPeriod', 'picker.nextPeriod'],
  } as const;
  const [previousLabel, nextLabel] = stepLabels[value.kind];
  const label = periodLabel(value);
  return (
    <>
      <Row gap={space[1]} justify="space-between">
        <IconButton
          icon={ChevronLeft}
          label={t(previousLabel)}
          onPress={() => onChange(shiftPeriod(value, -1))}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t('picker.period')}: ${label}`}
          onPress={() => setOpen(true)}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: space[2],
            minHeight: 40,
            paddingHorizontal: space[2],
          }}
        >
          <CalendarDays size={16} color={colors.inkMuted} />
          <Text variant="bodyStrong">{label}</Text>
        </Pressable>
        <IconButton
          icon={ChevronRight}
          label={t(nextLabel)}
          onPress={() => onChange(shiftPeriod(value, 1))}
        />
      </Row>
      <Sheet title={t('picker.period')} open={open} onClose={() => setOpen(false)}>
        {open ? (
          <PeriodChooser
            value={value}
            onPreview={onChange}
            onSelect={(period) => {
              onChange(period);
              setOpen(false);
            }}
          />
        ) : null}
      </Sheet>
    </>
  );
}
