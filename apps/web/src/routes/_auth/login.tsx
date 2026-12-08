import { queryKeys, signupStatusQueryOptions } from '@facilitu/api-client';
import { type AuthResponse, isMfaChallenge } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { MfaStep } from '../../components/mfa-step';
import { OAuthButtons } from '../../components/oauth-buttons';
import { PasskeySignIn } from '../../components/passkeys';
import { Button, Notice, TextField } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_auth/login')({
  validateSearch: z.object({ redirect: z.string().optional() }),
  component: Login,
});

/** Only paths inside the app, never another site. */
export function safeRedirect(target: string | undefined): string {
  return target && target.startsWith('/') && !target.startsWith('//') ? target : '/';
}

function Login() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { redirect } = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signupStatus = useQuery(signupStatusQueryOptions(apiClient));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  async function signedIn(me: AuthResponse) {
    queryClient.setQueryData(queryKeys.me(), me);
    await navigate({ to: safeRedirect(redirect) });
  }
  const login = useMutation({
    mutationFn: () => apiClient.login({ email, password }),
    onSuccess: async (response) => {
      if (isMfaChallenge(response)) setMfaToken(response.mfaToken);
      else await signedIn(response);
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    login.mutate();
  }

  if (mfaToken) {
    return (
      <MfaStep
        mfaToken={mfaToken}
        onSignedIn={signedIn}
        onBack={() => {
          setMfaToken(null);
          setPassword('');
        }}
      />
    );
  }

  return (
    <>
      <h1 className="text-heading">{t('auth.login.title')}</h1>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('auth.fields.email')}
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
        />
        <TextField
          label={t('auth.fields.password')}
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
        {login.isError ? <Notice tone="danger">{errorMessage(t, login.error)}</Notice> : null}
        <Button type="submit" loading={login.isPending}>
          {t('auth.login.submit')}
        </Button>
      </form>
      <OAuthButtons redirect={redirect}>
        <PasskeySignIn onSignedIn={signedIn} onMfa={setMfaToken} />
      </OAuthButtons>
      <div className="flex flex-col gap-2">
        <Link
          to="/forgot-password"
          className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}
        >
          {t('auth.login.forgot')}
        </Link>
        {signupStatus.isSuccess && signupStatus.data.signupOpen ? (
          <p className="text-ink-muted">
            {t('auth.login.noAccount')}{' '}
            <Link
              to="/signup"
              className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}
            >
              {t('auth.login.signup')}
            </Link>
          </p>
        ) : null}
      </div>
    </>
  );
}
