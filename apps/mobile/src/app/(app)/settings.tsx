import {
  meQueryOptions,
  queryKeys,
  sessionsQueryOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import { hasRole, PASSWORD_MIN_LENGTH, type Role, roles } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Share2 } from 'lucide-react-native';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { AssistantSettings } from '@/components/assistant-settings';
import { PushSettings } from '@/components/push-settings';
import {
  Button,
  Card,
  CheckRow,
  Col,
  Divider,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

export default function SettingsPage() {
  const t = useT();
  return (
    <Screen>
      <Stack.Screen options={{ title: t('settings.title') }} />
      <HouseholdSection />
      <PushSettings />
      <AssistantSettings />
      <EmailPreferencesSection />
      <PasswordSection />
      <SessionsSection />
    </Screen>
  );
}

function HouseholdSection() {
  const t = useT();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const meQuery = useQuery(meQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const me = meQuery.data;
  const role = me?.workspace?.role ?? null;
  const admin = hasRole(role, 'ADMIN');
  const [name, setName] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('MEMBER');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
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
    mutationFn: () => apiClient.createInvite(email.trim(), inviteRole),
    onSuccess: async (created) => {
      setInviteUrl(created.url);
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

  if (workspace.isPending || !me) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;
  const assignable = roles
    .filter((value) => value !== 'OWNER' || role === 'OWNER')
    .map((value) => ({ value, label: t(`roles.${value}`) }));
  const inviteFieldError = fieldErrors(t, invite.error).email;

  return (
    <Card gap={space[4]}>
      <Text variant="heading">{t('settings.household')}</Text>
      {admin ? (
        <Col gap={space[2]}>
          <TextField
            label={t('auth.fields.workspaceName')}
            value={name ?? detail.name}
            onChangeText={setName}
          />
          <Button
            variant="secondary"
            loading={rename.isPending}
            disabled={name === null}
            onPress={() => rename.mutate()}
          >
            {t('common.save')}
          </Button>
        </Col>
      ) : (
        <Text>{detail.name}</Text>
      )}

      <Col gap={space[2]}>
        <Text variant="bodyStrong">{t('settings.members')}</Text>
        {detail.members.map((member, index) => {
          const self = member.userId === me.user.id;
          const canEdit = admin && !self && (member.role !== 'OWNER' || role === 'OWNER');
          return (
            <View key={member.userId}>
              {index > 0 ? <Divider /> : null}
              <Col gap={space[2]} style={{ paddingVertical: space[2] }}>
                <Col>
                  <Text variant="bodyStrong">
                    {member.name}
                    {self ? ` (${t('settings.you')})` : ''}
                  </Text>
                  <Text variant="caption" color="inkMuted" numberOfLines={1}>
                    {member.email}
                  </Text>
                </Col>
                <Row gap={space[2]} justify="space-between">
                  {canEdit ? (
                    <SelectField
                      compact
                      label={t('settings.roleOf', { name: member.name })}
                      value={member.role}
                      options={assignable}
                      onChange={(value) =>
                        changeRole.mutate({ userId: member.userId, next: value as Role })
                      }
                    />
                  ) : (
                    <Text variant="caption" color="inkMuted" upper>
                      {t(`roles.${member.role}`)}
                    </Text>
                  )}
                  {canEdit || self ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => removeMember.mutate(member.userId)}
                    >
                      {self ? t('settings.leave') : t('settings.remove')}
                    </Button>
                  ) : null}
                </Row>
              </Col>
            </View>
          );
        })}
      </Col>

      {admin ? (
        <Col gap={space[3]}>
          <Text variant="bodyStrong">{t('settings.invite')}</Text>
          <TextField
            label={t('auth.fields.email')}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
            error={inviteFieldError}
          />
          <SelectField
            label={t('settings.role')}
            value={inviteRole}
            options={assignable}
            onChange={(value) => setInviteRole(value as Role)}
          />
          <Button loading={invite.isPending} onPress={() => invite.mutate()}>
            {t('settings.inviteSubmit')}
          </Button>
          {invite.isError && !inviteFieldError ? (
            <Notice tone="danger">{errorMessage(t, invite.error)}</Notice>
          ) : null}
          {inviteUrl ? (
            <View
              style={{
                gap: space[2],
                padding: space[3],
                borderRadius: radius.sm,
                backgroundColor: colors.surfaceSunken,
              }}
            >
              <Text>{t('settings.inviteLink')}</Text>
              <Text variant="caption" selectable>
                {inviteUrl}
              </Text>
              <Button
                variant="secondary"
                size="sm"
                icon={Share2}
                onPress={() => void Share.share({ message: inviteUrl })}
              >
                {t('mobile.share')}
              </Button>
            </View>
          ) : null}
          {detail.invites.map((pending) => (
            <Col key={pending.id} gap={space[1]}>
              <Text numberOfLines={1}>
                {pending.email} · {t(`roles.${pending.role}`)}
              </Text>
              <Row justify="space-between">
                <Text variant="caption" color="inkMuted">
                  {t('settings.expires', { date: formatDate(pending.expiresAt, 'sentence') })}
                </Text>
                <Button variant="ghost" size="sm" onPress={() => revoke.mutate(pending.id)}>
                  {t('settings.revoke')}
                </Button>
              </Row>
            </Col>
          ))}
        </Col>
      ) : null}
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      <Divider />
      <NewHousehold />
    </Card>
  );
}

function NewHousehold() {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => apiClient.createWorkspace(name),
    onSuccess: async () => {
      setName('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    },
  });
  return (
    <Col gap={space[2]}>
      <Text variant="bodyStrong">{t('settings.newHousehold')}</Text>
      <Text color="inkMuted">{t('settings.newHouseholdBody')}</Text>
      <TextField label={t('auth.fields.workspaceName')} value={name} onChangeText={setName} />
      <Button
        variant="secondary"
        loading={create.isPending}
        disabled={!name.trim()}
        onPress={() => create.mutate()}
      >
        {t('settings.createHousehold')}
      </Button>
      {create.isSuccess ? <Notice tone="positive">{t('settings.householdCreated')}</Notice> : null}
      {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
    </Col>
  );
}

function EmailPreferencesSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const save = useMutation({
    mutationFn: (patch: { notifyByEmail?: boolean; monthlyReportEmail?: boolean }) =>
      apiClient.updatePreferences(patch),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  if (!me.data) return null;
  const { user } = me.data;
  return (
    <Card>
      <Text variant="heading">{t('settings.emails')}</Text>
      <Text color="inkMuted">{t('settings.emailsBody')}</Text>
      <CheckRow
        label={t('settings.notifyByEmail')}
        value={user.notifyByEmail}
        onChange={(notifyByEmail) => save.mutate({ notifyByEmail })}
      />
      <CheckRow
        label={t('settings.monthlyReportEmail')}
        value={user.monthlyReportEmail}
        onChange={(monthlyReportEmail) => save.mutate({ monthlyReportEmail })}
      />
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </Card>
  );
}

function PasswordSection() {
  const t = useT();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const change = useMutation({
    mutationFn: () => apiClient.changePassword(current, next),
    onSuccess: () => {
      setCurrent('');
      setNext('');
    },
  });
  const fieldError = fieldErrors(t, change.error).newPassword;
  return (
    <Card gap={space[4]}>
      <Text variant="heading">{t('settings.password')}</Text>
      <TextField
        label={t('auth.fields.currentPassword')}
        value={current}
        onChangeText={setCurrent}
        secureTextEntry
        autoComplete="current-password"
      />
      <TextField
        label={t('auth.fields.newPassword')}
        value={next}
        onChangeText={setNext}
        secureTextEntry
        autoComplete="new-password"
        hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
        error={fieldError}
      />
      {change.isSuccess ? <Notice tone="positive">{t('settings.passwordChanged')}</Notice> : null}
      {change.isError && !fieldError ? (
        <Notice tone="danger">{errorMessage(t, change.error)}</Notice>
      ) : null}
      <Button variant="secondary" loading={change.isPending} onPress={() => change.mutate()}>
        {t('settings.changePassword')}
      </Button>
    </Card>
  );
}

function SessionsSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const sessions = useQuery(sessionsQueryOptions(apiClient));
  const revoke = useMutation({
    mutationFn: (id: string) => apiClient.revokeSession(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.sessions() }),
  });
  return (
    <Card>
      <Text variant="heading">{t('settings.sessions')}</Text>
      <Text color="inkMuted">{t('settings.sessionsBody')}</Text>
      {(sessions.data ?? []).map((session) => (
        <Row key={session.id} gap={space[2]} justify="space-between">
          <Col style={{ flex: 1 }}>
            <Text numberOfLines={1}>{session.userAgent ?? t('settings.unknownDevice')}</Text>
            <Text variant="caption" color="inkMuted">
              {t('settings.lastUsed', { date: formatDate(session.lastUsedAt, 'sentence') })}
            </Text>
          </Col>
          {session.current ? (
            <Text variant="caption" color="brand" upper>
              {t('settings.thisDevice')}
            </Text>
          ) : (
            <Button variant="ghost" size="sm" onPress={() => revoke.mutate(session.id)}>
              {t('settings.signOutDevice')}
            </Button>
          )}
        </Row>
      ))}
    </Card>
  );
}
