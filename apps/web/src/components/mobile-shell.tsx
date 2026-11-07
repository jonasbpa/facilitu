import { Link, useCanGoBack, useRouter } from '@tanstack/react-router';
import {
  ArrowLeft,
  ArrowLeftRight,
  Bell,
  CreditCard,
  Eye,
  EyeOff,
  LayoutDashboard,
  type LucideIcon,
  Menu,
  Target,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { cx, focusRing } from '../lib/cx';
import { useHideValues } from '../lib/hide-values-context';
import {
  fallbackTitle,
  isTabRoot,
  normalize,
  parentOf,
  type TabTo,
  type TitleKey,
} from '../lib/mobile-routes';
import { IconButton } from './ui';

const tabs: { to: TabTo; label: TitleKey; icon: LucideIcon }[] = [
  { to: '/', label: 'nav.overview', icon: LayoutDashboard },
  { to: '/transactions', label: 'nav.transactions', icon: ArrowLeftRight },
  { to: '/cards', label: 'nav.cards', icon: CreditCard },
  { to: '/plan', label: 'mobile.plan', icon: Target },
  { to: '/more', label: 'mobile.more', icon: Menu },
];

/**
 * The phone header, matching the Android app: on a tab, the title with "ocultar valores" and the
 * alerts bell; on an inner screen, a back arrow and the title.
 */
export function MobileTopBar({
  pathname,
  title,
  unread,
}: {
  pathname: string;
  title: string | null;
  unread: number;
}) {
  const { t } = useTranslation('common');
  const { hidden, toggle } = useHideValues();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const root = isTabRoot(pathname);

  function back() {
    if (canGoBack) router.history.back();
    else void router.navigate({ to: parentOf(normalize(pathname)) });
  }

  return (
    <>
      {/* The notch strip stays opaque while the page scrolls under the bar. */}
      <div
        aria-hidden
        className="fixed inset-x-0 top-0 z-30 h-[env(safe-area-inset-top)] bg-surface md:hidden"
      />
      <header
        data-mobile-topbar
        className="sticky top-[env(safe-area-inset-top)] z-30 flex h-14 items-center gap-1 bg-surface px-2 md:hidden"
      >
        {root ? null : (
          <IconButton label={t('nav.back')} onClick={back}>
            <ArrowLeft aria-hidden className="size-5" strokeWidth={1.75} />
          </IconButton>
        )}
        <p
          className={cx(
            'min-w-0 flex-1 truncate font-display text-heading font-semibold text-ink',
            root && 'pl-2',
          )}
        >
          {title ?? t(fallbackTitle(normalize(pathname)))}
        </p>
        {root ? (
          <>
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
            <Link
              to="/notifications"
              aria-label={
                unread > 0 ? t('notifications.unread', { count: unread }) : t('nav.notifications')
              }
              className={cx(
                'relative inline-flex size-10 items-center justify-center rounded-md text-ink-muted',
                focusRing,
              )}
            >
              <Bell aria-hidden className="size-5" strokeWidth={1.75} />
              {unread > 0 ? (
                <span
                  aria-hidden
                  className="absolute top-1 right-1 min-w-4 rounded-full bg-danger px-1 text-center text-[10px] leading-4 font-semibold text-on-danger tabular-nums"
                >
                  {unread > 99 ? '99+' : unread}
                </span>
              ) : null}
            </Link>
          </>
        ) : null}
      </header>
    </>
  );
}

/** The phone tab bar: the same five tabs as the Android app. */
export function MobileTabBar() {
  const { t } = useTranslation('common');
  return (
    <nav
      data-mobile-tabbar
      aria-label={t('nav.menu')}
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface-raised pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="flex h-16 pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
        {tabs.map(({ to, label, icon: Icon }) => (
          <li key={to} className="flex-1">
            <Link
              to={to}
              activeOptions={{ exact: true }}
              className={cx(
                'flex h-full flex-col items-center justify-center gap-1 text-[11px] leading-4 font-medium text-ink-muted',
                'data-[status=active]:text-brand',
                focusRing,
              )}
            >
              <Icon aria-hidden className="size-[22px]" strokeWidth={1.75} />
              {t(label)}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
