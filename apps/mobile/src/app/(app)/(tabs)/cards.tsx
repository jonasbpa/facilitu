import { cardsQueryOptions } from '@facilitu/api-client';
import type { CardSummary, CreditCardBill } from '@facilitu/contracts';
import { addDays, todayIn } from '@facilitu/domain';
import { formatDate, formatMoney, formatMonth } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { CalendarCheck, CreditCard } from 'lucide-react-native';
import { View } from 'react-native';

import { ChartFrame, ColumnChart, ColumnTable, Meter, type Series } from '@/components/charts';
import { Amount, BillStatusPill } from '@/components/money';
import {
  Button,
  Card,
  Col,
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
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

export default function CardsPage() {
  const t = useT();
  const overview = useQuery(cardsQueryOptions(apiClient));

  if (overview.isPending) {
    return (
      <Screen>
        <Loading />
      </Screen>
    );
  }
  if (overview.isError) {
    return (
      <Screen>
        <ErrorNotice
          message={errorMessage(t, overview.error)}
          onRetry={() => void overview.refetch()}
        />
      </Screen>
    );
  }
  const { cards, commitments } = overview.data;

  if (cards.length === 0) {
    return (
      <Screen>
        <EmptyState
          title={t('cards.emptyTitle')}
          body={t('cards.emptyBody')}
          actions={
            <Button onPress={() => router.push('/accounts')}>{t('cards.goToAccounts')}</Button>
          }
        />
      </Screen>
    );
  }

  const series: Series[] = [{ key: 'total', label: t('cards.committed'), color: 'brand' }];
  const data = commitments.map((commitment) => ({
    key: commitment.month,
    label: formatMonth(commitment.month, 'short'),
    values: { total: commitment.totalCents },
  }));

  return (
    <Screen>
      {cards.map((card) => (
        <CardTile key={card.account.id} card={card} />
      ))}
      <Card>
        <ChartFrame
          title={t('cards.commitmentsTitle')}
          description={t('cards.commitmentsBody')}
          table={<ColumnTable data={data} series={series} firstColumn={t('charts.month')} />}
        >
          {commitments.some((commitment) => commitment.totalCents > 0) ? (
            <ColumnChart data={data} series={series} label={t('cards.commitmentsTitle')} />
          ) : (
            <Text color="inkMuted">{t('cards.noCommitments')}</Text>
          )}
        </ChartFrame>
      </Card>
    </Screen>
  );
}

/** A closed bill still waiting for installments the bank has not posted. */
function isEstimate(bill: CreditCardBill): boolean {
  return bill.status !== 'OPEN' && bill.source === 'DERIVED' && bill.pendingInstallmentsCents > 0;
}

function BillLine({ title, bill }: { title: string; bill: CreditCardBill }) {
  const t = useT();
  return (
    <Row align="flex-start" justify="space-between" gap={space[3]}>
      <Col gap={space[1]} style={{ flexShrink: 1 }}>
        <Text variant="caption" color="inkMuted" upper>
          {title}
        </Text>
        <Text variant="caption" color="inkMuted">
          {bill.status === 'OPEN'
            ? t('cards.closesOn', { date: formatDate(addDays(bill.closingDate, -1), 'sentence') })
            : t(bill.dueDate < todayIn() ? 'cards.duePast' : 'cards.dueOn', {
                date: formatDate(bill.dueDate, 'sentence'),
              })}
        </Text>
        {isEstimate(bill) ? (
          <Text variant="caption" color="inkMuted">
            {t('cards.estimated')}
          </Text>
        ) : null}
      </Col>
      <Col gap={space[1]} style={{ alignItems: 'flex-end' }}>
        <Amount cents={bill.totalCents} />
        <BillStatusPill status={bill.status} />
      </Col>
    </Row>
  );
}

function CardTile({ card }: { card: CardSummary }) {
  const t = useT();
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const limit = card.account.creditLimitCents;
  return (
    <Card gap={space[4]}>
      <Row justify="space-between" gap={space[3]}>
        <Row gap={space[2]} style={{ flexShrink: 1 }}>
          <CreditCard size={20} color={colors.inkMuted} strokeWidth={1.75} />
          <Text variant="heading" numberOfLines={1} style={{ flexShrink: 1 }}>
            {card.account.name}
          </Text>
        </Row>
        <LinkText
          onPress={() =>
            router.push({ pathname: '/cards/[accountId]', params: { accountId: card.account.id } })
          }
        >
          {t(card.configured ? 'cards.details' : 'cards.detailsInstallments')}
        </LinkText>
      </Row>
      {!card.configured ? <Notice tone="warning">{t('cards.notConfigured')}</Notice> : null}
      {card.openBill ? <BillLine title={t('cards.openBill')} bill={card.openBill} /> : null}
      {card.lastBill ? <BillLine title={t('cards.lastBill')} bill={card.lastBill} /> : null}
      {card.bestPurchaseDay !== null ? (
        <View
          style={{
            flexDirection: 'row',
            gap: space[2],
            padding: space[3],
            borderRadius: radius.sm,
            backgroundColor: colors.brandSoft,
          }}
        >
          <CalendarCheck size={16} color={colors.brand} strokeWidth={1.75} />
          <Text color="brand" style={{ flex: 1 }}>
            {t('cards.bestDay', { day: card.bestPurchaseDay })}{' '}
            {card.daysToPayToday !== null
              ? t('cards.bestDayHint', { count: card.daysToPayToday })
              : null}
          </Text>
        </View>
      ) : null}
      <Col gap={space[1]}>
        <Text variant="caption" color="inkMuted" upper>
          {t('cards.committed')}
        </Text>
        <Amount cents={card.committedCents} />
      </Col>
      {card.limitUsedCents !== null ? (
        <Col gap={space[1]}>
          <Text variant="caption" color="inkMuted" upper>
            {t('cards.limitUsed')}
          </Text>
          <Row gap={space[2]} wrap>
            <Amount cents={card.limitUsedCents} />
            {limit ? (
              <Text variant="caption" color="inkMuted">
                {t('cards.limitOf', { limit: formatMoney(limit, { hidden }) })}
              </Text>
            ) : null}
          </Row>
          {limit ? (
            <Meter value={card.limitUsedCents} max={limit} label={t('cards.limitUsed')} />
          ) : null}
        </Col>
      ) : null}
    </Card>
  );
}
