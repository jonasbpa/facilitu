import type { MeResponse } from '@facilitu/contracts';
import * as Popover from '@radix-ui/react-popover';
import { Link } from '@tanstack/react-router';
import {
  ArrowLeftRight,
  Bell,
  Check,
  ChartLine,
  ChevronsUpDown,
  CreditCard,
  Eye,
  EyeOff,
  FileText,
  FileUp,
  Gauge,
  Landmark,
  LayoutDashboard,
  LogOut,
  type LucideIcon,
  MessageCircle,
  MoreVertical,
  PanelLeft,
  Plus,
  Receipt,
  Scale,
  Settings,
  Tags,
  Target,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { cx, focusRing } from '../lib/cx';
import { useHideValues } from '../lib/hide-values-context';
import { Avatar, Cover } from './photo';
import { IconButton } from './ui';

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
  | '/settings';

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

/** One or two letters for an avatar: first and last word of the name. */
const menuStyles =
  'z-50 flex min-w-56 flex-col gap-0.5 rounded-md border border-line bg-surface-raised p-1 text-ink shadow-lg';
const menuItem = cx(
  'flex h-9 w-full items-center gap-2 rounded-sm px-2 text-left text-body text-ink hover:bg-surface-sunken',
  focusRing,
);

function NavItem({
  to,
  icon: Icon,
  label,
  exact = false,
  collapsed,
  badge,
}: {
  to: NavTo | '/notifications';
  icon: LucideIcon;
  label: string;
  exact?: boolean;
  collapsed: boolean;
  badge?: ReactNode;
}) {
  return (
    <Link
      to={to}
      activeOptions={{ exact }}
      title={collapsed ? label : undefined}
      aria-label={collapsed ? label : undefined}
      className={cx(
        'relative flex h-8 items-center gap-2.5 rounded-md whitespace-nowrap text-ink-muted transition-colors',
        'hover:bg-surface hover:text-ink',
        'data-[status=active]:bg-surface-raised data-[status=active]:font-medium data-[status=active]:text-ink',
        collapsed ? 'w-8 justify-center md:w-9' : 'px-2.5',
        focusRing,
      )}
    >
      <Icon aria-hidden className="size-[18px] shrink-0" strokeWidth={1.75} />
      {collapsed ? null : <span className="flex-1">{label}</span>}
      {badge}
    </Link>
  );
}

export function Sidebar({
  me,
  unread,
  collapsed,
  onCollapsedChange,
  onSwitchWorkspace,
  onCreateWorkspace,
  onLogout,
}: {
  me: MeResponse;
  unread: number;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  onSwitchWorkspace: (workspaceId: string) => void;
  onCreateWorkspace: () => void;
  onLogout: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden, toggle } = useHideValues();
  const [householdOpen, setHouseholdOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const household = me.workspace?.name ?? '';

  const unreadBadge =
    unread > 0 ? (
      <span
        className={cx(
          'rounded-full bg-danger text-[11px] leading-4 font-semibold text-on-danger tabular-nums',
          collapsed ? 'absolute -top-0.5 -right-0.5 min-w-4 px-1' : 'px-1.5',
        )}
      >
        <span className="sr-only">{t('notifications.unread', { count: unread })}</span>
        <span aria-hidden>{unread}</span>
      </span>
    ) : null;

  return (
    <aside
      className={cx(
        'flex shrink-0 flex-col gap-4 px-3 pt-4 pb-3',
        'md:sticky md:top-0 md:h-(--app-height)',
        collapsed ? 'md:w-[60px] md:items-center md:px-2' : 'md:w-60',
      )}
    >
      {/* Wordmark and the screen-wide actions. */}
      <div
        className={cx(
          'flex items-center gap-1',
          collapsed ? 'md:flex-col md:gap-2' : 'justify-between pl-1.5',
        )}
      >
        <Link
          to="/"
          className={cx('rounded-sm font-display text-heading font-bold text-brand', focusRing)}
        >
          {collapsed ? <span className="hidden md:inline">F</span> : null}
          <span className={collapsed ? 'md:hidden' : undefined}>{t('app.name')}</span>
        </Link>
        <div className={cx('flex items-center gap-0.5', collapsed && 'md:flex-col')}>
          <span className="hidden md:contents">
            <IconButton
              size="sm"
              label={collapsed ? t('nav.expand') : t('nav.collapse')}
              onClick={() => onCollapsedChange(!collapsed)}
              className="size-8"
            >
              <PanelLeft aria-hidden className="size-[18px]" strokeWidth={1.75} />
            </IconButton>
          </span>
          <IconButton
            size="sm"
            label={hidden ? t('nav.showValues') : t('nav.hideValues')}
            onClick={toggle}
            aria-pressed={hidden}
            className="size-8"
          >
            {hidden ? (
              <EyeOff aria-hidden className="size-[18px]" strokeWidth={1.75} />
            ) : (
              <Eye aria-hidden className="size-[18px]" strokeWidth={1.75} />
            )}
          </IconButton>
          <Link
            to="/notifications"
            aria-label={t('nav.notifications')}
            title={t('nav.notifications')}
            className={cx(
              'relative inline-flex size-8 items-center justify-center rounded-md text-ink-muted transition-colors',
              'hover:bg-surface-sunken hover:text-ink data-[status=active]:bg-surface-raised data-[status=active]:text-ink',
              focusRing,
            )}
          >
            <Bell aria-hidden className="size-[18px]" strokeWidth={1.75} />
            {unread > 0 ? (
              <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-danger px-1 text-[11px] leading-4 font-semibold text-on-danger tabular-nums">
                <span className="sr-only">{t('notifications.unread', { count: unread })}</span>
                <span aria-hidden>{unread}</span>
              </span>
            ) : null}
          </Link>
        </div>
      </div>

      {/* Household switcher: a pill like a project picker. */}
      <Popover.Root open={householdOpen} onOpenChange={setHouseholdOpen}>
        <Popover.Trigger
          aria-label={t('nav.household')}
          title={collapsed ? household : undefined}
          className={cx(
            'flex h-10 items-center gap-2 rounded-full border border-line bg-surface text-left transition-colors',
            'hover:border-line-strong',
            collapsed ? 'w-10 justify-center md:w-10' : 'w-full pr-3 pl-2',
            focusRing,
          )}
        >
          <Avatar
            name={household}
            imageId={me.workspace?.avatarId ?? null}
            size="xs"
            tone="brand"
          />
          {collapsed ? null : (
            <>
              <span className="min-w-0 flex-1 truncate text-body-strong text-ink">{household}</span>
              <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-ink-muted" />
            </>
          )}
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="start" sideOffset={6} collisionPadding={8} className={menuStyles}>
            <p className="px-2 pt-1.5 pb-1 text-caption text-ink-muted uppercase">
              {t('nav.households')}
            </p>
            {me.workspaces.map((workspace) => (
              <button
                key={workspace.id}
                type="button"
                className={cx(menuItem, 'h-12')}
                onClick={() => {
                  setHouseholdOpen(false);
                  if (workspace.id !== me.workspace?.id) onSwitchWorkspace(workspace.id);
                }}
              >
                {/* The banner as a thumbnail, the household photo on top of it. */}
                <Cover
                  imageId={workspace.coverId}
                  className="flex h-9 w-14 shrink-0 items-end rounded-sm p-1"
                >
                  <Avatar
                    name={workspace.name}
                    imageId={workspace.avatarId}
                    size="xs"
                    tone="neutral"
                    className="relative ring-2 ring-surface-raised"
                  />
                </Cover>
                <span className="flex-1 truncate">{workspace.name}</span>
                {workspace.id === me.workspace?.id ? (
                  <Check aria-hidden className="size-4 text-brand" />
                ) : null}
              </button>
            ))}
            <div aria-hidden className="my-0.5 border-t border-line" />
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                setHouseholdOpen(false);
                onCreateWorkspace();
              }}
            >
              <span className="grid size-6 shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-ink-muted">
                <Plus aria-hidden className="size-3.5" />
              </span>
              <span className="flex-1 truncate">{t('nav.createHousehold')}</span>
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>

      <nav
        aria-label={t('nav.menu')}
        className={cx(
          'min-h-0 flex-1 overflow-x-auto md:-mx-1 md:overflow-x-visible md:overflow-y-auto md:px-1',
        )}
      >
        <ul className="flex gap-1 md:flex-col md:gap-4">
          {navGroups.map((group) => (
            <li key={group.key} className="contents md:block">
              {collapsed ? null : (
                <p className="hidden px-2.5 pb-1.5 text-[11px] leading-4 font-semibold tracking-[0.08em] text-ink-muted uppercase md:block">
                  {t(`nav.groups.${group.key}`)}
                </p>
              )}
              <ul className="contents md:flex md:flex-col md:gap-0.5">
                {group.items.map(({ to, key, icon }) => (
                  <li key={to}>
                    <NavItem
                      to={to}
                      icon={icon}
                      label={t(`nav.${key}`)}
                      exact={to === '/'}
                      collapsed={collapsed}
                    />
                  </li>
                ))}
              </ul>
            </li>
          ))}
          <li className="md:hidden">
            <NavItem
              to="/notifications"
              icon={Bell}
              label={t('nav.notifications')}
              collapsed={false}
              badge={unreadBadge}
            />
          </li>
        </ul>
      </nav>

      {/* Who is signed in, with the account actions behind the kebab. */}
      <Popover.Root open={accountOpen} onOpenChange={setAccountOpen}>
        <div className={cx('flex items-center gap-2', collapsed ? 'md:flex-col' : 'pl-1.5')}>
          <Avatar
            name={me.user.name || me.user.email}
            imageId={me.user.avatarId}
            size="xs"
            tone="brand"
          />
          <div className={cx('flex min-w-0 flex-1 flex-col', collapsed && 'md:hidden')}>
            <span className="truncate text-body-strong text-ink">{me.user.name}</span>
            <span className="truncate text-caption text-ink-muted normal-case">
              {me.user.email}
            </span>
          </div>
          <Popover.Trigger asChild>
            <IconButton size="sm" label={t('nav.account')} className="size-8">
              <MoreVertical aria-hidden className="size-[18px]" strokeWidth={1.75} />
            </IconButton>
          </Popover.Trigger>
        </div>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="end"
            sideOffset={6}
            collisionPadding={8}
            className={menuStyles}
          >
            <Link to="/settings" className={menuItem} onClick={() => setAccountOpen(false)}>
              <Settings aria-hidden className="size-4 text-ink-muted" />
              {t('nav.settings')}
            </Link>
            <button
              type="button"
              className={menuItem}
              onClick={() => {
                setAccountOpen(false);
                onLogout();
              }}
            >
              <LogOut aria-hidden className="size-4 text-ink-muted" />
              {t('nav.logout')}
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </aside>
  );
}
