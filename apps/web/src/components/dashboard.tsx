import {
  accountsQueryOptions,
  categoriesQueryOptions,
  summaryQueryOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import type { MonthSummary } from '@facilitu/contracts';
import { type Period, periodRange, periodToSearch } from '@facilitu/domain';
import { formatDateRange, formatMoney, formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, Scale } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { useCategoryName } from '../lib/category-name';
import { cx, focusRing } from '../lib/cx';
import { useHideValues } from '../lib/hide-values-context';
import { BarList, type BarListItem, ChartFrame, ColumnChart, ColumnTable } from './charts';
import { Amount } from './money';
import { StatTile } from './stat-tile';
import { Card, Loading } from './ui';

/** At most this many categories by name; the rest fold into "Outros". */
const TOP_CATEGORIES = 6;

function useDelta() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  return (cents: number, previous: number, previousPeriod: { from: string; to: string }) => {
    const delta = cents - previous;
    if (delta === 0) return undefined;
    return t('dashboard.vsPrevious', {
      amount: formatMoney(delta, { sign: 'always', hidden }),
      month: formatDateRange(previousPeriod.from, previousPeriod.to),
    });
  };
}

/**
 * Period dashboard (Phase 7): totals against the span before, the monthly trend, and spending by
 * category, person and card. A month is the default; a year or any range of days works too.
 */
export function MonthDashboard({ period, aside }: { period: Period; aside?: ReactNode }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const summary = useQuery(summaryQueryOptions(apiClient, periodRange(period)));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const delta = useDelta();
  const search = periodToSearch(period);
  const monthly = period.kind === 'month';

  if (summary.isPending) return <Loading />;
  if (!summary.data) return null;
  const data: MonthSummary = summary.data;

  const series = [
    { key: 'in', label: t('dashboard.income'), markClass: 'bg-cat-1' },
    { key: 'out', label: t('dashboard.spending'), markClass: 'bg-cat-2' },
  ];
  // Longer than a year, the axis names only each January's year; tooltip and table keep months.
  const long = data.trend.length > 12;
  const trend = data.trend.map((point) => ({
    key: point.month,
    label: long ? formatMonth(point.month, 'short') : formatMonth(point.month, 'short').slice(0, 3),
    ...(long ? { axisLabel: point.month.endsWith('-01') ? point.month.slice(0, 4) : '' } : {}),
    values: { in: point.inCents, out: point.outCents },
  }));

  const top = data.byCategory.slice(0, TOP_CATEGORIES);
  const rest = data.byCategory
    .slice(TOP_CATEGORIES)
    .reduce((sum, entry) => sum + entry.outCents, 0);
  const categoryItems: BarListItem[] = top.map((entry) => {
    const category = categories.data?.find((candidate) => candidate.id === entry.categoryId);
    return {
      key: entry.categoryId ?? 'none',
      label: (
        <Link
          to="/transactions"
          search={{ ...search, categoryId: entry.categoryId ?? 'none' }}
          className={cx('rounded-sm hover:underline', focusRing)}
        >
          {categoryName(category)}
        </Link>
      ),
      value: entry.outCents,
      markClass: 'bg-brand',
    };
  });
  if (rest > 0) {
    categoryItems.push({
      key: 'other',
      label: t('charts.other'),
      value: rest,
      markClass: 'bg-line-strong',
    });
  }
  const members = workspace.data?.members ?? [];
  const people = data.byPerson.map((entry) => {
    const index = members.findIndex((member) => member.userId === entry.userId);
    return {
      key: entry.userId,
      label: members[index]?.name ?? '—',
      value: entry.outCents,
      markClass: 'bg-brand',
    };
  });
  const cards = data.byCard.map((entry) => ({
    key: entry.accountId,
    label: accounts.data?.find((account) => account.id === entry.accountId)?.name ?? '—',
    value: entry.outCents,
    markClass: 'bg-brand',
  }));

  return (
    <>
      <dl className="grid gap-3 sm:grid-cols-3">
        <StatTile
          icon={ArrowDownLeft}
          tone="positive"
          label={t('dashboard.income')}
          value={<Amount cents={data.inCents} size="heading" />}
          detail={delta(data.inCents, data.previous.inCents, data.previousPeriod)}
        />
        <StatTile
          icon={ArrowUpRight}
          tone="neutral"
          label={t('dashboard.spending')}
          value={<Amount cents={data.outCents} size="heading" />}
          detail={delta(data.outCents, data.previous.outCents, data.previousPeriod)}
        />
        <StatTile
          icon={Scale}
          tone="brand"
          label={t(monthly ? 'dashboard.net' : 'dashboard.netPeriod')}
          value={<Amount cents={data.inCents - data.outCents} signed size="heading" />}
        />
      </dl>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <ChartFrame
            title={t('dashboard.trendTitle', { count: data.trend.length })}
            table={<ColumnTable data={trend} series={series} firstColumn={t('charts.month')} />}
          >
            <ColumnChart
              data={trend}
              series={series}
              label={t('dashboard.trendTitle', { count: data.trend.length })}
              height={264}
            />
          </ChartFrame>
        </Card>
        {/* Phones: the balances right under the month's figures, as in the Android app. */}
        <div className="max-md:-order-1">{aside}</div>
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-heading">{t('dashboard.byCategory')}</h2>
            <Link
              to="/report"
              search={search}
              className={cx('rounded-sm text-link hover:underline', focusRing)}
            >
              {t(monthly ? 'dashboard.seeReport' : 'dashboard.seeReportPeriod')}
            </Link>
          </div>
          {categoryItems.length > 0 ? (
            <BarList items={categoryItems} total={data.outCents} />
          ) : (
            <p className="text-ink-muted">
              {t(monthly ? 'dashboard.noSpending' : 'dashboard.noSpendingPeriod')}
            </p>
          )}
        </Card>
        <div className="flex flex-col gap-6">
          {people.length > 1 ? (
            <Card className="flex flex-col gap-3">
              <h2 className="text-heading">{t('dashboard.byPerson')}</h2>
              <BarList items={people} />
            </Card>
          ) : null}
          {cards.length > 0 ? (
            <Card className="flex flex-col gap-3">
              <h2 className="text-heading">{t('dashboard.byCard')}</h2>
              <BarList items={cards} />
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
