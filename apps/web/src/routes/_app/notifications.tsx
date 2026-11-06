import { notificationsQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Notification } from '@facilitu/contracts';
import { formatDate, notificationMessage } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import {
  AlertTriangle,
  BadgePercent,
  CalendarClock,
  Copy,
  Gauge,
  KeyRound,
  TrendingUp,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import {
  Button,
  Card,
  EmptyState,
  Loading,
  Notice,
  PageHeader,
  StatusPill,
} from '../../components/ui';
import { cx } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { useHideValues } from '../../lib/hide-values-context';

export const Route = createFileRoute('/_app/notifications')({
  component: NotificationsPage,
});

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
  BUDGET_WARNING: 'text-warning',
  BUDGET_EXCEEDED: 'text-danger',
  DUPLICATE_CHARGE: 'text-danger',
  PRICE_INCREASE: 'text-warning',
  FEE_CHARGED: 'text-warning',
  BILL_DUE: 'text-warning',
  CONSENT_EXPIRING: 'text-warning',
} as const;

function NotificationsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const queryClient = useQueryClient();
  const notifications = useQuery(notificationsQueryOptions(apiClient));
  const markAll = useMutation({
    mutationFn: () => apiClient.markNotificationsRead(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications() }),
  });
  const message = (notification: Notification) =>
    notificationMessage(t, notification.kind, notification.params, { hidden });

  return (
    <>
      <PageHeader
        title={t('notifications.title')}
        actions={
          notifications.data && notifications.data.unreadCount > 0 ? (
            <Button
              variant="secondary"
              loading={markAll.isPending}
              onClick={() => markAll.mutate()}
            >
              {t('notifications.markAllRead')}
            </Button>
          ) : null
        }
      />
      {notifications.isPending ? <Loading /> : null}
      {notifications.isError ? (
        <Notice tone="danger">{errorMessage(t, notifications.error)}</Notice>
      ) : null}
      {notifications.data && notifications.data.items.length === 0 ? (
        <EmptyState title={t('notifications.title')} body={t('notifications.empty')} />
      ) : null}
      {notifications.data && notifications.data.items.length > 0 ? (
        <Card>
          <ul className="flex flex-col divide-y divide-line">
            {notifications.data.items.map((notification) => {
              const Icon = icons[notification.kind];
              return (
                <li key={notification.id} className="flex items-start gap-3 py-3">
                  <Icon
                    aria-hidden
                    className={cx('mt-0.5 size-5 shrink-0', tones[notification.kind])}
                    strokeWidth={1.75}
                  />
                  <span className="flex min-w-0 flex-1 flex-col gap-1">
                    <span className={notification.read ? 'text-ink-muted' : 'text-ink'}>
                      {message(notification)}
                    </span>
                    <span className="text-caption text-ink-muted normal-case">
                      {formatDate(notification.createdAt, 'sentence')}
                    </span>
                  </span>
                  {notification.read ? null : (
                    <StatusPill tone="brand">{t('notifications.new')}</StatusPill>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
