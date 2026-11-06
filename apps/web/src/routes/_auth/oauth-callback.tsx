import { queryKeys } from '@facilitu/api-client';
import {
  type AuthResponse,
  errorCodeSchema,
  isMfaChallenge,
  oauthProviderSchema,
} from '@facilitu/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { MfaStep } from '../../components/mfa-step';
import { Loading, Notice } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { safeRedirect } from './login';

/** Where Google and GitHub send the browser back, through the API's callback. */
export const Route = createFileRoute('/_auth/oauth-callback')({
  validateSearch: z.object({
    code: z.string().optional(),
    error: z.string().optional(),
    linked: z.string().optional(),
    redirect: z.string().optional(),
  }),
  component: OAuthCallback,
});

function OAuthCallback() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mfaToken, setMfaToken] = useState<string | null>(null);

  async function signedIn(me: AuthResponse) {
    queryClient.setQueryData(queryKeys.me(), me);
    await navigate({ to: safeRedirect(search.redirect) });
  }
  const exchange = useMutation({
    mutationFn: (code: string) => apiClient.oauthExchange(code),
    onSuccess: async (response) => {
      if (isMfaChallenge(response)) setMfaToken(response.mfaToken);
      else await signedIn(response);
    },
  });
  const { mutate } = exchange;

  useEffect(() => {
    if (search.code) mutate(search.code);
  }, [search.code, mutate]);

  const linked = oauthProviderSchema.safeParse(search.linked);
  useEffect(() => {
    if (!linked.success) return;
    void queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    void navigate({ to: '/settings', search: { section: 'security' } });
  }, [linked.success, navigate, queryClient]);

  if (mfaToken) {
    return (
      <MfaStep
        mfaToken={mfaToken}
        onSignedIn={signedIn}
        onBack={() => void navigate({ to: '/login' })}
      />
    );
  }

  const code = errorCodeSchema.safeParse(search.error);
  return (
    <>
      <h1 className="text-heading">{t('auth.oauth.title')}</h1>
      {exchange.isPending || (search.code && exchange.isIdle) || linked.success ? (
        <div className="flex items-center gap-3 text-ink-muted">
          <Loading />
          {t('auth.oauth.working')}
        </div>
      ) : null}
      {search.error ? (
        <Notice tone="danger">
          {code.success ? t(`errors:${code.data}`) : t('errors:OAUTH_FAILED')}
        </Notice>
      ) : null}
      {exchange.isError ? <Notice tone="danger">{errorMessage(t, exchange.error)}</Notice> : null}
      {search.error || exchange.isError ? (
        <Link
          to="/login"
          className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}
        >
          {t('auth.oauth.back')}
        </Link>
      ) : null}
    </>
  );
}
