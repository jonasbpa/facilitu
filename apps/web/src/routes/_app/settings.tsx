import {
  meQueryOptions,
  queryKeys,
  sessionsQueryOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import {
  hasRole,
  type OAuthProviderName,
  PASSWORD_MIN_LENGTH,
  type Role,
  roles,
  type WorkspacePhotoSlot,
} from '@facilitu/contracts';
import { describeUserAgent } from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import {
  Bell,
  Copy,
  House,
  type LucideIcon,
  Monitor,
  ShieldCheck,
  Smartphone,
  Sparkles,
  UserRound,
  Users,
} from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { AssistantSettings } from '../../components/assistant-settings';
import { InstanceSettings } from '../../components/instance-settings';
import { MfaSettings } from '../../components/mfa-settings';
import { ProviderMark } from '../../components/oauth-buttons';
import { PasskeySettings } from '../../components/passkeys';
import { Avatar, Cover, PhotoActions } from '../../components/photo';
import { SettingRow, SettingsSection } from '../../components/settings-layout';
import { WebPushSettings } from '../../components/web-push-settings';
import {
  Button,
  Loading,
  Notice,
  PageHeader,
  Select,
  SelectField,
  SelectItem,
  StatusPill,
  Switch,
  TextField,
} from '../../components/ui';
import { cx, focusRing } from '../../lib/cx';
import { type AppT, errorMessage, fieldErrors } from '../../lib/errors';

const sections = [
  'profile',
  'household',
  'members',
  'assistant',
  'notifications',
  'security',
  'instance',
] as const;
type Section = (typeof sections)[number];

const sectionIcons: Record<Section, LucideIcon> = {
  profile: UserRound,
  household: House,
  members: Users,
  assistant: Sparkles,
  notifications: Bell,
  security: ShieldCheck,
  instance: Monitor,
};

export const Route = createFileRoute('/_app/settings')({
  validateSearch: z.object({ section: z.enum(sections).optional() }),
  component: SettingsPage,
});

function SettingsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const selected = Route.useSearch().section ?? 'profile';
  const section = selected === 'instance' && !me.instanceOwner ? 'profile' : selected;
  return (
    <>
      <PageHeader title={t('settings.title')} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 md:grid-cols-[12rem_minmax(0,1fr)] md:gap-10">
        <nav aria-label={t('settings.sectionsLabel')}>
          <ul className="flex gap-1 overflow-x-auto md:sticky md:top-0 md:flex-col">
            {sections
              .filter((key) => key !== 'instance' || me.instanceOwner)
              .map((key) => {
                const Icon = sectionIcons[key];
                return (
                  <li key={key}>
                    <Link
                      to="/settings"
                      search={{ section: key }}
                      aria-current={key === section ? 'page' : undefined}
                      className={cx(
                        'flex h-9 items-center gap-2.5 rounded-md px-3 whitespace-nowrap text-ink-muted transition-colors',
                        'hover:bg-surface-raised hover:text-ink',
                        key === section && 'bg-surface-raised font-medium text-ink',
                        focusRing,
                      )}
                    >
                      <Icon aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                      {t(`settings.sections.${key}`)}
                    </Link>
                  </li>
                );
              })}
          </ul>
        </nav>
        <div className="flex min-w-0 flex-col gap-6">
          {section === 'profile' ? (
            <>
              <ProfileSection />
              <EmailSection />
            </>
          ) : null}
          {section === 'household' ? (
            <>
              <HouseholdPhotosSection />
              <HouseholdNameSection />
            </>
          ) : null}
          {section === 'members' ? <MembersSection /> : null}
          {section === 'assistant' ? <AssistantSettings /> : null}
          {section === 'instance' ? <InstanceSettings /> : null}
          {section === 'notifications' ? (
            <>
              <WebPushSettings />
              <EmailPreferencesSection />
            </>
          ) : null}
          {section === 'security' ? (
            <>
              <SignInMethodsSection />
              <PasswordSection />
              <PasskeySettings />
              <MfaSettings />
              <SessionsSection />
            </>
          ) : null}
        </div>
      </div>
    </>
  );
}

function ProfileSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const [name, setName] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => apiClient.updateProfile({ name: name ?? '' }),
    onSuccess: (next) => {
      setName(null);
      queryClient.setQueryData(queryKeys.me(), next);
    },
  });
  const photo = useMutation({
    mutationFn: (file: File | null) =>
      file ? apiClient.uploadAvatar(file, file.name) : apiClient.removeAvatar(),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <form onSubmit={submit}>
      <SettingsSection
        title={t('settings.profile.title')}
        description={t('settings.profile.body')}
        footer={
          <>
            {save.isSuccess ? (
              <span className="text-caption text-positive normal-case">{t('settings.saved')}</span>
            ) : null}
            <Button
              type="submit"
              size="sm"
              loading={save.isPending}
              disabled={name === null || !name.trim() || name.trim() === me.user.name}
            >
              {t('common.save')}
            </Button>
          </>
        }
      >
        <div className="flex items-center gap-4">
          <Avatar name={name ?? me.user.name} imageId={me.user.avatarId} size="xl" />
          <PhotoActions
            hasPhoto={me.user.avatarId !== null}
            pending={photo.isPending}
            onPick={(file) => photo.mutate(file)}
            onRemove={() => photo.mutate(null)}
          />
        </div>
        {photo.isError ? <Notice tone="danger">{errorMessage(t, photo.error)}</Notice> : null}
        <div className="max-w-md">
          <TextField
            label={t('auth.fields.name')}
            autoComplete="name"
            value={name ?? me.user.name}
            error={fieldErrors(t, save.error).name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {save.isError && !fieldErrors(t, save.error).name ? (
          <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
        ) : null}
      </SettingsSection>
    </form>
  );
}

/** The account moves to the new address only once the link sent there is opened. */
function EmailSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const request = useMutation({
    mutationFn: () => apiClient.requestEmailChange({ newEmail, password }),
    onSuccess: (next) => {
      setNewEmail('');
      setPassword('');
      queryClient.setQueryData(queryKeys.me(), next);
    },
  });
  const cancel = useMutation({
    mutationFn: () => apiClient.cancelEmailChange(),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    request.mutate();
  }
  const errors = fieldErrors(t, request.error);
  return (
    <form onSubmit={submit} noValidate>
      <SettingsSection
        title={t('settings.email.title')}
        description={t('settings.email.body')}
        footer={
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={request.isPending}
            disabled={!newEmail.trim() || !password}
          >
            {t('settings.email.submit')}
          </Button>
        }
      >
        <div className="flex max-w-md flex-col gap-4">
          <TextField label={t('settings.email.current')} value={me.user.email} disabled />
          {me.user.pendingEmail ? (
            <Notice tone="warning">
              <span className="flex flex-col items-start gap-2">
                {t('settings.email.pending', { email: me.user.pendingEmail })}
                <Button
                  variant="ghost"
                  size="sm"
                  loading={cancel.isPending}
                  onClick={() => cancel.mutate()}
                >
                  {t('settings.email.cancel')}
                </Button>
              </span>
            </Notice>
          ) : null}
          <TextField
            label={t('settings.email.newEmail')}
            type="email"
            autoComplete="email"
            value={newEmail}
            error={errors.newEmail}
            onChange={(event) => setNewEmail(event.target.value)}
          />
          <TextField
            label={t('settings.email.password')}
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </div>
        {request.isError && !errors.newEmail ? (
          <Notice tone="danger">{errorMessage(t, request.error)}</Notice>
        ) : null}
        {cancel.isError ? <Notice tone="danger">{errorMessage(t, cancel.error)}</Notice> : null}
      </SettingsSection>
    </form>
  );
}

function useHousehold() {
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const role = me.workspace?.role ?? null;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
  };
  return { me, workspace, role, admin: hasRole(role, 'ADMIN'), refresh };
}

