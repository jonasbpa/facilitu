import { netWorthQueryOptions } from '@facilitu/api-client';
import { formatMonth } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react-native';
import { Stack } from 'expo-router';
import { View } from 'react-native';

import { ChartFrame, LineChart, LineTable } from '@/components/charts';
import { Amount } from '@/components/money';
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
import { errorMessage, useT } from '@/lib/i18n';

export default function NetWorthPage() {
  const t = useT();
  const netWorth = useQuery(netWorthQueryOptions(apiClient));
  const title = <Stack.Screen options={{ title: t('netWorth.title') }} />;

  if (netWorth.isPending) {
    return (
      <Screen>
        {title}
        <Loading />
      </Screen>
    );
  }
  if (netWorth.isError) {
    return (
      <Screen>
        {title}
        <ErrorNotice
          message={errorMessage(t, netWorth.error)}
          onRetry={() => void netWorth.refetch()}
        />
      </Screen>
    );
  }
  const data = netWorth.data;
  const points = data.history.map((point) => ({
    key: point.month,
    label: formatMonth(point.month, 'short'),
    value: point.netCents,
  }));

  return (
    <Screen>
      {title}
      <Card gap={space[4]}>
        <Col gap={space[1]}>
          <Text variant="bodyStrong" color="inkMuted">
            {t('netWorth.net')}
          </Text>
          <Amount cents={data.netCents} display />
        </Col>
        <StatRow
          icon={ArrowDownLeft}
          tone="positive"
          label={t('netWorth.assets')}
          value={<Amount cents={data.assetsCents} />}
        />
        <StatRow
          icon={ArrowUpRight}
          tone="neutral"
          label={t('netWorth.liabilities')}
          value={<Amount cents={data.liabilitiesCents} />}
        />
        <Text variant="caption" color="inkMuted">
          {t('netWorth.privateNote')}
        </Text>
      </Card>
      <Card>
        <ChartFrame
          title={t('netWorth.history')}
          table={
            <LineTable
              points={points}
              firstColumn={t('charts.month')}
              valueColumn={t('netWorth.net')}
            />
          }
        >
          {points.length > 1 ? (
            <LineChart
              points={points}
              label={t('netWorth.history')}
              tickEvery={Math.ceil(points.length / 4)}
            />
          ) : (
            <Text color="inkMuted">{t('netWorth.historyEmpty')}</Text>
          )}
        </ChartFrame>
      </Card>
      <Card gap={0}>
        <Text variant="heading" style={{ paddingBottom: space[2] }}>
          {t('netWorth.byType')}
        </Text>
        {data.byType.map((row, index) => (
          <View key={row.type}>
            {index > 0 ? <Divider /> : null}
            <Col gap={space[1]} style={{ paddingVertical: space[2] }}>
              <Text variant="bodyStrong">{t(`accounts.types.${row.type}`)}</Text>
              <Row justify="space-between">
                <Text color="inkMuted">{t('netWorth.assets')}</Text>
                <Amount cents={row.assetsCents} />
              </Row>
              <Row justify="space-between">
                <Text color="inkMuted">{t('netWorth.liabilities')}</Text>
                <Amount cents={row.liabilitiesCents} />
              </Row>
            </Col>
          </View>
        ))}
      </Card>
    </Screen>
  );
}
