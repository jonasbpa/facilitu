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
  type LucideIcon,
} from 'lucide-react';
import { type ReactNode, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient, onSessionExpired } from '../api';
import { IconButton, Notice, Select, SelectItem } from '../components/ui';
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

type NavTo =
  | '/'
  | '/accounts'
  | '/transactions'
  | '/cards'
  | '/budgets'
  | '/goals'
  | '/forecast'
  | '/net-worth'
  | '/report'
  | '/irpf'
  | '/assistant'
  | '/categories'
  | '/import'
  | '/settings'
  | '/notifications';

type NavKey =
  | 'overview'
  | 'accounts'
  | 'transactions'
  | 'cards'
  | 'budgets'
  | 'goals'
  | 'forecast'
  | 'netWorth'
  | 'report'
  | 'irpf'
  | 'assistant'
  | 'categories'
  | 'import'
  | 'settings';

interface NavGroup {
  key: 'money' | 'planning' | 'insights' | 'setup';
  items: { to: NavTo; key: NavKey; icon: LucideIcon }[];
}

const navGroups: NavGroup[] = [
  {
    key: 'money',
    items: [
      { to: '/', key: 'overview', icon: LayoutDashboard },
      { to: '/accounts', key: 'accounts', icon: Landmark },
      { to: '/transactions', key: 'transactions', icon: ArrowLeftRight },
      { to: '/cards', key: 'cards', icon: CreditCard },
    ],
  },
  {
    key: 'planning',
    items: [
      { to: '/budgets', key: 'budgets', icon: Gauge },
      { to: '/goals', key: 'goals', icon: Target },
      { to: '/forecast', key: 'forecast', icon: ChartLine },
      { to: '/net-worth', key: 'netWorth', icon: Scale },
    ],
  },
  {
    key: 'insights',
    items: [
      { to: '/report', key: 'report', icon: FileText },
      { to: '/irpf', key: 'irpf', icon: Receipt },
      { to: '/assistant', key: 'assistant', icon: MessageCircle },
    ],
  },
  {
    key: 'setup',
    items: [
      { to: '/categories', key: 'categories', icon: Tags },
      { to: '/import', key: 'import', icon: FileUp },
      { to: '/settings', key: 'settings', icon: Settings },
    ],
  },
];

/** One or two letters for the avatar: first and last word of the name. */
function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? '') : '';
  return first + last || '?';
}

function NavLink({
  to,
  icon: Icon,
  label,
  exact = false,
  children,
}: {
  to: NavTo;
  icon: LucideIcon;
  label: string;
  exact?: boolean;
  children?: ReactNode;
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact }}
      className={cx(
        'flex h-8 items-center gap-3 rounded-md px-3 whitespace-nowrap text-ink-muted transition-colors',
        'hover:bg-surface-sunken hover:text-ink',
        'data-[status=active]:bg-brand-soft data-[status=active]:font-medium data-[status=active]:text-brand',
        focusRing,
      )}
    >
      <Icon aria-hidden className="size-5 shrink-0" strokeWidth={1.75} />
      <span className="flex-1">{label}</span>
      {children}
    </Link>
  );
}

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
      <div className="min-h-dvh md:flex">
        <aside
          className={cx(
            'flex shrink-0 flex-col border-b border-line bg-surface-raised',
            'md:sticky md:top-0 md:h-dvh md:w-64 md:border-r md:border-b-0',
          )}
        >
          <div className="flex items-center justify-between gap-2 px-4 pt-5 pb-3">
            <Link
              to="/"
              className={cx('rounded-sm font-display text-heading font-bold text-brand', focusRing)}
            >
              {t('app.name')}
            </Link>
            <IconButton
              label={hidden ? t('nav.showValues') : t('nav.hideValues')}
              onClick={toggle}
              aria-pressed={hidden}
            >
              {hidden ? (
                <EyeOff aria-hidden className="size-5" strokeWidth={1.75} />
              ) : (
                <Eye aria-hidden className="size-5" strokeWidth={1.75} />
              )}
            </IconButton>
          </div>
          <div className="px-4 pb-3">
            {me.workspaces.length > 1 ? (
              <Select
                size="sm"
                label={t('nav.household')}
                value={me.workspace?.id ?? ''}
                onValueChange={(value) => switchWorkspace.mutate(value)}
                className="w-full"
              >
                {me.workspaces.map((workspace) => (
                  <SelectItem key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </SelectItem>
                ))}
              </Select>
            ) : (
              <p className="truncate text-caption text-ink-muted uppercase">{me.workspace?.name}</p>
            )}
          </div>
          <nav
            aria-label={t('nav.menu')}
            className="min-h-0 flex-1 overflow-x-auto px-3 pb-3 md:overflow-x-visible md:overflow-y-auto"
          >
            <ul className="flex gap-1 md:flex-col md:gap-0.5">
              <li>
                <NavLink to="/notifications" icon={Bell} label={t('nav.notifications')}>
                  {unread > 0 ? (
                    <span className="rounded-full bg-danger px-2 text-caption text-on-danger tabular-nums">
                      <span className="sr-only">
                        {t('notifications.unread', { count: unread })}
                      </span>
                      <span aria-hidden>{unread}</span>
                    </span>
                  ) : null}
                </NavLink>
              </li>
              {navGroups.map((group) => (
                <li key={group.key} className="contents md:block">
                  <p className="hidden px-3 pt-3 pb-1 text-caption text-ink-muted uppercase md:block">
                    {t(`nav.groups.${group.key}`)}
                  </p>
                  <ul className="contents md:flex md:flex-col md:gap-0.5">
                    {group.items.map(({ to, key, icon }) => (
                      <li key={to}>
                        <NavLink to={to} icon={icon} label={t(`nav.${key}`)} exact={to === '/'} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </nav>
          <div className="flex items-center gap-3 border-t border-line px-4 py-3">
            <span
              aria-hidden
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-caption text-brand uppercase"
            >
              {initials(me.user.name || me.user.email)}
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-body-strong text-ink">{me.user.name}</span>
              <span className="truncate text-caption text-ink-muted normal-case">
                {me.user.email}
              </span>
            </div>
            <IconButton
              label={t('nav.logout')}
              onClick={() => logout.mutate()}
              disabled={logout.isPending}
            >
              <LogOut aria-hidden className="size-5" strokeWidth={1.75} />
            </IconButton>
          </div>
        </aside>
        <main className="mx-auto flex w-full max-w-6xl min-w-0 flex-1 flex-col gap-6 px-4 py-6 md:px-8 md:py-8">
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
