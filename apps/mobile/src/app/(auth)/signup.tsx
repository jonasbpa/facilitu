import {
  invitePreviewQueryOptions,
  queryKeys,
  signupStatusQueryOptions,
} from '@facilitu/api-client';
import { PASSWORD_MIN_LENGTH } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { AuthFrame } from '@/components/auth-frame';
import { OAuthButtons } from '@/components/oauth';
import { Button, LinkText, Loading, Notice, Text, TextField } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';

export default function Signup() {
  const t = useT();
  const { invite } = useLocalSearchParams<{ invite?: string }>();
  const queryClient = useQueryClient();
  const preview = useQuery({
    ...invitePreviewQueryOptions(apiClient, invite ?? ''),
    enabled: Boolean(invite),
  });
  const status = useQuery({ ...signupStatusQueryOptions(apiClient), enabled: !invite });
  const availability = invite ? preview : status;
  const bootstrapRequired = !invite && status.data?.bootstrapRequired;
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [bootstrapToken, setBootstrapToken] = useState('');
  const signup = useMutation({
    mutationFn: () =>
      apiClient.signup({
        name,
        email: invite ? (preview.data?.email ?? email) : email.trim(),
        password,
        ...(invite ? { inviteToken: invite } : { workspaceName }),
        ...(bootstrapRequired && bootstrapToken.trim() ? { bootstrapToken } : {}),
      }),
    onSuccess: (me) => {
      queryClient.setQueryData(queryKeys.me(), me);
      void queryClient.invalidateQueries({ queryKey: queryKeys.signupStatus() });
    },
  });
  const fields = fieldErrors(t, signup.error);
  const loginLink = (
    <LinkText onPress={() => router.replace('/login')}>{t('auth.signup.login')}</LinkText>
  );

  if (availability.isPending) {
    return (
      <AuthFrame title={t('auth.signup.title')}>
        <Loading />
      </AuthFrame>
    );
  }

  let signupNotice: string | undefined;
  if (availability.isError) {
    signupNotice = errorMessage(t, availability.error);
  } else if (preview.data && preview.data.status !== 'PENDING') {
    signupNotice = t(`auth.invite.status.${preview.data.status}`);
  } else if (!invite && status.data?.signupOpen === false) {
    signupNotice = bootstrapRequired
      ? t('auth.signup.setupUnavailable')
      : t('errors:SIGNUP_CLOSED');
  }
  if (signupNotice) {
    return (
      <AuthFrame title={t('auth.signup.title')}>
        <Notice tone={availability.isError ? 'danger' : 'warning'}>{signupNotice}</Notice>
        {loginLink}
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title={
        preview.data
          ? t('auth.signup.inviteTitle', { workspace: preview.data.workspaceName })
          : t('auth.signup.title')
      }
    >
      {preview.data ? (
        <Text color="inkMuted">
          {t('auth.signup.inviteBody', {
            inviter: preview.data.invitedByName,
            email: preview.data.email,
          })}
        </Text>
      ) : null}
      <TextField
        label={t('auth.fields.name')}
        value={name}
        onChangeText={setName}
        autoComplete="name"
        error={fields.name}
      />
      <TextField
        label={t('auth.fields.email')}
        value={preview.data?.email ?? email}
        onChangeText={setEmail}
        editable={!preview.data}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        error={fields.email}
      />
      <TextField
        label={t('auth.fields.password')}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="new-password"
        hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
        error={fields.password}
      />
      {invite ? null : (
        <TextField
          label={t('auth.fields.workspaceName')}
          hint={t('auth.signup.workspaceHint')}
          value={workspaceName}
          onChangeText={setWorkspaceName}
          error={fields.workspaceName}
        />
      )}
      {bootstrapRequired ? (
        <TextField
          label={t('auth.signup.bootstrapToken')}
          value={bootstrapToken}
          onChangeText={setBootstrapToken}
          secureTextEntry
          autoCapitalize="none"
          autoComplete="off"
          error={fields.bootstrapToken}
        />
      ) : null}
      {signup.isError ? <Notice tone="danger">{errorMessage(t, signup.error)}</Notice> : null}
      <Button loading={signup.isPending} onPress={() => signup.mutate()}>
        {t('auth.signup.submit')}
      </Button>
      {bootstrapRequired ? null : (
        <OAuthButtons
          onSignedIn={(me) => queryClient.setQueryData(queryKeys.me(), me)}
          onMfa={(mfa) => router.replace({ pathname: '/login', params: { mfa } })}
        />
      )}
      <Text color="inkMuted">{t('auth.signup.haveAccount')}</Text>
      {loginLink}
    </AuthFrame>
  );
}
