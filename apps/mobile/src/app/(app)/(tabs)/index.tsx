import {
  accountsQueryOptions,
  categoriesQueryOptions,
  connectionsQueryOptions,
  meQueryOptions,
  summaryQueryOptions,
  transactionsInfiniteOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import { addMonths, connectionAttention, monthRange, sumCents, thisMonth } from '@facilitu/domain';
import { formatDate, formatMoney, formatMonth } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import {
  BarList,
  type BarListItem,
  ChartFrame,
  ColumnChart,
  ColumnTable,
  type Series,
} from '@/components/charts';
import { Amount, CategoryChip, MonthStepper } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  EmptyState,
  ErrorNotice,
  LinkText,
  Loading,
  Notice,
  Row,
  Screen,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useCategoryName } from '@/lib/category';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';

/** At most this many categories by name; the rest fold into "Outros". */
const TOP_CATEGORIES = 6;

function VerifyBanner() {
  const t = useT();
  const me = useQuery(meQueryOptions(apiClient));
  const resend = useMutation({ mutationFn: () => apiClient.resendVerification() });
  if (!me.data || me.data.user.emailVerified) return null;
  return (
    <Notice
      tone="warning"
      action={
        resend.isSuccess ? null : (
          <LinkText onPress={() => resend.mutate()}>{t('auth.verifyBanner.resend')}</LinkText>
        )
      }
    >
      {resend.isSuccess ? t('auth.verifyBanner.sent') : t('auth.verifyBanner.text')}
    </Notice>
  );
}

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
  const t = useT();
  const { hidden } = useHideValues();
  const delta = previous === undefined ? null : cents - previous;
  return (
    <Col gap={2}>
      <Text variant="caption" color="inkMuted" upper>
        {label}
      </Text>
      <Amount cents={cents} signed={signed} />
      {delta !== null && delta !== 0 ? (
        <Text variant="caption" color="inkMuted">
          {t('dashboard.vsPrevious', {
            amount: formatMoney(delta, { sign: 'always', hidden }),
            month: formatMonth(previousMonth, 'long'),
          })}
        </Text>
      ) : null}
    </Col>
  );
}

