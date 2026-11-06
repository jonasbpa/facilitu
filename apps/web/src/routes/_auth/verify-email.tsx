import { queryKeys } from '@facilitoo/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Loading, Notice } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_auth/verify-email')({
  validateSearch: z.object({ token: z.string().optional() }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { token } = Route.useSearch();
  const queryClient = useQueryClient();
  const verify = useMutation({
    mutationFn: (value: string) => apiClient.verifyEmail(value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me() }),
  });
  const { mutate } = verify;

  useEffect(() => {
    if (token) mutate(token);
  }, [token, mutate]);

  return (
    <>
      <h1 className="text-heading">{t('auth.verify.title')}</h1>
      {!token ? <Notice tone="danger">{t('auth.reset.missingToken')}</Notice> : null}
      {verify.isPending ? <Loading /> : null}
      {verify.isSuccess ? <Notice tone="positive">{t('auth.verify.done')}</Notice> : null}
      {verify.isError ? <Notice tone="danger">{errorMessage(t, verify.error)}</Notice> : null}
      <Link to="/" className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}>
        {t('auth.verify.continue')}
      </Link>
    </>
  );
}
