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
import { Monitor, Share2, Smartphone } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, ScrollView, Share, View } from 'react-native';

import { AssistantSettings } from '@/components/assistant-settings';
import { PushSettings } from '@/components/push-settings';
import {
  Avatar,
  Button,
  Col,
  Divider,
  IconPlate,
  Loading,
  Notice,
  Row,
  Screen,
  SectionLabel,
  SelectField,
  SettingRow,
  SettingsSection,
  StatusPill,
  Switch,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

const sections = ['household', 'members', 'notifications', 'assistant', 'security'] as const;
type Section = (typeof sections)[number];

/** The web's section menu as a row of chips that scrolls sideways. */
function SectionChips({ value, onChange }: { value: Section; onChange: (next: Section) => void }) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: space[2] }}
      accessibilityRole="tablist"
      accessibilityLabel={t('settings.sectionsLabel')}
    >
      {sections.map((key) => {
        const active = key === value;
        return (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(key)}
            style={{
              minHeight: 36,
              paddingHorizontal: space[3],
              justifyContent: 'center',
              borderRadius: radius.full,
              borderWidth: 1,
              borderColor: active ? colors.ink : colors.lineStrong,
              backgroundColor: active ? colors.ink : colors.surfaceRaised,
            }}
          >
            <Text variant="bodyStrong" color={active ? 'surface' : 'inkMuted'}>
              {t(`settings.sections.${key}`)}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export default function SettingsPage() {
  const t = useT();
  const [section, setSection] = useState<Section>('household');
  return (
    <Screen>
      <Stack.Screen options={{ title: t('settings.title') }} />
      <SectionChips value={section} onChange={setSection} />
      {section === 'household' ? (
        <>
          <HouseholdNameSection />
          <NewHousehold />
        </>
      ) : null}
      {section === 'members' ? <MembersSection /> : null}
      {section === 'notifications' ? (
        <>
          <PushSettings />
          <EmailPreferencesSection />
        </>
      ) : null}
      {section === 'assistant' ? <AssistantSettings /> : null}
      {section === 'security' ? (
        <>
          <PasswordSection />
          <SessionsSection />
        </>
      ) : null}
    </Screen>
  );
}

function useHousehold() {
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  const role = me.data?.workspace?.role ?? null;
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
  };
  return { me: me.data, workspace, role, admin: hasRole(role, 'ADMIN'), refresh };
}

function HouseholdNameSection() {
  const t = useT();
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
  return (
    <SettingsSection
      title={t('settings.householdName')}
      description={admin ? t('settings.householdNameBody') : t('settings.adminOnly')}
    >
      <TextField
        label={t('auth.fields.workspaceName')}
        value={name ?? detail.name}
        onChangeText={setName}
        editable={admin}
      />
      {admin ? (
        <Button
          loading={rename.isPending}
          disabled={name === null || !name.trim()}
          onPress={() => rename.mutate()}
        >
          {t('common.save')}
        </Button>
      ) : null}
      {rename.isError ? <Notice tone="danger">{errorMessage(t, rename.error)}</Notice> : null}
    </SettingsSection>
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
    <SettingsSection
      title={t('settings.newHousehold')}
      description={t('settings.newHouseholdBody')}
    >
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
    </SettingsSection>
  );
}

function MembersSection() {
  const t = useT();
  const { colors } = useTheme();
  const { me, workspace, role, admin, refresh } = useHousehold();
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('MEMBER');
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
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
  const error = changeRole.error ?? removeMember.error ?? revoke.error;

  if (workspace.isPending || !me) return <Loading />;
  const detail = workspace.data;
  if (!detail) return null;
  const assignable = roles
    .filter((value) => value !== 'OWNER' || role === 'OWNER')
    .map((value) => ({ value, label: t(`roles.${value}`) }));
  const inviteFieldError = fieldErrors(t, invite.error).email;

  return (
    <>
      <SettingsSection title={t('settings.members')} description={t('settings.membersBody')}>
        {detail.members.map((member, index) => {
          const self = member.userId === me.user.id;
          const canEdit = admin && !self && (member.role !== 'OWNER' || role === 'OWNER');
          return (
            <View key={member.userId}>
              {index > 0 ? <Divider /> : null}
              <Col gap={space[2]} style={{ paddingTop: index > 0 ? space[3] : 0 }}>
                <Row gap={space[3]}>
                  <Avatar name={member.name} />
                  <Col gap={2} style={{ flex: 1 }}>
                    <Row gap={space[2]}>
                      <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                        {member.name}
                      </Text>
                      {self ? <StatusPill tone="brand">{t('settings.you')}</StatusPill> : null}
                    </Row>
                    <Text variant="caption" color="inkMuted" numberOfLines={1}>
                      {member.email}
                    </Text>
                  </Col>
                </Row>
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
                    <Text color="inkMuted">{t(`roles.${member.role}`)}</Text>
                  )}
                  {canEdit || self ? (
                    <Button
                      variant="dangerGhost"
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
        {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      </SettingsSection>

      {admin ? (
        <SettingsSection title={t('settings.invite')} description={t('settings.inviteBody')}>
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
          <Button
            loading={invite.isPending}
            disabled={!email.trim()}
            onPress={() => invite.mutate()}
          >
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
                borderWidth: 1,
                borderColor: colors.line,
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
          {detail.invites.length > 0 ? (
            <Col gap={space[2]}>
              <SectionLabel>{t('settings.pendingInvites')}</SectionLabel>
              {detail.invites.map((pending) => (
                <Row
                  key={pending.id}
                  gap={space[2]}
                  style={{
                    padding: space[3],
                    borderRadius: radius.sm,
                    borderWidth: 1,
                    borderColor: colors.line,
                  }}
                >
                  <Col gap={2} style={{ flex: 1 }}>
                    <Text numberOfLines={1}>{pending.email}</Text>
                    <Text variant="caption" color="inkMuted">
                      {t(`roles.${pending.role}`)} ·{' '}
                      {t('settings.expires', { date: formatDate(pending.expiresAt, 'sentence') })}
                    </Text>
                    <StatusPill tone="warning">{t('settings.pending')}</StatusPill>
                  </Col>
                  <Button variant="ghost" size="sm" onPress={() => revoke.mutate(pending.id)}>
                    {t('settings.revoke')}
                  </Button>
                </Row>
              ))}
            </Col>
          ) : null}
        </SettingsSection>
      ) : null}
    </>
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
    <SettingsSection title={t('settings.emails')} description={t('settings.emailsBody')}>
      <SettingRow label={t('settings.notifyByEmailTitle')} hint={t('settings.notifyByEmailBody')}>
        <Switch
          label={t('settings.notifyByEmailTitle')}
          value={user.notifyByEmail}
          disabled={save.isPending}
          onChange={(notifyByEmail) => save.mutate({ notifyByEmail })}
        />
      </SettingRow>
      <Divider />
      <SettingRow
        label={t('settings.monthlyReportEmailTitle')}
        hint={t('settings.monthlyReportEmailBody')}
      >
        <Switch
          label={t('settings.monthlyReportEmailTitle')}
          value={user.monthlyReportEmail}
          disabled={save.isPending}
          onChange={(monthlyReportEmail) => save.mutate({ monthlyReportEmail })}
        />
      </SettingRow>
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </SettingsSection>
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
    <SettingsSection title={t('settings.password')} description={t('settings.passwordBody')}>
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
      <Button
        variant="secondary"
        loading={change.isPending}
        disabled={!current || !next}
        onPress={() => change.mutate()}
      >
        {t('settings.changePassword')}
      </Button>
    </SettingsSection>
  );
}

/** Phones and this app identify themselves; anything else counts as a computer. */
function isMobile(userAgent: string | null): boolean {
  return /android|iphone|ipad|mobile|facilitu\//i.test(userAgent ?? '');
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
    <SettingsSection title={t('settings.sessions')} description={t('settings.sessionsBody')}>
      {(sessions.data ?? []).map((session, index) => (
        <View key={session.id}>
          {index > 0 ? <Divider /> : null}
          <Row gap={space[3]} style={{ paddingTop: index > 0 ? space[3] : 0 }}>
            <IconPlate icon={isMobile(session.userAgent) ? Smartphone : Monitor} size={36} />
            <Col gap={2} style={{ flex: 1 }}>
              <Text numberOfLines={1}>{session.userAgent ?? t('settings.unknownDevice')}</Text>
              <Text variant="caption" color="inkMuted">
                {t('settings.lastUsed', { date: formatDate(session.lastUsedAt, 'sentence') })}
              </Text>
            </Col>
            {session.current ? (
              <StatusPill tone="positive">{t('settings.thisDevice')}</StatusPill>
            ) : (
              <Button
                variant="dangerGhost"
                size="sm"
                loading={revoke.isPending && revoke.variables === session.id}
                onPress={() => revoke.mutate(session.id)}
              >
                {t('settings.signOutDevice')}
              </Button>
            )}
          </Row>
        </View>
      ))}
    </SettingsSection>
  );
}
