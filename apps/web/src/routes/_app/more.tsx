import { meQueryOptions } from '@facilitu/api-client';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Check, FileUp, Landmark, LogOut, Plus, Settings, Tags } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { NavList } from '../../components/nav-list';
import { NewHouseholdDialog } from '../../components/new-household-dialog';
import { Avatar, Cover } from '../../components/photo';
import { Button, Card, PageHeader } from '../../components/ui';
import { cx, focusRing } from '../../lib/cx';
import { useSessionActions } from '../../lib/session-actions';

export const Route = createFileRoute('/_app/more')({
  component: MorePage,
});

/** The phone's "Mais" tab: who is signed in, the households, and the remaining screens. */
function MorePage() {
  const { t } = useTranslation('common');
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const { logout, switchWorkspace } = useSessionActions();
  const [creatingHousehold, setCreatingHousehold] = useState(false);

  return (
    <>
      <PageHeader title={t('mobile.more')} />
      <Card className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Avatar name={me.user.name || me.user.email} imageId={me.user.avatarId} tone="brand" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-strong text-ink">{me.user.name}</span>
            <span className="truncate text-caption text-ink-muted normal-case">
              {me.user.email}
            </span>
          </div>
        </div>
        <div aria-hidden className="border-t border-line" />
        <h2 className="text-caption text-ink-muted uppercase">{t('nav.households')}</h2>
        <ul className="flex flex-col gap-1">
          {me.workspaces.map((workspace) => {
            const active = workspace.id === me.workspace?.id;
            return (
              <li key={workspace.id}>
                <button
                  type="button"
                  aria-pressed={active}
                  disabled={active || switchWorkspace.isPending}
                  onClick={() => switchWorkspace.mutate(workspace.id)}
                  className={cx(
                    'flex w-full items-center gap-3 rounded-sm py-1 text-left text-body text-ink',
                    'disabled:cursor-default',
                    focusRing,
                  )}
                >
                  {/* The banner as a thumbnail, the household photo on top of it. */}
                  <Cover
                    imageId={workspace.coverId}
                    className="flex h-11 w-18 shrink-0 items-end rounded-sm p-1"
                  >
                    <Avatar
                      name={workspace.name}
                      imageId={workspace.avatarId}
                      size="xs"
                      tone="neutral"
                      className="relative ring-2 ring-surface-raised"
                    />
                  </Cover>
                  <span className="min-w-0 flex-1 truncate">{workspace.name}</span>
                  {active ? <Check aria-hidden className="size-[18px] text-brand" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
        <div>
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus aria-hidden className="size-4" />}
            onClick={() => setCreatingHousehold(true)}
          >
            {t('nav.createHousehold')}
          </Button>
        </div>
      </Card>
      <NavList
        label={t('nav.groups.money')}
        items={[{ to: '/accounts', label: t('nav.accounts'), icon: Landmark }]}
      />
      <NavList
        label={t('nav.groups.setup')}
        items={[
          { to: '/categories', label: t('nav.categories'), icon: Tags },
          { to: '/import', label: t('nav.import'), icon: FileUp },
          { to: '/settings', label: t('nav.settings'), icon: Settings },
        ]}
      />
      <Button
        variant="dangerGhost"
        icon={<LogOut aria-hidden className="size-4" />}
        loading={logout.isPending}
        onClick={() => logout.mutate()}
      >
        {t('nav.logout')}
      </Button>
      {creatingHousehold ? (
        <NewHouseholdDialog
          onClose={() => setCreatingHousehold(false)}
          onCreated={(workspaceId) => switchWorkspace.mutate(workspaceId)}
        />
      ) : null}
    </>
  );
}
