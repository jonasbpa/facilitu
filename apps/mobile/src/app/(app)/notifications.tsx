import { notificationsQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Notification } from '@facilitu/contracts';
import { formatDate, notificationMessage } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import {
  AlertTriangle,
  BadgePercent,
  CalendarClock,
  Copy,
  Gauge,
  KeyRound,
  TrendingUp,
} from 'lucide-react-native';
import { View } from 'react-native';

import {
  Button,
  Card,
  Col,
  Divider,
  EmptyState,
  ErrorNotice,
  Loading,
  Row,
  Screen,
  StatusPill,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

const icons = {
  BUDGET_WARNING: Gauge,
  BUDGET_EXCEEDED: AlertTriangle,
  DUPLICATE_CHARGE: Copy,
  PRICE_INCREASE: TrendingUp,
  FEE_CHARGED: BadgePercent,
  BILL_DUE: CalendarClock,
  CONSENT_EXPIRING: KeyRound,
} as const;

/** Danger for what costs money now, warning for what needs a look. */
const tones = {
  BUDGET_WARNING: 'warning',
  BUDGET_EXCEEDED: 'danger',
  DUPLICATE_CHARGE: 'danger',
  PRICE_INCREASE: 'warning',
  FEE_CHARGED: 'warning',
  BILL_DUE: 'warning',
  CONSENT_EXPIRING: 'warning',
} as const;

export default function NotificationsPage() {
  const t = useT();
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const queryClient = useQueryClient();
  const notifications = useQuery(notificationsQueryOptions(apiClient));
  const markAll = useMutation({
    mutationFn: () => apiClient.markNotificationsRead(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications() }),
  });
  const message = (notification: Notification) =>
    notificationMessage(t, notification.kind, notification.params, { hidden });
  const items = notifications.data?.items ?? [];

  return (
    <Screen>
      <Stack.Screen options={{ title: t('notifications.title') }} />
      {notifications.data && notifications.data.unreadCount > 0 ? (
        <Button variant="secondary" loading={markAll.isPending} onPress={() => markAll.mutate()}>
          {t('notifications.markAllRead')}
        </Button>
      ) : null}
      {notifications.isPending ? <Loading /> : null}
      {notifications.isError ? (
        <ErrorNotice
          message={errorMessage(t, notifications.error)}
          onRetry={() => void notifications.refetch()}
        />
      ) : null}
      {notifications.data && items.length === 0 ? (
        <EmptyState title={t('notifications.title')} body={t('notifications.empty')} />
      ) : null}
      {items.length > 0 ? (
        <Card gap={0}>
          {items.map((notification, index) => {
            const Icon = icons[notification.kind];
            return (
              <View key={notification.id}>
                {index > 0 ? <Divider /> : null}
                <Row align="flex-start" gap={space[3]} style={{ paddingVertical: space[3] }}>
                  <Icon size={20} color={colors[tones[notification.kind]]} strokeWidth={1.75} />
                  <Col gap={space[1]} style={{ flex: 1 }}>
                    <Text color={notification.read ? 'inkMuted' : 'ink'}>
                      {message(notification)}
                    </Text>
                    <Text variant="caption" color="inkMuted">
                      {formatDate(notification.createdAt, 'sentence')}
                    </Text>
                  </Col>
                  {notification.read ? null : (
                    <StatusPill tone="brand">{t('notifications.new')}</StatusPill>
                  )}
                </Row>
              </View>
            );
          })}
        </Card>
      ) : null}
    </Screen>
  );
}
