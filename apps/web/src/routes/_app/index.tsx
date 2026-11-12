import {
  accountsQueryOptions,
  categoriesQueryOptions,
  connectionsQueryOptions,
  transactionsInfiniteOptions,
} from '@facilitu/api-client';
import {
  connectionAttention,
  monthRange,
  periodFromSearch,
  periodToSearch,
  sumCents,
  thisMonth,
} from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowRight, CreditCard, Lock } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { MonthDashboard } from '../../components/dashboard';
import { HouseholdBanner } from '../../components/household-banner';
import { Amount, CategoryChip } from '../../components/money';
import { Card, EmptyState, Loading, Notice, PageHeader, PeriodPicker } from '../../components/ui';
import { buttonClass } from '../../lib/controls';
import { cx, focusRing } from '../../lib/cx';
import { periodSearchSchema } from '../../lib/period-search';

export const Route = createFileRoute('/_app/')({
  validateSearch: z.object(periodSearchSchema),
  component: Overview,
});

function Overview() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const period = periodFromSearch(search, thisMonth());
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
        <HouseholdBanner />
        <PageHeader title={t('overview.title')} />
        <EmptyState
          title={t('overview.emptyTitle')}
          body={t('overview.emptyBody')}
          actions={
            <>
              <Link to="/accounts" className={buttonClass('primary')}>
                {t('overview.connect')}
              </Link>
              <Link to="/import" className={buttonClass('secondary')}>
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

  const balances = (
    <Card flush className="flex flex-col">
      <div className="flex flex-col gap-1 px-4 pt-4 pb-3">
        <p className="text-body-strong text-ink-muted">{t('overview.balance')}</p>
        <Amount cents={sumCents(cash.map((account) => account.balanceCents))} display />
      </div>
      <ul className="flex flex-col border-t border-line py-1">
        {cash.map((account) => (
          <li key={account.id} className="flex items-center justify-between gap-3 px-4 py-2">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              {account.visibility === 'PRIVATE' ? (
                <Lock aria-hidden className="size-3.5 shrink-0 text-ink-muted" />
              ) : null}
              <span className="truncate">{account.name}</span>
            </span>
            <Amount cents={account.balanceCents} />
          </li>
        ))}
      </ul>
      {cards.length > 0 ? (
        <>
          <p className="border-t border-line px-4 pt-3 pb-1 text-caption text-ink-muted uppercase">
            {t('overview.cards')}
          </p>
          <ul className="flex flex-col pb-1">
            {cards.map((account) => (
              <li key={account.id}>
                <Link
                  to="/cards/$accountId"
                  params={{ accountId: account.id }}
                  className={cx(
                    'flex items-center justify-between gap-3 px-4 py-2 hover:bg-surface-sunken',
                    focusRing,
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <CreditCard aria-hidden className="size-4 shrink-0 text-ink-muted" />
                    <span className="truncate">{account.name}</span>
                  </span>
                  <Amount cents={account.balanceCents} />
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <Link
        to="/accounts"
        className={cx(
          'mt-auto flex items-center justify-between border-t border-line px-4 py-3 text-link hover:bg-surface-sunken',
          focusRing,
        )}
      >
        {t('overview.seeAccounts')}
        <ArrowRight aria-hidden className="size-4" />
      </Link>
    </Card>
  );

  return (
    <>
      <HouseholdBanner />
      <PageHeader
        title={t('overview.title')}
        actions={
          <PeriodPicker
            size="md"
            label={t('picker.period')}
            value={period}
            onValueChange={(value) => void navigate({ search: periodToSearch(value) })}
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
      <MonthDashboard period={period} aside={balances} />
      <Card flush>
        <div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
          <h2 className="text-heading">{t('overview.recent')}</h2>
          <Link
            to="/transactions"
            className={cx('rounded-sm text-link hover:underline', focusRing)}
          >
            {t('overview.seeAll')}
          </Link>
        </div>
        <ul className="flex flex-col divide-y divide-line border-t border-line">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-4 py-2.5">
              <span className="w-14 shrink-0 text-caption text-ink-muted uppercase">
                {formatDate(row.date, 'list')}
              </span>
              <span className="min-w-0 flex-1 truncate text-body-strong">{row.description}</span>
              <span className="hidden w-48 md:block">
                <CategoryChip
                  category={categories.data?.find((category) => category.id === row.categoryId)}
                  categories={categories.data ?? []}
                />
              </span>
              <Amount cents={row.amountCents} signed className="w-32 text-right" />
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