/** Month dashboard: totals, 12-month trend, and spending by category, person and card. */
function MonthDashboard({ month }: { month: string }) {
  const t = useT();
  const summary = useQuery(summaryQueryOptions(apiClient, month));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const categoryName = useCategoryName();

  if (summary.isPending) return <Loading />;
  if (summary.isError) {
    return (
      <ErrorNotice
        message={errorMessage(t, summary.error)}
        onRetry={() => void summary.refetch()}
      />
    );
  }
  const data = summary.data;
  const previousMonth = addMonths(month, -1);
  const series: Series[] = [
    { key: 'in', label: t('dashboard.income'), color: 'cat1' },
    { key: 'out', label: t('dashboard.spending'), color: 'cat2' },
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
  const categoryItems: BarListItem[] = top.map((entry) => ({
    key: entry.categoryId ?? 'none',
    label: categoryName(categories.data?.find((candidate) => candidate.id === entry.categoryId)),
    value: entry.outCents,
    color: 'brand',
    onPress: () =>
      router.push({
        pathname: '/transactions',
        params: { month, categoryId: entry.categoryId ?? 'none' },
      }),
  }));
  if (rest > 0) {
    categoryItems.push({
      key: 'other',
      label: t('charts.other'),
      value: rest,
      color: 'lineStrong',
    });
  }
  const members = workspace.data?.members ?? [];
  const people: BarListItem[] = data.byPerson.map((entry) => ({
    key: entry.userId,
    label: members.find((member) => member.userId === entry.userId)?.name ?? '—',
    value: entry.outCents,
    color: 'brand',
  }));
  const cards: BarListItem[] = data.byCard.map((entry) => ({
    key: entry.accountId,
    label: accounts.data?.find((account) => account.id === entry.accountId)?.name ?? '—',
    value: entry.outCents,
    color: 'brand',
  }));

  return (
    <>
      <Card>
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
      <Card>
        <Text variant="heading">{t('dashboard.byCategory')}</Text>
        {categoryItems.length > 0 ? (
          <BarList items={categoryItems} total={data.outCents} />
        ) : (
          <Text color="inkMuted">{t('dashboard.noSpending')}</Text>
        )}
      </Card>
      {people.length > 1 ? (
        <Card>
          <Text variant="heading">{t('dashboard.byPerson')}</Text>
          <BarList items={people} />
        </Card>
      ) : null}
      {cards.length > 0 ? (
        <Card>
          <Text variant="heading">{t('dashboard.byCard')}</Text>
          <BarList items={cards} />
        </Card>
      ) : null}
      <LinkText onPress={() => router.push({ pathname: '/report', params: { month } })}>
        {t('dashboard.seeReport')}
      </LinkText>
    </>
  );
}

export default function Overview() {
  const t = useT();
  const [month, setMonth] = useState(thisMonth());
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

  if (accounts.isPending) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  if (accounts.isError) {
    return (
      <Screen>
        <ErrorNotice
          message={errorMessage(t, accounts.error)}
          onRetry={() => void accounts.refetch()}
        />
      </Screen>
    );
  }
  const active = accounts.data.filter((account) => !account.archived);
  if (active.length === 0) {
    return (
      <Screen>
        <VerifyBanner />
        <EmptyState
          title={t('overview.emptyTitle')}
          body={t('overview.emptyBody')}
          actions={
            <>
              <Button onPress={() => router.push('/accounts')}>{t('overview.connect')}</Button>
              <Button variant="secondary" onPress={() => router.push('/import')}>
                {t('overview.import')}
              </Button>
            </>
          }
        />
      </Screen>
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
    <Screen>
      <VerifyBanner />
      {attention.map((connection) => (
        <Notice key={connection.id} tone={connectionAttention(connection) ?? 'warning'}>
          {t(
            `accounts.attention.${connection.status === 'LOGIN_ERROR' ? 'reauthorize' : 'consent'}`,
            { bank: connection.institutionName ?? t('accounts.unnamedBank') },
          )}
        </Notice>
      ))}
      <Card>
        <Col gap={2}>
          <Text variant="caption" color="inkMuted" upper>
            {t('overview.balance')}
          </Text>
          <Amount cents={sumCents(cash.map((account) => account.balanceCents))} display />
        </Col>
        {cash.map((account) => (
          <View key={account.id}>
            <Divider />
            <Row justify="space-between" gap={space[3]} style={{ paddingTop: space[2] }}>
              <Text numberOfLines={1} style={{ flexShrink: 1 }}>
                {account.name}
              </Text>
              <Amount cents={account.balanceCents} />
            </Row>
          </View>
        ))}
      </Card>
      {cards.length > 0 ? (
        <Card>
          <Text variant="heading">{t('overview.cards')}</Text>
          {cards.map((account) => (
            <Row key={account.id} justify="space-between" gap={space[3]}>
              <Text numberOfLines={1} style={{ flexShrink: 1 }}>
                {account.name}
              </Text>
              <Amount cents={account.balanceCents} />
            </Row>
          ))}
        </Card>
      ) : null}
      <MonthStepper month={month} onChange={setMonth} />
      <MonthDashboard month={month} />
      {count > 0 ? (
        <Notice
          tone="warning"
          action={
            <LinkText
              onPress={() =>
                router.push({ pathname: '/transactions', params: { categoryId: 'none' } })
              }
            >
              {t('overview.review')}
            </LinkText>
          }
        >
          {t('overview.uncategorized', { count })}
        </Notice>
      ) : null}
      <Card gap={0}>
        <Row justify="space-between" style={{ paddingBottom: space[2] }}>
          <Text variant="heading">{t('overview.recent')}</Text>
          <LinkText onPress={() => router.push('/transactions')}>{t('overview.seeAll')}</LinkText>
        </Row>
        {rows.map((row) => (
          <View key={row.id}>
            <Divider />
            <Row gap={space[3]} style={{ paddingVertical: space[3] }}>
              <Text variant="caption" color="inkMuted" upper style={{ width: 52 }}>
                {formatDate(row.date, 'list')}
              </Text>
              <Col gap={2} style={{ flex: 1 }}>
                <Text variant="bodyStrong" numberOfLines={1}>
                  {row.description}
                </Text>
                <CategoryChip
                  category={categories.data?.find((category) => category.id === row.categoryId)}
                  categories={categories.data ?? []}
                />
              </Col>
              <Amount cents={row.amountCents} signed />
            </Row>
          </View>
        ))}
      </Card>
    </Screen>
  );
}
