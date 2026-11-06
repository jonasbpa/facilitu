import {
  accountsQueryOptions,
  categoriesQueryOptions,
  connectionsQueryOptions,
  transactionsInfiniteOptions,
} from '@facilitu/api-client';
import { sumCents } from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { MonthDashboard } from '../../components/dashboard';
import { Amount, CategoryChip } from '../../components/money';
import { Card, EmptyState, Loading, Notice, PageHeader } from '../../components/ui';
import { cx, focusRing } from '../../lib/cx';
import { connectionAttention } from '../../lib/connections';
import { monthRange, thisMonth } from '../../lib/months';

export const Route = createFileRoute('/_app/')({
  validateSearch: z.object({
    month: z
      .string()
      .regex(/^d{4}-d{2}$/)
      .optional(),
  }),
  component: Overview,
});

const linkButton = cx('inline-flex h-10 items-center rounded-md px-4 font-medium', focusRing);

function Overview() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const month = search.month ?? thisMonth();
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const connections = useQuery(connectionsQueryOptions(apiClient));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const recent = useInfiniteQuery(transactionsInfiniteOptions(apiClient, { limit: 8 }));
  const uncategorized = useQuery({
    queryKey: ['finance', 'transactions', 'uncategorized-count'],
    queryFn: ({ signal }) =>
      apiClient.listTransactions(
        { ...monthRange(thisMonth()), categoryId: 'none', limit: 1 },
        signal,
      ),
  });

  if (accounts.isPending) return <Loading />;
  const active = (accounts.data ?? []).filter((account) => !account.archived);

  if (active.length === 0) {
    return (
      <>
        <PageHeader title={t('overview.title')} />
        <EmptyState
          title={t('overview.emptyTitle')}
          body={t('overview.emptyBody')}
          actions={
            <>
              <Link
                to="/accounts"
                className={cx(linkButton, 'bg-brand text-on-brand hover:bg-brand-hover')}
              >
                {t('overview.connect')}
              </Link>
              <Link
                to="/import"
                className={cx(linkButton, 'border border-line-strong bg-surface-raised text-ink')}
              >
                {t('overview.import')}
              </Link>
            </>
          }
        />
      </>
    );
  }

  const cash = active.filter((account) => account.type !== 'CREDIT_CARD');
  const cards = active.filter((account) => account.type === 'CREDIT_CARD');
  const attention = (connections.data ?? []).filter((connection) =>
    connectionAttention(connection),
  );
  const count = uncategorized.data?.totals.count ?? 0;
  const rows = recent.data?.pages.flatMap((page) => page.items) ?? [];

  return (
    <>
      <PageHeader
        title={t('overview.title')}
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
      {attention.map((connection) => (
        <Notice key={connection.id} tone={connectionAttention(connection) ?? 'warning'}>
          {t(
            `accounts.attention.${connection.status === 'LOGIN_ERROR' ? 'reauthorize' : 'consent'}`,
            {
              bank: connection.institutionName ?? t('accounts.unnamedBank'),
            },
          )}
        </Notice>
      ))}
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <p className="text-caption text-ink-muted uppercase">{t('overview.balance')}</p>
          <Amount cents={sumCents(cash.map((account) => account.balanceCents))} display />
          <ul className="mt-4 flex flex-col divide-y divide-line">
            {cash.map((account) => (
              <li key={account.id} className="flex items-center justify-between gap-3 py-2">
                <span className="truncate">{account.name}</span>
                <Amount cents={account.balanceCents} />
              </li>
            ))}
          </ul>
        </Card>
        {cards.length > 0 ? (
          <Card>
            <h2 className="text-heading">{t('overview.cards')}</h2>
            <ul className="mt-2 flex flex-col divide-y divide-line">
              {cards.map((account) => (
                <li key={account.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="truncate">{account.name}</span>
                  <Amount cents={account.balanceCents} />
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
      </div>
      <MonthDashboard month={month} />
      {count > 0 ? (
        <Notice tone="warning">
          {t('overview.uncategorized', { count })}{' '}
          <Link
            to="/transactions"
            search={{ categoryId: 'none' }}
            className={cx('rounded-sm underline underline-offset-4', focusRing)}
          >
            {t('overview.review')}
          </Link>
        </Notice>
      ) : null}
      <Card>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-heading">{t('overview.recent')}</h2>
          <Link
            to="/transactions"
            className={cx('rounded-sm text-link underline underline-offset-4', focusRing)}
          >
            {t('overview.seeAll')}
          </Link>
        </div>
        <ul className="mt-2 flex flex-col divide-y divide-line">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 py-3">
              <span className="w-14 shrink-0 text-caption text-ink-muted uppercase">
                {formatDate(row.date, 'list')}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body-strong">{row.description}</span>
                <CategoryChip
                  category={categories.data?.find((category) => category.id === row.categoryId)}
                  categories={categories.data ?? []}
                />
              </span>
              <Amount cents={row.amountCents} signed />
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