/** The banner and the round photo, previewed together as they appear on the home page. */
function HouseholdPhotosSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { workspace, admin, refresh } = useHousehold();
  const photo = useMutation({
    mutationFn: ({ slot, file }: { slot: WorkspacePhotoSlot; file: File | null }) =>
      file
        ? apiClient.uploadWorkspacePhoto(slot, file, file.name)
        : apiClient.removeWorkspacePhoto(slot),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.workspace(), next);
      await refresh();
    },
  });
  if (workspace.isPending) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;
  const pending = (slot: WorkspacePhotoSlot) => photo.isPending && photo.variables.slot === slot;
  return (
    <SettingsSection
      title={t('settings.photos.title')}
      description={admin ? t('settings.photos.body') : t('settings.photos.adminOnly')}
    >
      <div className="overflow-hidden rounded-md border border-line">
        <Cover imageId={detail.coverId} className="aspect-[3/1] w-full" />
        <div className="flex items-end gap-3 px-4 pb-3">
          <Avatar
            name={detail.name}
            imageId={detail.avatarId}
            size="xl"
            className="relative -mt-10 ring-4 ring-surface-raised"
          />
          <p className="truncate pb-1 font-display text-heading">{detail.name}</p>
        </div>
      </div>
      {admin ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <p className="text-body-strong">{t('settings.photos.cover')}</p>
            <p className="text-caption text-ink-muted normal-case">
              {t('settings.photos.coverHint')}
            </p>
            <PhotoActions
              hasPhoto={detail.coverId !== null}
              pending={pending('cover')}
              onPick={(file) => photo.mutate({ slot: 'cover', file })}
              onRemove={() => photo.mutate({ slot: 'cover', file: null })}
            />
          </div>
          <div className="flex flex-col gap-2">
            <p className="text-body-strong">{t('settings.photos.avatar')}</p>
            <p className="text-caption text-ink-muted normal-case">
              {t('settings.photos.avatarHint')}
            </p>
            <PhotoActions
              hasPhoto={detail.avatarId !== null}
              pending={pending('avatar')}
              onPick={(file) => photo.mutate({ slot: 'avatar', file })}
              onRemove={() => photo.mutate({ slot: 'avatar', file: null })}
            />
          </div>
        </div>
      ) : null}
      {photo.isError ? <Notice tone="danger">{errorMessage(t, photo.error)}</Notice> : null}
    </SettingsSection>
  );
}

function HouseholdNameSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { workspace, admin, refresh } = useHousehold();
  const [name, setName] = useState<string | null>(null);
  const rename = useMutation({
    mutationFn: () => apiClient.renameWorkspace(name ?? ''),
    onSuccess: async () => {
      setName(null);
      await refresh();
    },
  });
  if (workspace.isPending) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;

  function submit(event: FormEvent) {
    event.preventDefault();
    rename.mutate();
  }

  return (
    <form onSubmit={submit}>
      <SettingsSection
        title={t('settings.householdName')}
        description={t('settings.householdNameBody')}
        footer={
          admin ? (
            <>
              {rename.isSuccess ? (
                <span className="text-caption text-positive normal-case">
                  {t('settings.saved')}
                </span>
              ) : null}
              <Button
                type="submit"
                size="sm"
                loading={rename.isPending}
                disabled={name === null || !name.trim()}
              >
                {t('common.save')}
              </Button>
            </>
          ) : (
            <span className="mr-auto text-ink-muted">{t('settings.adminOnly')}</span>
          )
        }
      >
        <div className="max-w-md">
          <TextField
            label={t('auth.fields.workspaceName')}
            value={name ?? detail.name}
            disabled={!admin}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {rename.isError ? <Notice tone="danger">{errorMessage(t, rename.error)}</Notice> : null}
      </SettingsSection>
    </form>
  );
}

/** What each role can do, so picking one in an invite is not a guess. */
function RolesGuideSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <SettingsSection
      title={t('settings.rolesGuide.title')}
      description={t('settings.rolesGuide.private')}
    >
      <dl className="-mx-5 -mb-5 flex flex-col divide-y divide-line border-t border-line">
        {roles.map((value) => (
          <div key={value} className="flex flex-col gap-1 px-5 py-3 sm:flex-row sm:gap-4">
            <dt className="shrink-0 text-body-strong text-ink sm:w-36">{t(`roles.${value}`)}</dt>
            <dd className="text-ink-muted">{t(`settings.rolesGuide.${value}`)}</dd>
          </div>
        ))}
      </dl>
    </SettingsSection>
  );
}

function MembersSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { me, workspace, role, admin, refresh } = useHousehold();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('MEMBER');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const invite = useMutation({
    mutationFn: () => apiClient.createInvite(email, inviteRole),
    onSuccess: async (created) => {
      setInviteUrl(created.url);
      setCopied(false);
      setEmail('');
      await refresh();
    },
  });
  const changeRole = useMutation({
    mutationFn: ({ userId, next }: { userId: string; next: Role }) =>
      apiClient.updateMember(userId, next),
    onSuccess: refresh,
  });
  const removeMember = useMutation({
    mutationFn: (userId: string) => apiClient.removeMember(userId),
    onSuccess: refresh,
  });
  const revoke = useMutation({
    mutationFn: (id: string) => apiClient.revokeInvite(id),
    onSuccess: refresh,
  });
  const error = changeRole.error ?? removeMember.error ?? revoke.error;

  if (workspace.isPending) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;
  const assignable = roles.filter((value) => value !== 'OWNER' || role === 'OWNER');

  function submitInvite(event: FormEvent) {
    event.preventDefault();
    invite.mutate();
  }
  async function copy() {
    if (!inviteUrl) return;
    await navigator.clipboard.writeText(inviteUrl);
    setCopied(true);
  }

  return (
    <>
      <SettingsSection title={t('settings.members')} description={t('settings.membersBody')}>
        <ul className="-mx-5 -mb-5 flex flex-col divide-y divide-line border-t border-line">
          {detail.members.map((member) => {
            const self = member.userId === me.user.id;
            const canEdit = admin && !self && (member.role !== 'OWNER' || role === 'OWNER');
            return (
              <li key={member.userId} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <Avatar name={member.name} imageId={member.avatarId} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2 text-body-strong">
                    <span className="truncate">{member.name}</span>
                    {self ? <StatusPill tone="brand">{t('settings.you')}</StatusPill> : null}
                  </span>
                  <span className="truncate text-caption text-ink-muted normal-case">
                    {member.email}
                  </span>
                </span>
                {canEdit ? (
                  <Select
                    size="sm"
                    label={t('settings.roleOf', { name: member.name })}
                    value={member.role}
                    onValueChange={(value) =>
                      changeRole.mutate({ userId: member.userId, next: value as Role })
                    }
                    className="w-40"
                  >
                    {assignable.map((value) => (
                      <SelectItem key={value} value={value}>
                        {t(`roles.${value}`)}
                      </SelectItem>
                    ))}
                  </Select>
                ) : (
                  <span className="w-40 px-3 text-ink-muted">{t(`roles.${member.role}`)}</span>
                )}
                <div className="w-28 text-right">
                  {canEdit || self ? (
                    <Button
                      variant="dangerGhost"
                      size="sm"
                      onClick={() => removeMember.mutate(member.userId)}
                    >
                      {self ? t('settings.leave') : t('settings.remove')}
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
        {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      </SettingsSection>

      <RolesGuideSection />

      {admin ? (
        <form onSubmit={submitInvite}>
          <SettingsSection
            title={t('settings.invite')}
            description={t('settings.inviteBody')}
            footer={
              <Button type="submit" size="sm" loading={invite.isPending} disabled={!email.trim()}>
                {t('settings.inviteSubmit')}
              </Button>
            }
          >
            <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <TextField
                label={t('auth.fields.email')}
                type="email"
                value={email}
                error={fieldErrors(t, invite.error).email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <SelectField
                label={t('settings.role')}
                value={inviteRole}
                onValueChange={(value) => setInviteRole(value as Role)}
              >
                {assignable.map((value) => (
                  <SelectItem key={value} value={value}>
                    {t(`roles.${value}`)}
                  </SelectItem>
                ))}
              </SelectField>
            </div>
            {invite.isError && !fieldErrors(t, invite.error).email ? (
              <Notice tone="danger">{errorMessage(t, invite.error)}</Notice>
            ) : null}
            {inviteUrl ? (
              <div className="flex flex-col gap-2 rounded-sm border border-line bg-surface-sunken p-3">
                <p>{t('settings.inviteLink')}</p>
                <code className="text-caption break-all normal-case">{inviteUrl}</code>
                <Button
                  variant="secondary"
                  size="sm"
                  className="self-start"
                  icon={<Copy aria-hidden className="size-4" />}
                  onClick={() => void copy()}
                >
                  {copied ? t('settings.copied') : t('settings.copy')}
                </Button>
              </div>
            ) : null}
            {detail.invites.length > 0 ? (
              <div className="flex flex-col gap-2">
                <h3 className="text-caption text-ink-muted uppercase">
                  {t('settings.pendingInvites')}
                </h3>
                <ul className="flex flex-col divide-y divide-line rounded-sm border border-line">
                  {detail.invites.map((pending) => (
                    <li key={pending.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                      <span className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate">{pending.email}</span>
                        <span className="text-caption text-ink-muted normal-case">
                          {t(`roles.${pending.role}`)} ·{' '}
                          {t('settings.expires', {
                            date: formatDate(pending.expiresAt, 'sentence'),
                          })}
                        </span>
                      </span>
                      <StatusPill tone="warning">{t('settings.pending')}</StatusPill>
                      <Button variant="ghost" size="sm" onClick={() => revoke.mutate(pending.id)}>
                        {t('settings.revoke')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </SettingsSection>
        </form>
      ) : null}
    </>
  );
}

function EmailPreferencesSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const id = useId();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const save = useMutation({
    mutationFn: (patch: { notifyByEmail?: boolean; monthlyReportEmail?: boolean }) =>
      apiClient.updatePreferences(patch),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  const options = [
    {
      key: 'notifyByEmail',
      label: t('settings.notifyByEmailTitle'),
      description: t('settings.notifyByEmailBody'),
    },
    {
      key: 'monthlyReportEmail',
      label: t('settings.monthlyReportEmailTitle'),
      description: t('settings.monthlyReportEmailBody'),
    },
  ] as const;
  return (
    <SettingsSection title={t('settings.emails')} description={t('settings.emailsBody')}>
      {options.map((option) => (
        <SettingRow
          key={option.key}
          label={option.label}
          description={option.description}
          htmlFor={`${id}-${option.key}`}
        >
          <Switch
            id={`${id}-${option.key}`}
            checked={me.user[option.key]}
            disabled={save.isPending}
            onCheckedChange={(checked) => save.mutate({ [option.key]: checked })}
          />
        </SettingRow>
      ))}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </SettingsSection>
  );
}

/** Google and GitHub accounts that sign in to this one. */
function SignInMethodsSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const providers = useQuery({
    queryKey: ['auth', 'oauth-providers'],
    queryFn: ({ signal }) => apiClient.getOAuthProviders(signal),
    staleTime: Infinity,
  });
  const link = useMutation({
    mutationFn: (provider: OAuthProviderName) =>
      apiClient.oauthUrl(provider, { client: 'web', intent: 'link' }),
    onSuccess: (url) => window.location.assign(url),
  });
  const unlink = useMutation({
    mutationFn: (provider: OAuthProviderName) => apiClient.unlinkOAuth(provider),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  const available = providers.data ?? [];
  const shown = [...new Set([...available, ...me.user.signIn.oauth])];
  if (shown.length === 0) return null;
  const error = link.error ?? unlink.error;
  return (
    <SettingsSection title={t('settings.signIn.title')} description={t('settings.signIn.body')}>
      <ul className="-mx-5 -mb-5 flex flex-col divide-y divide-line border-t border-line">
        {shown.map((provider) => {
          const linked = me.user.signIn.oauth.includes(provider);
          return (
            <li key={provider} className="flex items-center gap-3 px-5 py-3">
              <span className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-sunken">
                <ProviderMark provider={provider} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body-strong">{t(`auth.oauth.providers.${provider}`)}</span>
                <span className="text-caption text-ink-muted normal-case">
                  {linked ? t('settings.signIn.linked') : t('settings.signIn.notLinked')}
                </span>
              </span>
              {linked ? (
                <Button
                  variant="dangerGhost"
                  size="sm"
                  loading={unlink.isPending && unlink.variables === provider}
                  onClick={() => unlink.mutate(provider)}
                >
                  {t('settings.signIn.unlink')}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={link.isPending && link.variables === provider}
                  onClick={() => link.mutate(provider)}
                >
                  {t('settings.signIn.link')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
    </SettingsSection>
  );
}

function PasswordSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const hasPassword = me.user.signIn.password;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const change = useMutation({
    mutationFn: () => apiClient.changePassword(hasPassword ? current : undefined, next),
    onSuccess: async () => {
      setCurrent('');
      setNext('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    change.mutate();
  }
  return (
    <form onSubmit={submit} noValidate>
      <SettingsSection
        title={t('settings.password')}
        description={hasPassword ? t('settings.passwordBody') : t('settings.passwordBodyNone')}
        footer={
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={change.isPending}
            disabled={(hasPassword && !current) || !next}
          >
            {hasPassword ? t('settings.changePassword') : t('settings.setPassword')}
          </Button>
        }
      >
        <div className="flex max-w-md flex-col gap-4">
          {hasPassword ? (
            <TextField
              label={t('auth.fields.currentPassword')}
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(event) => setCurrent(event.target.value)}
            />
          ) : null}
          <TextField
            label={t('auth.fields.newPassword')}
            type="password"
            autoComplete="new-password"
            hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
            error={fieldErrors(t, change.error).newPassword}
            value={next}
            onChange={(event) => setNext(event.target.value)}
          />
        </div>
        {change.isSuccess ? <Notice tone="positive">{t('settings.passwordChanged')}</Notice> : null}
        {change.isError && !fieldErrors(t, change.error).newPassword ? (
          <Notice tone="danger">{errorMessage(t, change.error)}</Notice>
        ) : null}
      </SettingsSection>
    </form>
  );
}

/** "Edge no Windows" from the session's User-Agent; the raw header when it is not recognised. */
function deviceLabel(t: AppT, userAgent: string | null): string {
  const device = describeUserAgent(userAgent);
  if (device.client === 'app') return t('settings.appDevice', { system: device.system });
  if (device.browser && device.system) {
    return t('settings.deviceName', { browser: device.browser, system: device.system });
  }
  return userAgent ?? t('settings.unknownDevice');
}

function SessionsSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const sessions = useQuery(sessionsQueryOptions(apiClient));
  const revoke = useMutation({
    mutationFn: (id: string) => apiClient.revokeSession(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.sessions() }),
  });
  return (
    <SettingsSection title={t('settings.sessions')} description={t('settings.sessionsBody')}>
      <ul className="-mx-5 -mb-5 flex flex-col divide-y divide-line border-t border-line">
        {(sessions.data ?? []).map((session) => {
          const Icon = describeUserAgent(session.userAgent).mobile ? Smartphone : Monitor;
          return (
            <li key={session.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-ink-muted"
              >
                <Icon className="size-[18px]" strokeWidth={1.75} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate" title={session.userAgent ?? undefined}>
                  {deviceLabel(t, session.userAgent)}
                </span>
                <span className="text-caption text-ink-muted normal-case">
                  {t('settings.lastUsed', { date: formatDate(session.lastUsedAt, 'sentence') })}
                </span>
              </span>
              {session.current ? (
                <StatusPill tone="positive">{t('settings.thisDevice')}</StatusPill>
              ) : (
                <Button
                  variant="dangerGhost"
                  size="sm"
                  loading={revoke.isPending && revoke.variables === session.id}
                  onClick={() => revoke.mutate(session.id)}
                >
                  {t('settings.signOutDevice')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </SettingsSection>
  );
}
