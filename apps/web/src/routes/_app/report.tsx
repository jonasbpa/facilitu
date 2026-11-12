import { categoriesQueryOptions, reportQueryOptions } from '@facilitu/api-client';
import {
  addMonths,
  periodFromSearch,
  periodRange,
  periodToSearch,
  thisMonth,
} from '@facilitu/domain';
import { formatDateRange, formatMoney } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight, Scale } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Meter } from '../../components/charts';
import { StatTile, StatTiles } from '../../components/stat-tile';
import { Amount } from '../../components/money';
import { Card, Loading, Notice, PageHeader, PeriodPicker } from '../../components/ui';
import { useCategoryName } from '../../lib/category-name';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { useHideValues } from '../../lib/hide-values-context';
import { periodSearchSchema } from '../../lib/period-search';

export const Route = createFileRoute('/_app/report')({
  validateSearch: z.object(periodSearchSchema),
  component: ReportPage,
});

/** Last complete month by default: the one the email talks about. */
function defaultMonth(): string {
  return addMonths(thisMonth(), -1);
}

function ReportPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const period = periodFromSearch(search, defaultMonth());
  const periodSearch = periodToSearch(period);
  const monthly = period.kind === 'month';
  const report = useQuery(reportQueryOptions(apiClient, periodRange(period)));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const name = (id: string | null) =>
    categoryName(categories.data?.find((category) => category.id === id));

  const header = (
    <PageHeader
      title={t('report.title')}
      actions={
        <PeriodPicker
          size="md"
          label={t('picker.period')}
          value={period}
          onValueChange={(value) => void navigate({ search: periodToSearch(value) })}
        />
      }
    />
  );
  if (report.isPending) {
    return (
      <>
        {header}
        <Loading />
      </>
    );
  }
  if (report.isError) {
    return (
      <>
        {header}
        <Notice tone="danger">{errorMessage(t, report.error)}</Notice>
      </>
    );
  }
  const { summary, budgets, fees } = report.data;
  const previous = new Map(
    summary.previousByCategory.map((entry) => [entry.categoryId, entry.outCents]),
  );
  const ids = [
    ...new Set([
      ...summary.byCategory.map((entry) => entry.categoryId),
      ...summary.previousByCategory.map((entry) => entry.categoryId),
    ]),
  ];
  const current = new Map(summary.byCategory.map((entry) => [entry.categoryId, entry.outCents]));
  const rows = ids
    .map((id) => ({ id, now: current.get(id) ?? 0, before: previous.get(id) ?? 0 }))
    .sort((a, b) => b.now - a.now);

  return (
    <>
      {header}
      <p className="text-ink-muted">{t(monthly ? 'report.body' : 'report.bodyPeriod')}</p>
      <StatTiles compact>
        <StatTile
          icon={ArrowDownLeft}
          tone="positive"
          label={t('dashboard.income')}
          value={<Amount cents={summary.inCents} size="heading" />}
        />
        <StatTile
          icon={ArrowUpRight}
          tone="neutral"
          label={t('dashboard.spending')}
          value={<Amount cents={summary.outCents} size="heading" />}
        />
        <StatTile
          icon={Scale}
          tone="brand"
          label={t(monthly ? 'dashboard.net' : 'dashboard.netPeriod')}
          value={<Amount cents={summary.inCents - summary.outCents} signed size="heading" />}
        />
      </StatTiles>

      <Card className="flex flex-col gap-3">
        <h2 className="text-heading">
          {monthly
            ? t('report.comparison')
            : t('report.comparisonPeriod', {
                period: formatDateRange(summary.previousPeriod.from, summary.previousPeriod.to),
              })}
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-surface-sunken text-caption text-ink-muted uppercase">
              <tr>
                <th className="px-3 py-2 font-medium">{t('report.category')}</th>
                <th className="px-3 py-2 text-right font-medium">
                  {t(monthly ? 'report.thisMonth' : 'report.thisPeriod')}
                </th>
                <th className="px-3 py-2 text-right font-medium">
                  {t(monthly ? 'report.previousMonth' : 'report.previousPeriod')}
                </th>
                <th className="px-3 py-2 text-right font-medium">{t('report.change')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id ?? 'none'}>
                  <td className="px-3 py-2">
                    <Link
                      to="/transactions"
                      search={{ ...periodSearch, categoryId: row.id ?? 'none' }}
                      className={cx('rounded-sm hover:underline', focusRing)}
                    >
                      {name(row.id)}
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatMoney(row.now, { hidden })}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-ink-muted">
                    {formatMoney(row.before, { hidden })}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {formatMoney(row.now - row.before, { sign: 'always', hidden })}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('report.budgets')}</h2>
          {!budgets ? (
            <p className="text-ink-muted">{t('report.budgetsMonthOnly')}</p>
          ) : budgets.budgets.length === 0 ? (
            <p className="text-ink-muted">{t('report.noBudgets')}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {budgets.budgets.map((budget) => (
                <li key={budget.categoryId} className="flex flex-col gap-1">
                  <div className="flex justify-between gap-2">
                    <span>{name(budget.categoryId)}</span>
                    <span className="text-caption text-ink-muted normal-case">
                      {t('budgets.spentOf', {
                        spent: formatMoney(budget.spentCents, { hidden }),
                        limit: formatMoney(budget.amountCents, { hidden }),
                      })}
                    </span>
                  </div>
                  <Meter
                    value={budget.spentCents}
                    max={budget.amountCents}
                    label={name(budget.categoryId)}
                  />
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('report.fees')}</h2>
          {fees.length === 0 ? (
            <p className="text-ink-muted">{t(monthly ? 'report.noFees' : 'report.noFeesPeriod')}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {fees.map((fee) => (
                <li key={fee.kind} className="flex items-center justify-between gap-3 py-2">
                  <span className="flex flex-col">
                    <span>{t(`notifications.feeKinds.${fee.kind}`)}</span>
                    <span className="text-caption text-ink-muted normal-case">
                      {t('report.feeCount', { count: fee.count })}
                    </span>
                  </span>
                  <Amount cents={fee.totalCents} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {summary.topMerchants.length > 0 ? (
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('report.merchants')}</h2>
          <ul className="flex flex-col divide-y divide-line">
            {summary.topMerchants.map((merchant) => (
              <li
                key={merchant.merchantKey}
                className="flex items-center justify-between gap-3 py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{merchant.description}</span>
                  <span className="text-caption text-ink-muted normal-case">
                    {t('report.timesCharged', { count: merchant.count })}
                  </span>
                </span>
                <Amount cents={merchant.outCents} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
