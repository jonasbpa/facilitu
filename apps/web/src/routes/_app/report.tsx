import { categoriesQueryOptions, reportQueryOptions } from '@facilitu/api-client';
import { addMonths } from '@facilitu/domain';
import { formatMoney, formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Meter } from '../../components/charts';
import { Amount } from '../../components/money';
import { Card, Loading, Notice, PageHeader } from '../../components/ui';
import { useCategoryName } from '../../lib/category-name';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { useHideValues } from '../../lib/hide-values-context';
import { thisMonth } from '../../lib/months';

export const Route = createFileRoute('/_app/report')({
  validateSearch: z.object({
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
  }),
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
  const month = search.month ?? defaultMonth();
  const report = useQuery(reportQueryOptions(apiClient, month));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const name = (id: string | null) =>
    categoryName(categories.data?.find((category) => category.id === id));

  const header = (
    <PageHeader
      title={t('report.title')}
      actions={
        <input
          type="month"
          aria-label={t('dashboard.month')}
          value={month}
          onChange={(event) =>
            void navigate({ search: { month: event.target.value || undefined } })
          }
          className={cx(
            'h-10 rounded-sm border border-line-strong bg-surface-raised px-2',
            focusRing,
          )}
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
      <p className="text-ink-muted">{t('report.body')}</p>
      <Card className="flex flex-col gap-4">
        <h2 className="text-heading">{formatMonth(month, 'long')}</h2>
        <dl className="grid gap-4 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-ink-muted uppercase">{t('dashboard.income')}</dt>
            <dd>
              <Amount cents={summary.inCents} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-ink-muted uppercase">{t('dashboard.spending')}</dt>
            <dd>
              <Amount cents={summary.outCents} />
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-ink-muted uppercase">{t('dashboard.net')}</dt>
            <dd>
              <Amount cents={summary.inCents - summary.outCents} signed />
            </dd>
          </div>
        </dl>
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="text-heading">{t('report.comparison')}</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-surface-sunken text-caption text-ink-muted uppercase">
              <tr>
                <th className="px-3 py-2 font-medium">{t('report.category')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('report.thisMonth')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('report.previousMonth')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('report.change')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((row) => (
                <tr key={row.id ?? 'none'}>
                  <td className="px-3 py-2">
                    <Link
                      to="/transactions"
                      search={{ month, categoryId: row.id ?? 'none' }}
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
          {budgets.budgets.length === 0 ? (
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
            <p className="text-ink-muted">{t('report.noFees')}</p>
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
