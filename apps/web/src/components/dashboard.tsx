import {
  accountsQueryOptions,
  categoriesQueryOptions,
  summaryQueryOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import type { MonthSummary } from '@facilitu/contracts';
import { addMonths } from '@facilitu/domain';
import { formatMoney, formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { useCategoryName } from '../lib/category-name';
import { cx, focusRing } from '../lib/cx';
import { useHideValues } from '../lib/hide-values-context';
import { BarList, type BarListItem, ChartFrame, ColumnChart, ColumnTable } from './charts';
import { Amount } from './money';
import { Card, Loading } from './ui';

/** At most this many categories by name; the rest fold into "Outros". */
const TOP_CATEGORIES = 6;

function Tile({
  label,
  cents,
  previous,
  previousMonth,
  signed = false,
}: {
  label: string;
  cents: number;
  previous?: number;
  previousMonth: string;
  signed?: boolean;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const delta = previous === undefined ? null : cents - previous;
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption text-ink-muted uppercase">{label}</span>
      <Amount cents={cents} signed={signed} />
      {delta !== null && delta !== 0 ? (
        <span className="text-caption text-ink-muted normal-case">
          {t('dashboard.vsPrevious', {
            amount: formatMoney(delta, { sign: 'always', hidden }),
            month: formatMonth(previousMonth, 'long'),
          })}
        </span>
      ) : null}
    </div>
  );
}

/** Month dashboard (Phase 7): totals, 12-month trend, and spending by category, person, card. */
export function MonthDashboard({ month }: { month: string }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const summary = useQuery(summaryQueryOptions(apiClient, month));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const categoryName = useCategoryName();

  if (summary.isPending) return <Loading />;
  if (!summary.data) return null;
  const data: MonthSummary = summary.data;
  const previousMonth = addMonths(month, -1);

  const series = [
    { key: 'in', label: t('dashboard.income'), markClass: 'bg-cat-1' },
    { key: 'out', label: t('dashboard.spending'), markClass: 'bg-cat-2' },
  ];
  const trend = data.trend.map((point) => ({
    key: point.month,
    label: formatMonth(point.month, 'short').slice(0, 3),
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
          search={{ month, categoryId: entry.categoryId ?? 'none' }}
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
      <Card className="grid gap-4 sm:grid-cols-3">
        <Tile
          label={t('dashboard.income')}
          cents={data.inCents}
          previous={data.previous.inCents}
          previousMonth={previousMonth}
        />
        <Tile
          label={t('dashboard.spending')}
          cents={data.outCents}
          previous={data.previous.outCents}
          previousMonth={previousMonth}
        />
        <Tile
          label={t('dashboard.net')}
          cents={data.inCents - data.outCents}
          previousMonth={previousMonth}
          signed
        />
      </Card>
      <Card>
        <ChartFrame
          title={t('dashboard.trendTitle')}
          table={<ColumnTable data={trend} series={series} firstColumn={t('charts.month')} />}
        >
          <ColumnChart data={trend} series={series} label={t('dashboard.trendTitle')} />
        </ChartFrame>
      </Card>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('dashboard.byCategory')}</h2>
          {categoryItems.length > 0 ? (
            <BarList items={categoryItems} total={data.outCents} />
          ) : (
            <p className="text-ink-muted">{t('dashboard.noSpending')}</p>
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
      <Link
        to="/report"
        search={{ month }}
        className={cx('self-start rounded-sm text-link underline underline-offset-4', focusRing)}
      >
        {t('dashboard.seeReport')}
      </Link>
    </>
  );
}
