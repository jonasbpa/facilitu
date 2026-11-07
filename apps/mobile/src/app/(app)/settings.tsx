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
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Monitor, Share2, Smartphone } from 'lucide-react-native';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { AssistantSettings } from '@/components/assistant-settings';
import { HouseholdHeader, PhotoActions, PhotoAvatar, type PickedPhoto } from '@/components/photo';
import { MfaSettings } from '@/components/mfa';
import { ProviderMark } from '@/components/oauth';
import { PasskeySettings } from '@/components/passkeys';
import { PushSettings } from '@/components/push-settings';
import {
  Button,
  ChipTabs,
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
import { type AppT, errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { runOAuth, throwIfCallbackError, useOAuthProviders } from '@/lib/oauth';
import { useTheme } from '@/lib/theme';

const sections = [
  'profile',
  'household',
  'members',
  'notifications',
  'assistant',
  'security',
] as const;
type Section = (typeof sections)[number];

export default function SettingsPage() {
  const t = useT();
  const [section, setSection] = useState<Section>('profile');
  return (
    <Screen>
      <Stack.Screen options={{ title: t('settings.title') }} />
      <ChipTabs
        label={t('settings.sectionsLabel')}
        value={section}
        onChange={setSection}
        options={sections.map((key) => ({ value: key, label: t(`settings.sections.${key}`) }))}
      />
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
      {section === 'notifications' ? (
        <>
          <PushSettings />
          <EmailPreferencesSection />
        </>
      ) : null}
      {section === 'assistant' ? <AssistantSettings /> : null}
      {section === 'security' ? (
        <>
          <SignInMethodsSection />
          <PasswordSection />
          <PasskeySettings />
          <MfaSettings />
          <SessionsSection />
        </>
      ) : null}
    </Screen>
  );
}

function ProfileSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const [name, setName] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => apiClient.updateProfile({ name: name ?? '' }),
    onSuccess: (next) => {
      setName(null);
      queryClient.setQueryData(queryKeys.me(), next);
    },
  });
  const photo = useMutation({
    mutationFn: (picked: PickedPhoto | null) =>
      picked ? apiClient.uploadAvatar(picked.file, picked.name) : apiClient.removeAvatar(),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  if (!me.data) return <Loading />;
  const { user } = me.data;
  const fieldError = fieldErrors(t, save.error).name;
  return (
    <SettingsSection title={t('settings.profile.title')} description={t('settings.profile.body')}>
      <Row gap={space[4]}>
        <PhotoAvatar name={name ?? user.name} imageId={user.avatarId} size={72} />
        <View style={{ flex: 1 }}>
          <PhotoActions
            shape="avatar"
            hasPhoto={user.avatarId !== null}
            pending={photo.isPending}
            onPick={(picked) => photo.mutate(picked)}
            onRemove={() => photo.mutate(null)}
          />
        </View>
      </Row>
      {photo.isError ? <Notice tone="danger">{errorMessage(t, photo.error)}</Notice> : null}
      <TextField
        label={t('auth.fields.name')}
        value={name ?? user.name}
        onChangeText={setName}
        autoComplete="name"
        error={fieldError}
      />
      {save.isSuccess ? <Notice tone="positive">{t('settings.saved')}</Notice> : null}
      {save.isError && !fieldError ? (
        <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
      ) : null}
      <Button
        loading={save.isPending}
        disabled={name === null || !name.trim() || name.trim() === user.name}
        onPress={() => save.mutate()}
      >
        {t('common.save')}
      </Button>
    </SettingsSection>
  );
}

/** The account moves to the new address only once the link sent there is opened. */
function EmailSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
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
  if (!me.data) return null;
  const { user } = me.data;
  const fieldError = fieldErrors(t, request.error).newEmail;
  return (
    <SettingsSection title={t('settings.email.title')} description={t('settings.email.body')}>
      <TextField label={t('settings.email.current')} value={user.email} editable={false} />
      {user.pendingEmail ? (
        <Col gap={space[2]}>
          <Notice tone="warning">
            {t('settings.email.pending', { email: user.pendingEmail })}
          </Notice>
          <Button
            variant="ghost"
            size="sm"
            loading={cancel.isPending}
            onPress={() => cancel.mutate()}
          >
            {t('settings.email.cancel')}
          </Button>
        </Col>
      ) : null}
      <TextField
        label={t('settings.email.newEmail')}
        value={newEmail}
        onChangeText={setNewEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        autoComplete="email"
        error={fieldError}
      />
      <TextField
        label={t('settings.email.password')}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
      />
      {request.isError && !fieldError ? (
        <Notice tone="danger">{errorMessage(t, request.error)}</Notice>
      ) : null}
      {cancel.isError ? <Notice tone="danger">{errorMessage(t, cancel.error)}</Notice> : null}
      <Button
        variant="secondary"
        loading={request.isPending}
        disabled={!newEmail.trim() || !password}
        onPress={() => request.mutate()}
      >
        {t('settings.email.submit')}
      </Button>
    </SettingsSection>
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

function HouseholdPhotosSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const { workspace, admin, refresh } = useHousehold();
  const photo = useMutation({
    mutationFn: ({ slot, picked }: { slot: WorkspacePhotoSlot; picked: PickedPhoto | null }) =>
      picked
        ? apiClient.uploadWorkspacePhoto(slot, picked.file, picked.name)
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
      <HouseholdHeader name={detail.name} avatarId={detail.avatarId} coverId={detail.coverId} />
      {admin ? (
        <>
          <Col gap={space[2]}>
            <Text variant="bodyStrong">{t('settings.photos.cover')}</Text>
            <Text variant="caption" color="inkMuted">
              {t('settings.photos.coverHint')}
            </Text>
            <PhotoActions
              shape="cover"
              hasPhoto={detail.coverId !== null}
              pending={pending('cover')}
              onPick={(picked) => photo.mutate({ slot: 'cover', picked })}
              onRemove={() => photo.mutate({ slot: 'cover', picked: null })}
            />
          </Col>
          <Divider />
          <Col gap={space[2]}>
            <Text variant="bodyStrong">{t('settings.photos.avatar')}</Text>
            <Text variant="caption" color="inkMuted">
              {t('settings.photos.avatarHint')}
            </Text>
            <PhotoActions
              shape="avatar"
              hasPhoto={detail.avatarId !== null}
              pending={pending('avatar')}
              onPick={(picked) => photo.mutate({ slot: 'avatar', picked })}
              onRemove={() => photo.mutate({ slot: 'avatar', picked: null })}
            />
          </Col>
        </>
      ) : null}
      {photo.isError ? <Notice tone="danger">{errorMessage(t, photo.error)}</Notice> : null}
    </SettingsSection>
  );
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

/** What each role can do, so picking one in an invite is not a guess. */
function RolesGuideSection() {
  const t = useT();
  return (
    <SettingsSection
      title={t('settings.rolesGuide.title')}
      description={t('settings.rolesGuide.private')}
    >
      {roles.map((value, index) => (
        <View key={value}>
          {index > 0 ? <Divider /> : null}
          <Col gap={2} style={{ paddingTop: index > 0 ? space[3] : 0 }}>
            <Text variant="bodyStrong">{t(`roles.${value}`)}</Text>
            <Text color="inkMuted">{t(`settings.rolesGuide.${value}`)}</Text>
          </Col>
        </View>
      ))}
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
                  <PhotoAvatar name={member.name} imageId={member.avatarId} />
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

      <RolesGuideSection />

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

/** Google and GitHub accounts that sign in to this one. */
function SignInMethodsSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const providers = useOAuthProviders();
  const link = useMutation({
    mutationFn: async (provider: OAuthProviderName) => {
      const params = await runOAuth(provider, 'link');
      if (params) throwIfCallbackError(params);
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me() }),
  });
  const unlink = useMutation({
    mutationFn: (provider: OAuthProviderName) => apiClient.unlinkOAuth(provider),
    onSuccess: (next) => queryClient.setQueryData(queryKeys.me(), next),
  });
  if (!me.data) return null;
  const linkedList = me.data.user.signIn.oauth;
  const shown = [...new Set([...(providers.data ?? []), ...linkedList])];
  if (shown.length === 0) return null;
  const error = link.error ?? unlink.error;
  return (
    <SettingsSection title={t('settings.signIn.title')} description={t('settings.signIn.body')}>
      {shown.map((provider, index) => {
        const linked = linkedList.includes(provider);
        return (
          <View key={provider}>
            {index > 0 ? <Divider /> : null}
            <Row gap={space[3]} style={{ paddingTop: index > 0 ? space[3] : 0 }}>
              <ProviderMark provider={provider} size={22} />
              <Col gap={2} style={{ flex: 1 }}>
                <Text variant="bodyStrong">{t(`auth.oauth.providers.${provider}`)}</Text>
                <Text variant="caption" color="inkMuted">
                  {linked ? t('settings.signIn.linked') : t('settings.signIn.notLinked')}
                </Text>
              </Col>
              {linked ? (
                <Button
                  variant="dangerGhost"
                  size="sm"
                  loading={unlink.isPending && unlink.variables === provider}
                  onPress={() => unlink.mutate(provider)}
                >
                  {t('settings.signIn.unlink')}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  loading={link.isPending && link.variables === provider}
                  onPress={() => link.mutate(provider)}
                >
                  {t('settings.signIn.link')}
                </Button>
              )}
            </Row>
          </View>
        );
      })}
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
    </SettingsSection>
  );
}

function PasswordSection() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const hasPassword = me.data?.user.signIn.password ?? true;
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
  const fieldError = fieldErrors(t, change.error).newPassword;
  return (
    <SettingsSection
      title={t('settings.password')}
      description={hasPassword ? t('settings.passwordBody') : t('settings.passwordBodyNone')}
    >
      {hasPassword ? (
        <TextField
          label={t('auth.fields.currentPassword')}
          value={current}
          onChangeText={setCurrent}
          secureTextEntry
          autoComplete="current-password"
        />
      ) : null}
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
        disabled={(hasPassword && !current) || !next}
        onPress={() => change.mutate()}
      >
        {hasPassword ? t('settings.changePassword') : t('settings.setPassword')}
      </Button>
    </SettingsSection>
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
            <IconPlate
              icon={describeUserAgent(session.userAgent).mobile ? Smartphone : Monitor}
              size={36}
            />
            <Col gap={2} style={{ flex: 1 }}>
              <Text numberOfLines={1}>{deviceLabel(t, session.userAgent)}</Text>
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
