import { cardQueryOptions, categoriesQueryOptions } from '@facilitu/api-client';
import type { CreditCardBill } from '@facilitu/contracts';
import { addDays, todayIn } from '@facilitu/domain';
import { formatDate, formatMoney, formatMonth } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useQuery } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { BarList, Meter } from '@/components/charts';
import { Amount, BillStatusPill } from '@/components/money';
import {
  Card,
  Col,
  Divider,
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
import { useTheme } from '@/lib/theme';

export default function CardPage() {
  const t = useT();
  const { colors } = useTheme();
  const { accountId } = useLocalSearchParams<{ accountId: string }>();
  const [billMonth, setBillMonth] = useState<string | null>(null);
  const detail = useQuery(cardQueryOptions(apiClient, accountId));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const { hidden } = useHideValues();

  if (detail.isPending) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  if (detail.isError) {
    return (
      <Screen>
        <ErrorNotice
          message={errorMessage(t, detail.error)}
          onRetry={() => void detail.refetch()}
        />
      </Screen>
    );
  }
  const { summary, bills, installments } = detail.data;
  const openMonth = summary.openBill?.month;
  const selected =
    bills.find((bill) => bill.month === billMonth) ??
    bills.find((bill) => bill.month === openMonth) ??
    bills.at(-1);

  return (
    <Screen>
      <Stack.Screen options={{ title: summary.account.name }} />
      {!summary.configured ? <Notice tone="warning">{t('cards.notConfigured')}</Notice> : null}
      {bills.length > 0 ? (
        <Card>
          <Text variant="heading">{t('cards.billsTitle')}</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Row gap={space[2]}>
              {bills.map((bill) => {
                const active = bill.month === selected?.month;
                return (
                  <Pressable
                    key={bill.month}
                    accessibilityRole="button"
                    accessibilityState={{ selected: active }}
                    onPress={() => setBillMonth(bill.month)}
                    style={{
                      minWidth: 112,
                      gap: space[1],
                      padding: space[3],
                      borderRadius: radius.md,
                      borderWidth: 1,
                      borderColor: active ? colors.brand : colors.line,
                      backgroundColor: active ? colors.brandSoft : 'transparent',
                    }}
                  >
                    <Text variant="caption" color="inkMuted" upper>
                      {formatMonth(bill.month, 'short')}
                    </Text>
                    <Amount cents={bill.totalCents} />
                    <BillStatusPill status={bill.status} />
                  </Pressable>
                );
              })}
            </Row>
          </ScrollView>
        </Card>
      ) : null}

      {selected ? <BillDetail bill={selected} accountId={accountId} /> : null}

      {selected && selected.byCategory.length > 0 ? (
        <Card>
          <Text variant="heading">{t('cards.byCategory')}</Text>
          <BarList
            items={selected.byCategory
              .filter((entry) => entry.totalCents > 0)
              .map((entry) => ({
                key: entry.categoryId ?? 'none',
                label: categoryName(categories.data?.find((c) => c.id === entry.categoryId)),
                value: entry.totalCents,
                color: 'brand' as const,
              }))}
          />
        </Card>
      ) : null}

      <Card gap={0}>
        <Text variant="heading" style={{ paddingBottom: space[2] }}>
          {t('cards.installmentsTitle')}
        </Text>
        {installments.length === 0 ? (
          <Text color="inkMuted">{t('cards.noInstallments')}</Text>
        ) : (
          installments.map((plan, index) => (
            <View key={plan.key}>
              {index > 0 ? <Divider /> : null}
              <Col gap={space[2]} style={{ paddingVertical: space[3] }}>
                <Row justify="space-between" gap={space[3]}>
                  <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                    {plan.description}
                  </Text>
                  <Text variant="caption" color="inkMuted">
                    {t('cards.installmentProgress', {
                      paid: plan.paidInstallments,
                      total: plan.totalInstallments,
                    })}
                  </Text>
                </Row>
                <Meter
                  value={plan.paidInstallments}
                  max={plan.totalInstallments}
                  tone="brand"
                  label={t('cards.installmentProgress', {
                    paid: plan.paidInstallments,
                    total: plan.totalInstallments,
                  })}
                />
                <Text variant="caption" color="inkMuted">
                  {t('cards.installmentEach', {
                    amount: formatMoney(plan.installmentCents, { hidden }),
                  })}
                </Text>
                <Text variant="caption" color="inkMuted">
                  {t('cards.remaining', { amount: formatMoney(plan.remainingCents, { hidden }) })} ·{' '}
                  {t('cards.endsIn', { month: formatMonth(plan.lastBillMonth, 'long') })}
                </Text>
              </Col>
            </View>
          ))
        )}
      </Card>
    </Screen>
  );
}

function BillDetail({ bill, accountId }: { bill: CreditCardBill; accountId: string }) {
  const t = useT();
  const rows: { label: string; cents: number | null }[] = [
    { label: t('cards.paid'), cents: bill.status === 'FUTURE' ? null : bill.paidCents },
    { label: t('cards.minimum'), cents: bill.minimumPaymentCents },
    { label: t('cards.installmentsInBill'), cents: bill.installmentsCents },
    { label: t('cards.charges'), cents: bill.financeChargesCents || null },
  ];
  return (
    <Card gap={space[4]}>
      <Row align="flex-start" justify="space-between" gap={space[3]}>
        <Col gap={space[1]} style={{ flexShrink: 1 }}>
          <Text variant="heading">
            {t('cards.bill', { month: formatMonth(bill.month, 'long') })}
          </Text>
          <Text color="inkMuted">
            {t('cards.period', {
              from: formatDate(bill.startDate, 'list'),
              to: formatDate(addDays(bill.closingDate, -1), 'list'),
            })}{' '}
            ·{' '}
            {t(bill.dueDate < todayIn() ? 'cards.duePast' : 'cards.dueOn', {
              date: formatDate(bill.dueDate, 'sentence'),
            })}
          </Text>
        </Col>
        <BillStatusPill status={bill.status} />
      </Row>
      <Col gap={space[1]}>
        <Text variant="caption" color="inkMuted" upper>
          {t('cards.total')}
        </Text>
        <Amount cents={bill.totalCents} display />
        <Text variant="caption" color="inkMuted">
          {bill.source === 'PROVIDER'
            ? t('cards.fromBank')
            : bill.source === 'PROJECTED'
              ? t('cards.projected')
              : bill.pendingInstallmentsCents > 0
                ? t('cards.estimatedHint')
                : t('cards.derived')}
        </Text>
      </Col>
      <Col gap={space[3]}>
        {rows
          .filter((row) => row.cents !== null)
          .map((row) => (
            <Row key={row.label} justify="space-between" gap={space[3]}>
              <Text color="inkMuted">{row.label}</Text>
              <Amount cents={row.cents ?? 0} />
            </Row>
          ))}
      </Col>
      {bill.status !== 'FUTURE' ? (
        <LinkText
          onPress={() =>
            router.push({
              pathname: '/transactions',
              params: { accountId, from: bill.startDate, to: addDays(bill.closingDate, -1) },
            })
          }
        >
          {t('cards.seeTransactions')}
        </LinkText>
      ) : null}
    </Card>
  );
}
