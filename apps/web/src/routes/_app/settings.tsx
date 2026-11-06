import {
  meQueryOptions,
  queryKeys,
  sessionsQueryOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import { hasRole, PASSWORD_MIN_LENGTH, type Role, roles } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Copy } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { AssistantSettings } from '../../components/assistant-settings';
import { ApiStatus } from '../../components/ApiStatus';
import {
  Button,
  Card,
  CompactSelect,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  TextField,
} from '../../components/ui';
import { errorMessage, fieldErrors } from '../../lib/errors';

export const Route = createFileRoute('/_app/settings')({
  component: SettingsPage,
});

function SettingsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <>
      <PageHeader title={t('settings.title')} />
      <HouseholdSection />
      <AssistantSettings />
      <EmailPreferencesSection />
      <PasswordSection />
      <SessionsSection />
      <Card>
        <ApiStatus />
      </Card>
    </>
  );
}

function HouseholdSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const role = me.workspace?.role ?? null;
  const admin = hasRole(role, 'ADMIN');
  const [name, setName] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('MEMBER');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
  };
  const rename = useMutation({
    mutationFn: () => apiClient.renameWorkspace(name ?? ''),
    onSuccess: async () => {
      setName(null);
      await refresh();
    },
  });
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
  const error = rename.error ?? changeRole.error ?? removeMember.error ?? revoke.error;

  if (workspace.isPending) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;
  const assignable = roles.filter((value) => value !== 'OWNER' || role === 'OWNER');

  function submitRename(event: FormEvent) {
    event.preventDefault();
    rename.mutate();
  }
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
    <Card className="flex flex-col gap-4">
      <h2 className="text-heading">{t('settings.household')}</h2>
      {admin ? (
        <form onSubmit={submitRename} className="flex items-end gap-2">
          <div className="flex-1">
            <TextField
              label={t('auth.fields.workspaceName')}
              value={name ?? detail.name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="secondary"
            loading={rename.isPending}
            disabled={name === null}
          >
            {t('common.save')}
          </Button>
        </form>
      ) : (
        <p>{detail.name}</p>
      )}

      <div className="flex flex-col gap-2">
        <h3 className="text-body-strong">{t('settings.members')}</h3>
        <ul className="flex flex-col divide-y divide-line">
          {detail.members.map((member) => {
            const self = member.userId === me.user.id;
            const canEdit = admin && !self && (member.role !== 'OWNER' || role === 'OWNER');
            return (
              <li key={member.userId} className="flex flex-wrap items-center gap-3 py-2">
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="text-body-strong">
                    {member.name}
                    {self ? ` (${t('settings.you')})` : ''}
                  </span>
                  <span className="truncate text-caption text-ink-muted normal-case">
                    {member.email}
                  </span>
                </span>
                {canEdit ? (
                  <CompactSelect
                    label={t('settings.roleOf', { name: member.name })}
                    value={member.role}
                    onChange={(event) =>
                      changeRole.mutate({ userId: member.userId, next: event.target.value as Role })
                    }
                  >
                    {assignable.map((value) => (
                      <option key={value} value={value}>
                        {t(`roles.${value}`)}
                      </option>
                    ))}
                  </CompactSelect>
                ) : (
                  <span className="text-caption text-ink-muted uppercase">
                    {t(`roles.${member.role}`)}
                  </span>
                )}
                {canEdit || self ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => removeMember.mutate(member.userId)}
                  >
                    {self ? t('settings.leave') : t('settings.remove')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>

      {admin ? (
        <div className="flex flex-col gap-3">
          <h3 className="text-body-strong">{t('settings.invite')}</h3>
          <form
            onSubmit={submitInvite}
            className="grid gap-3 md:grid-cols-[1fr_12rem_auto] md:items-end"
          >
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
              onChange={(event) => setInviteRole(event.target.value as Role)}
            >
              {assignable.map((value) => (
                <option key={value} value={value}>
                  {t(`roles.${value}`)}
                </option>
              ))}
            </SelectField>
            <Button type="submit" loading={invite.isPending}>
              {t('settings.inviteSubmit')}
            </Button>
          </form>
          {invite.isError && !fieldErrors(t, invite.error).email ? (
            <Notice tone="danger">{errorMessage(t, invite.error)}</Notice>
          ) : null}
          {inviteUrl ? (
            <div className="flex flex-col gap-2 rounded-sm bg-surface-sunken p-3">
              <p>{t('settings.inviteLink')}</p>
              <code className="break-all text-caption normal-case">{inviteUrl}</code>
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
            <ul className="flex flex-col divide-y divide-line">
              {detail.invites.map((pending) => (
                <li key={pending.id} className="flex flex-wrap items-center gap-3 py-2">
                  <span className="min-w-0 flex-1 truncate">
                    {pending.email} · {t(`roles.${pending.role}`)}
                  </span>
                  <span className="text-caption text-ink-muted normal-case">
                    {t('settings.expires', { date: formatDate(pending.expiresAt, 'sentence') })}
                  </span>
                  <Button variant="ghost" size="sm" onClick={() => revoke.mutate(pending.id)}>
                    {t('settings.revoke')}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      <NewHousehold />
    </Card>
  );
}

function NewHousehold() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => apiClient.createWorkspace(name),
    onSuccess: async () => {
      setName('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 className="text-body-strong">{t('settings.newHousehold')}</h3>
      <p className="text-ink-muted">{t('settings.newHouseholdBody')}</p>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <TextField
            label={t('auth.fields.workspaceName')}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <Button
          type="submit"
          variant="secondary"
          loading={create.isPending}
          disabled={!name.trim()}
        >
          {t('settings.createHousehold')}
        </Button>
      </div>
      {create.isSuccess ? <Notice tone="positive">{t('settings.householdCreated')}</Notice> : null}
      {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
    </form>
  );
}

function EmailPreferencesSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const save = useMutation({
    mutationFn: (patch: { notifyByEmail?: boolean; monthlyReportEmail?: boolean }) =>
      apiClient.updatePreferences(patch),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  const options = [
    { key: 'notifyByEmail', label: t('settings.notifyByEmail') },
    { key: 'monthlyReportEmail', label: t('settings.monthlyReportEmail') },
  ] as const;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-heading">{t('settings.emails')}</h2>
      <p className="text-ink-muted">{t('settings.emailsBody')}</p>
      {options.map((option) => (
        <label key={option.key} className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 accent-brand"
            checked={me.user[option.key]}
            disabled={save.isPending}
            onChange={(event) => save.mutate({ [option.key]: event.target.checked })}
          />
          <span>{option.label}</span>
        </label>
      ))}
      {save.isSuccess ? <Notice tone="positive">{t('settings.preferencesSaved')}</Notice> : null}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </Card>
  );
}

function PasswordSection() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const change = useMutation({
    mutationFn: () => apiClient.changePassword(current, next),
    onSuccess: () => {
      setCurrent('');
      setNext('');
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    change.mutate();
  }
  return (
    <Card>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <h2 className="text-heading">{t('settings.password')}</h2>
        <TextField
          label={t('auth.fields.currentPassword')}
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
        />
        <TextField
          label={t('auth.fields.newPassword')}
          type="password"
          autoComplete="new-password"
          hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
          error={fieldErrors(t, change.error).newPassword}
          value={next}
          onChange={(event) => setNext(event.target.value)}
        />
        {change.isSuccess ? <Notice tone="positive">{t('settings.passwordChanged')}</Notice> : null}
        {change.isError && !fieldErrors(t, change.error).newPassword ? (
          <Notice tone="danger">{errorMessage(t, change.error)}</Notice>
        ) : null}
        <Button type="submit" variant="secondary" loading={change.isPending} className="self-start">
          {t('settings.changePassword')}
        </Button>
      </form>
    </Card>
  );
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
    <Card>
      <h2 className="text-heading">{t('settings.sessions')}</h2>
      <p className="text-ink-muted">{t('settings.sessionsBody')}</p>
      <ul className="mt-2 flex flex-col divide-y divide-line">
        {(sessions.data ?? []).map((session) => (
          <li key={session.id} className="flex flex-wrap items-center gap-3 py-2">
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{session.userAgent ?? t('settings.unknownDevice')}</span>
              <span className="text-caption text-ink-muted normal-case">
                {t('settings.lastUsed', { date: formatDate(session.lastUsedAt, 'sentence') })}
              </span>
            </span>
            {session.current ? (
              <span className="text-caption text-brand uppercase">{t('settings.thisDevice')}</span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => revoke.mutate(session.id)}>
                {t('settings.signOutDevice')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
