import {
  invitePreviewQueryOptions,
  queryKeys,
  signupStatusQueryOptions,
} from '@facilitu/api-client';
import { PASSWORD_MIN_LENGTH } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { OAuthButtons } from '../../components/oauth-buttons';
import { Button, Loading, Notice, TextField } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage, fieldErrors } from '../../lib/errors';

export const Route = createFileRoute('/_auth/signup')({
  validateSearch: z.object({ invite: z.string().optional() }),
  component: Signup,
});

function Signup() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { invite } = Route.useSearch();
  const navigate = useNavigate();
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
        email: invite ? (preview.data?.email ?? email) : email,
        password,
        ...(invite ? { inviteToken: invite } : { workspaceName }),
        ...(bootstrapRequired && bootstrapToken.trim() ? { bootstrapToken } : {}),
      }),
    onSuccess: async (me) => {
      queryClient.setQueryData(queryKeys.me(), me);
      void queryClient.invalidateQueries({ queryKey: queryKeys.signupStatus() });
      await navigate({ to: '/' });
    },
  });
  const fields = fieldErrors(t, signup.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    signup.mutate();
  }

  const loginLink = (
    <Link to="/login" className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}>
      {t('auth.signup.login')}
    </Link>
  );

  if (availability.isPending) return <Loading />;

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
      <>
        <h1 className="text-heading">{t('auth.signup.title')}</h1>
        <Notice tone={availability.isError ? 'danger' : 'warning'}>{signupNotice}</Notice>
        {loginLink}
      </>
    );
  }

  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-heading">
          {preview.data
            ? t('auth.signup.inviteTitle', { workspace: preview.data.workspaceName })
            : t('auth.signup.title')}
        </h1>
        {preview.data ? (
          <p className="text-ink-muted">
            {t('auth.signup.inviteBody', {
              inviter: preview.data.invitedByName,
              email: preview.data.email,
            })}
          </p>
        ) : null}
      </div>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('auth.fields.name')}
          autoComplete="name"
          required
          value={name}
          error={fields.name}
          onChange={(event) => setName(event.target.value)}
        />
        <TextField
          label={t('auth.fields.email')}
          type="email"
          autoComplete="email"
          required
          readOnly={Boolean(preview.data)}
          value={preview.data?.email ?? email}
          error={fields.email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <TextField
          label={t('auth.fields.password')}
          type="password"
          autoComplete="new-password"
          required
          minLength={PASSWORD_MIN_LENGTH}
          hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
          value={password}
          error={fields.password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {invite ? null : (
          <TextField
            label={t('auth.fields.workspaceName')}
            hint={t('auth.signup.workspaceHint')}
            required
            value={workspaceName}
            error={fields.workspaceName}
            onChange={(event) => setWorkspaceName(event.target.value)}
          />
        )}
        {bootstrapRequired ? (
          <TextField
            label={t('auth.signup.bootstrapToken')}
            type="password"
            autoComplete="off"
            required
            value={bootstrapToken}
            error={fields.bootstrapToken}
            onChange={(event) => setBootstrapToken(event.target.value)}
          />
        ) : null}
        {signup.isError ? <Notice tone="danger">{errorMessage(t, signup.error)}</Notice> : null}
        <Button type="submit" loading={signup.isPending}>
          {t('auth.signup.submit')}
        </Button>
      </form>
      {bootstrapRequired ? null : <OAuthButtons />}
      <p className="text-ink-muted">
        {t('auth.signup.haveAccount')} {loginLink}
      </p>
    </>
  );
}
