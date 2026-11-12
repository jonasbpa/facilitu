import {
  accountsQueryOptions,
  categoriesQueryOptions,
  connectionsQueryOptions,
  meQueryOptions,
  summaryQueryOptions,
  transactionsInfiniteOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import {
  connectionAttention,
  monthRange,
  type Period,
  periodRange,
  sumCents,
  thisMonth,
} from '@facilitu/domain';
import { formatDate, formatDateRange, formatMoney, formatMonth } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, CreditCard, Scale } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import {
  BarList,
  type BarListItem,
  ChartFrame,
  ColumnChart,
  ColumnTable,
  type Series,
} from '@/components/charts';
import { Amount, CategoryChip } from '@/components/money';
import { PeriodStepper } from '@/components/period-picker';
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
  StatTile,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { periodParams } from '@/lib/period';
import { HouseholdHeader } from '@/components/photo';
import { useCategoryName } from '@/lib/category';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

/** At most this many categories by name; the rest fold into "Outros". */
const TOP_CATEGORIES = 6;

/** The household's banner, once it has a banner or a photo. */
function HouseholdBanner() {
  const me = useQuery(meQueryOptions(apiClient));
  const workspace = me.data?.workspace;
  if (!workspace || (!workspace.coverId && !workspace.avatarId)) return null;
  return (
    <HouseholdHeader
      name={workspace.name}
      avatarId={workspace.avatarId}
      coverId={workspace.coverId}
    />
  );
}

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

/** "− R$ 5.034,05 em relação a outubro de 2026", or nothing when the period did not change. */
function useDelta() {
  const t = useT();
  const { hidden } = useHideValues();
  return (cents: number, previous: number, previousPeriod: { from: string; to: string }) =>
    cents === previous
      ? undefined
      : t('dashboard.vsPrevious', {
          amount: formatMoney(cents - previous, { sign: 'always', hidden }),
          month: formatDateRange(previousPeriod.from, previousPeriod.to),
        });
}

/** Period dashboard: totals, monthly trend, and spending by category, person and card. */
function MonthDashboard({ period, aside }: { period: Period; aside?: ReactNode }) {
  const t = useT();
  const summary = useQuery(summaryQueryOptions(apiClient, periodRange(period)));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const delta = useDelta();
  const params = periodParams(period);
  const monthly = period.kind === 'month';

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
  const series: Series[] = [
    { key: 'in', label: t('dashboard.income'), color: 'cat1' },
    { key: 'out', label: t('dashboard.spending'), color: 'cat2' },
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
  const categoryItems: BarListItem[] = top.map((entry) => ({
    key: entry.categoryId ?? 'none',
    label: categoryName(categories.data?.find((candidate) => candidate.id === entry.categoryId)),
    value: entry.outCents,
    color: 'brand',
    onPress: () =>
      router.push({
        pathname: '/transactions',
        params: { ...params, categoryId: entry.categoryId ?? 'none' },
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
      <Col gap={space[3]}>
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
      </Col>
      {aside}
      <Card>
        <ChartFrame
          title={t('dashboard.trendTitle', { count: data.trend.length })}
          table={<ColumnTable data={trend} series={series} firstColumn={t('charts.month')} />}
        >
          <ColumnChart
            data={trend}
            series={series}
            label={t('dashboard.trendTitle', { count: data.trend.length })}
          />
        </ChartFrame>
      </Card>
      <Card>
        <Row justify="space-between">
          <Text variant="heading">{t('dashboard.byCategory')}</Text>
          <LinkText onPress={() => router.push({ pathname: '/report', params })}>
            {t(monthly ? 'dashboard.seeReport' : 'dashboard.seeReportPeriod')}
          </LinkText>
        </Row>
        {categoryItems.length > 0 ? (
          <BarList items={categoryItems} total={data.outCents} />
        ) : (
          <Text color="inkMuted">
            {t(monthly ? 'dashboard.noSpending' : 'dashboard.noSpendingPeriod')}
          </Text>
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
    </>
  );
}

export default function Overview() {
  const t = useT();
  const { colors } = useTheme();
  const [period, setPeriod] = useState<Period>(() => ({ kind: 'month', month: thisMonth() }));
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
        <HouseholdBanner />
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
  const balances = (
    <Card gap={0} style={{ padding: 0 }}>
      <Col gap={2} style={{ padding: space[4] }}>
        <Text variant="bodyStrong" color="inkMuted">
          {t('overview.balance')}
        </Text>
        <Amount cents={sumCents(cash.map((account) => account.balanceCents))} display />
      </Col>
      <Divider />
      <Col style={{ paddingVertical: space[1] }}>
        {cash.map((account) => (
          <Row
            key={account.id}
            justify="space-between"
            gap={space[3]}
            style={{ paddingHorizontal: space[4], paddingVertical: space[2] }}
          >
            <Text numberOfLines={1} style={{ flexShrink: 1 }}>
              {account.name}
            </Text>
            <Amount cents={account.balanceCents} />
          </Row>
        ))}
      </Col>
      {cards.length > 0 ? (
        <>
          <Divider />
          <View style={{ paddingHorizontal: space[4], paddingTop: space[3] }}>
            <Text variant="caption" color="inkMuted" upper>
              {t('overview.cards')}
            </Text>
          </View>
          <Col style={{ paddingVertical: space[1] }}>
            {cards.map((account) => (
              <Pressable
                key={account.id}
                accessibilityRole="button"
                onPress={() => router.push(`/cards/${account.id}`)}
                style={({ pressed }) => ({
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: space[2],
                  paddingHorizontal: space[4],
                  paddingVertical: space[2],
                  backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
                })}
              >
                <CreditCard size={16} color={colors.inkMuted} strokeWidth={1.75} />
                <Text numberOfLines={1} style={{ flex: 1 }}>
                  {account.name}
                </Text>
                <Amount cents={account.balanceCents} />
              </Pressable>
            ))}
          </Col>
        </>
      ) : null}
      <Divider />
      <Pressable
        accessibilityRole="button"
        onPress={() => router.push('/accounts')}
        style={({ pressed }) => ({
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: space[4],
          backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
        })}
      >
        <Text color="link">{t('overview.seeAccounts')}</Text>
        <ArrowRight size={16} color={colors.link} strokeWidth={1.75} />
      </Pressable>
    </Card>
  );

  return (
    <Screen>
      <HouseholdBanner />
      <VerifyBanner />
      {attention.map((connection) => (
        <Notice key={connection.id} tone={connectionAttention(connection) ?? 'warning'}>
          {t(
            `accounts.attention.${connection.status === 'LOGIN_ERROR' ? 'reauthorize' : 'consent'}`,
            { bank: connection.institutionName ?? t('accounts.unnamedBank') },
          )}
        </Notice>
      ))}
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
      <PeriodStepper value={period} onChange={setPeriod} />
      <MonthDashboard period={period} aside={balances} />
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
