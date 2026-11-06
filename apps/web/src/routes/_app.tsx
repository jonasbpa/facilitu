import {
  isApiError,
  meQueryOptions,
  notificationsQueryOptions,
  queryKeys,
} from '@facilitu/api-client';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, Outlet, redirect, useNavigate } from '@tanstack/react-router';
import {
  ArrowLeftRight,
  Bell,
  FileText,
  Receipt,
  ChartLine,
  CreditCard,
  Gauge,
  Eye,
  EyeOff,
  FileUp,
  Landmark,
  LayoutDashboard,
  LogOut,
  MessageCircle,
  Scale,
  Settings,
  Tags,
  Target,
} from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient, onSessionExpired } from '../api';
import { Button, CompactSelect, Notice } from '../components/ui';
import { cx, focusRing } from '../lib/cx';
import { HideValuesProvider } from '../lib/hide-values';
import { useHideValues } from '../lib/hide-values-context';
import { useRealtime } from '../lib/realtime';
import { RealtimeStatusContext } from '../lib/realtime-status';

/** Every page under this layout needs a session; without one, go to the login. */
export const Route = createFileRoute('/_app')({
  beforeLoad: async ({ context, location }) => {
    try {
      await context.queryClient.ensureQueryData(meQueryOptions(apiClient));
    } catch (error) {
      if (isApiError(error) && error.status === 401) {
        throw redirect({ to: '/login', search: { redirect: location.href } });
      }
      throw error;
    }
  },
  component: AppLayout,
});

const navItems = [
  { to: '/', key: 'overview', icon: LayoutDashboard },
  { to: '/accounts', key: 'accounts', icon: Landmark },
  { to: '/transactions', key: 'transactions', icon: ArrowLeftRight },
  { to: '/cards', key: 'cards', icon: CreditCard },
  { to: '/budgets', key: 'budgets', icon: Gauge },
  { to: '/goals', key: 'goals', icon: Target },
  { to: '/forecast', key: 'forecast', icon: ChartLine },
  { to: '/net-worth', key: 'netWorth', icon: Scale },
  { to: '/report', key: 'report', icon: FileText },
  { to: '/irpf', key: 'irpf', icon: Receipt },
  { to: '/assistant', key: 'assistant', icon: MessageCircle },
  { to: '/categories', key: 'categories', icon: Tags },
  { to: '/import', key: 'import', icon: FileUp },
  { to: '/settings', key: 'settings', icon: Settings },
] as const;

function AppLayout() {
  return (
    <HideValuesProvider>
      <Shell />
    </HideValuesProvider>
  );
}

function Shell() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const { hidden, toggle } = useHideValues();
  const syncing = useRealtime(me.workspace?.id ?? null, me.user.id);
  const notifications = useQuery({
    ...notificationsQueryOptions(apiClient),
    enabled: me.workspace !== null,
  });
  const unread = notifications.data?.unreadCount ?? 0;

  useEffect(
    () =>
      onSessionExpired(() => {
        queryClient.clear();
        void navigate({ to: '/login' });
      }),
    [navigate, queryClient],
  );

  const logout = useMutation({
    mutationFn: () => apiClient.logout(),
    onSettled: async () => {
      queryClient.clear();
      await navigate({ to: '/login' });
    },
  });
  const switchWorkspace = useMutation({
    mutationFn: (workspaceId: string) => apiClient.switchWorkspace(workspaceId),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    },
  });
  const resend = useMutation({ mutationFn: () => apiClient.resendVerification() });

  return (
    <RealtimeStatusContext value={syncing}>
      <div className="mx-auto flex min-h-dvh w-full max-w-6xl flex-col gap-8 px-4 py-6 md:flex-row">
        <aside className="flex shrink-0 flex-col gap-6 md:w-56">
          <div className="flex items-center justify-between gap-2">
            <Link
              to="/"
              className={cx('rounded-sm font-display text-heading font-bold text-brand', focusRing)}
            >
              {t('app.name')}
            </Link>
            <Button
              variant="ghost"
              size="sm"
              onClick={toggle}
              aria-pressed={hidden}
              icon={
                hidden ? (
                  <EyeOff aria-hidden className="size-4" />
                ) : (
                  <Eye aria-hidden className="size-4" />
                )
              }
            >
              {hidden ? t('nav.showValues') : t('nav.hideValues')}
            </Button>
          </div>
          {me.workspaces.length > 1 ? (
            <CompactSelect
              label={t('nav.household')}
              value={me.workspace?.id ?? ''}
              onChange={(event) => switchWorkspace.mutate(event.target.value)}
              className="w-full"
            >
              {me.workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </CompactSelect>
          ) : (
            <p className="text-caption text-ink-muted uppercase">{me.workspace?.name}</p>
          )}
          <Link
            to="/notifications"
            className={cx(
              'flex items-center gap-3 rounded-md px-3 py-2 text-ink-muted hover:bg-surface-sunken',
              'data-[status=active]:bg-brand-soft data-[status=active]:text-brand',
              focusRing,
            )}
          >
            <Bell aria-hidden className="size-5" strokeWidth={1.75} />
            <span className="flex-1">{t('nav.notifications')}</span>
            {unread > 0 ? (
              <span className="rounded-full bg-danger px-2 text-caption text-on-danger tabular-nums">
                <span className="sr-only">{t('notifications.unread', { count: unread })}</span>
                <span aria-hidden>{unread}</span>
              </span>
            ) : null}
          </Link>
          <nav aria-label={t('nav.menu')}>
            <ul className="flex gap-1 overflow-x-auto md:flex-col">
              {navItems.map(({ to, key, icon: Icon }) => (
                <li key={to}>
                  <Link
                    to={to}
                    activeOptions={{ exact: to === '/' }}
                    className={cx(
                      'flex items-center gap-3 rounded-md px-3 py-2 whitespace-nowrap text-ink-muted hover:bg-surface-sunken',
                      'data-[status=active]:bg-brand-soft data-[status=active]:text-brand',
                      focusRing,
                    )}
                  >
                    <Icon aria-hidden className="size-5" strokeWidth={1.75} />
                    {t(`nav.${key}`)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <div className="mt-auto flex flex-col gap-2">
            <p className="truncate text-caption text-ink-muted normal-case">{me.user.email}</p>
            <Button
              variant="secondary"
              size="sm"
              loading={logout.isPending}
              onClick={() => logout.mutate()}
              icon={<LogOut aria-hidden className="size-4" />}
            >
              {t('nav.logout')}
            </Button>
          </div>
        </aside>
        <main className="flex min-w-0 flex-1 flex-col gap-6">
          {!me.user.emailVerified ? (
            <Notice tone="warning">
              {resend.isSuccess ? t('auth.verifyBanner.sent') : t('auth.verifyBanner.text')}{' '}
              {resend.isSuccess ? null : (
                <button
                  type="button"
                  className={cx('rounded-sm underline underline-offset-4', focusRing)}
                  onClick={() => resend.mutate()}
                >
                  {t('auth.verifyBanner.resend')}
                </button>
              )}
            </Notice>
          ) : null}
          {me.workspace ? <Outlet /> : <Notice tone="warning">{t('errors:NO_WORKSPACE')}</Notice>}
        </main>
      </div>
    </RealtimeStatusContext>
  );
}
