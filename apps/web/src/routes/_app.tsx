import { isApiError, meQueryOptions, notificationsQueryOptions } from '@facilitu/api-client';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import {
  createFileRoute,
  Outlet,
  redirect,
  useNavigate,
  useRouterState,
} from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient, onSessionExpired } from '../api';
import { AssistantWidget } from '../components/assistant-widget';
import { MobileTabBar, MobileTopBar } from '../components/mobile-shell';
import { NewHouseholdDialog } from '../components/new-household-dialog';
import { Sidebar } from '../components/sidebar';
import { Notice } from '../components/ui';
import { AssistantStateContext } from '../lib/assistant-state';
import { cx, focusRing } from '../lib/cx';
import { HideValuesProvider } from '../lib/hide-values';
import { isTabRoot } from '../lib/mobile-routes';
import { PageTitleContext } from '../lib/page-title';
import { useRealtime } from '../lib/realtime';
import { RealtimeStatusContext } from '../lib/realtime-status';
import { useSessionActions } from '../lib/session-actions';
import { useSidebarCollapsed } from '../lib/sidebar-collapsed';
import { useWebPushSession } from '../lib/web-push';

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
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const syncing = useRealtime(me.workspace?.id ?? null, me.user.id);
  useWebPushSession(me.user.notifyByPush);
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

  const { logout, switchWorkspace } = useSessionActions();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const tabRoot = isTabRoot(pathname);
  const [pageTitle, setPageTitle] = useState<string | null>(null);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const assistant = useMemo(() => ({ conversationId, setConversationId }), [conversationId]);
  const [creatingHousehold, setCreatingHousehold] = useState(false);
  const resend = useMutation({ mutationFn: () => apiClient.resendVerification() });

  return (
    <RealtimeStatusContext value={syncing}>
      <PageTitleContext value={setPageTitle}>
        <AssistantStateContext value={assistant}>
          <div className="min-h-(--app-height) bg-surface md:flex md:bg-surface-sunken">
            <Sidebar
              me={me}
              unread={unread}
              collapsed={collapsed}
              onCollapsedChange={setCollapsed}
              onSwitchWorkspace={(workspaceId) => switchWorkspace.mutate(workspaceId)}
              onCreateWorkspace={() => setCreatingHousehold(true)}
              onLogout={() => logout.mutate()}
            />
            <MobileTopBar pathname={pathname} title={pageTitle} unread={unread} />
            <div className="min-w-0 flex-1 md:py-2 md:pr-2">
              <main
                className={cx(
                  'bg-surface md:h-[calc(var(--app-height)-1rem)] md:overflow-y-auto md:rounded-lg md:border md:border-line',
                  tabRoot && 'max-md:pb-16',
                )}
              >
                <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 pt-2 pb-6 md:px-8 md:py-8">
                  {/* Phones show it on the overview only, like the Android app. */}
                  {!me.user.emailVerified ? (
                    <div className={pathname === '/' ? undefined : 'max-md:hidden'}>
                      <Notice tone="warning">
                        {resend.isSuccess
                          ? t('auth.verifyBanner.sent')
                          : t('auth.verifyBanner.text')}{' '}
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
                    </div>
                  ) : null}
                  {me.workspace ? (
                    <Outlet />
                  ) : (
                    <Notice tone="warning">{t('errors:NO_WORKSPACE')}</Notice>
                  )}
                </div>
              </main>
            </div>
            {tabRoot ? <MobileTabBar /> : null}
            {me.workspace ? (
              <AssistantWidget key={me.workspace.id} role={me.workspace.role} pathname={pathname} />
            ) : null}
          </div>
        </AssistantStateContext>
      </PageTitleContext>
      {creatingHousehold ? (
        <NewHouseholdDialog
          onClose={() => setCreatingHousehold(false)}
          onCreated={(workspaceId) => switchWorkspace.mutate(workspaceId)}
        />
      ) : null}
    </RealtimeStatusContext>
  );
}
