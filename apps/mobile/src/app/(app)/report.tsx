import { categoriesQueryOptions, reportQueryOptions } from '@facilitu/api-client';
import { addMonths, type Period, periodFromSearch, periodRange, thisMonth } from '@facilitu/domain';
import { formatDateRange, formatMoney } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight, Scale } from 'lucide-react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { Meter } from '@/components/charts';
import { Amount } from '@/components/money';
import { PeriodStepper } from '@/components/period-picker';
import {
  Card,
  Col,
  Divider,
  ErrorNotice,
  Loading,
  Row,
  Screen,
  StatRow,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { periodParams } from '@/lib/period';
import { useCategoryName } from '@/lib/category';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';

export default function ReportPage() {
  const t = useT();
  const { hidden } = useHideValues();
  const params = useLocalSearchParams<{
    month?: string;
    year?: string;
    from?: string;
    to?: string;
  }>();
  // Last complete month by default: the one the email talks about.
  const [period, setPeriod] = useState<Period>(() =>
    periodFromSearch(params, addMonths(thisMonth(), -1)),
  );
  const monthly = period.kind === 'month';
  const report = useQuery(reportQueryOptions(apiClient, periodRange(period)));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const name = (id: string | null) =>
    categoryName(categories.data?.find((category) => category.id === id));
  const header = (
    <>
      <Stack.Screen options={{ title: t('report.title') }} />
      <PeriodStepper value={period} onChange={setPeriod} />
    </>
  );

  if (report.isPending) {
    return (
      <Screen>
        {header}
        <Loading />
      </Screen>
    );
  }
  if (report.isError) {
    return (
      <Screen>
        {header}
        <ErrorNotice
          message={errorMessage(t, report.error)}
          onRetry={() => void report.refetch()}
        />
      </Screen>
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
    <Screen>
      {header}
      <Text color="inkMuted">{t(monthly ? 'report.body' : 'report.bodyPeriod')}</Text>
      <Card gap={space[3]}>
        <StatRow
          icon={ArrowDownLeft}
          tone="positive"
          label={t('dashboard.income')}
          value={<Amount cents={summary.inCents} />}
        />
        <StatRow
          icon={ArrowUpRight}
          tone="neutral"
          label={t('dashboard.spending')}
          value={<Amount cents={summary.outCents} />}
        />
        <StatRow
          icon={Scale}
          tone="brand"
          label={t(monthly ? 'dashboard.net' : 'dashboard.netPeriod')}
          value={<Amount cents={summary.inCents - summary.outCents} signed />}
        />
      </Card>

      <Card gap={0}>
        <Text variant="heading" style={{ paddingBottom: space[2] }}>
          {monthly
            ? t('report.comparison')
            : t('report.comparisonPeriod', {
                period: formatDateRange(summary.previousPeriod.from, summary.previousPeriod.to),
              })}
        </Text>
        {rows.map((row, index) => (
          <View key={row.id ?? 'none'}>
            {index > 0 ? <Divider /> : null}
            <Pressable
              accessibilityRole="button"
              onPress={() =>
                router.push({
                  pathname: '/transactions',
                  params: { ...periodParams(period), categoryId: row.id ?? 'none' },
                })
              }
              style={{ paddingVertical: space[2], gap: 2 }}
            >
              <Text variant="bodyStrong" numberOfLines={1}>
                {name(row.id)}
              </Text>
              <Row justify="space-between">
                <Text color="inkMuted">
                  {t(monthly ? 'report.thisMonth' : 'report.thisPeriod')}
                </Text>
                <Text tabular>{formatMoney(row.now, { hidden })}</Text>
              </Row>
              <Row justify="space-between">
                <Text color="inkMuted">
                  {t(monthly ? 'report.previousMonth' : 'report.previousPeriod')}
                </Text>
                <Text color="inkMuted" tabular>
                  {formatMoney(row.before, { hidden })}
                </Text>
              </Row>
              <Row justify="space-between">
                <Text color="inkMuted">{t('report.change')}</Text>
                <Text tabular>{formatMoney(row.now - row.before, { sign: 'always', hidden })}</Text>
              </Row>
            </Pressable>
          </View>
        ))}
      </Card>

      <Card>
        <Text variant="heading">{t('report.budgets')}</Text>
        {!budgets ? (
          <Text color="inkMuted">{t('report.budgetsMonthOnly')}</Text>
        ) : budgets.budgets.length === 0 ? (
          <Text color="inkMuted">{t('report.noBudgets')}</Text>
        ) : (
          budgets.budgets.map((budget) => (
            <Col key={budget.categoryId} gap={space[1]}>
              <Text>{name(budget.categoryId)}</Text>
              <Text variant="caption" color="inkMuted">
                {t('budgets.spentOf', {
                  spent: formatMoney(budget.spentCents, { hidden }),
                  limit: formatMoney(budget.amountCents, { hidden }),
                })}
              </Text>
              <Meter
                value={budget.spentCents}
                max={budget.amountCents}
                label={name(budget.categoryId)}
              />
            </Col>
          ))
        )}
      </Card>

      <Card>
        <Text variant="heading">{t('report.fees')}</Text>
        {fees.length === 0 ? (
          <Text color="inkMuted">{t(monthly ? 'report.noFees' : 'report.noFeesPeriod')}</Text>
        ) : (
          fees.map((fee) => (
            <Row key={fee.kind} justify="space-between" gap={space[3]}>
              <Col style={{ flexShrink: 1 }}>
                <Text>{t(`notifications.feeKinds.${fee.kind}`)}</Text>
                <Text variant="caption" color="inkMuted">
                  {t('report.feeCount', { count: fee.count })}
                </Text>
              </Col>
              <Amount cents={fee.totalCents} />
            </Row>
          ))
        )}
      </Card>

      {summary.topMerchants.length > 0 ? (
        <Card>
          <Text variant="heading">{t('report.merchants')}</Text>
          {summary.topMerchants.map((merchant) => (
            <Row key={merchant.merchantKey} justify="space-between" gap={space[3]}>
              <Col style={{ flexShrink: 1 }}>
                <Text numberOfLines={1}>{merchant.description}</Text>
                <Text variant="caption" color="inkMuted">
                  {t('report.timesCharged', { count: merchant.count })}
                </Text>
              </Col>
              <Amount cents={merchant.outCents} />
            </Row>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
