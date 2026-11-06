import { queryKeys } from '@facilitu/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Loading, Notice } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_auth/confirm-email')({
  validateSearch: z.object({ token: z.string().optional() }),
  component: ConfirmEmail,
});

function ConfirmEmail() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { token } = Route.useSearch();
  const queryClient = useQueryClient();
  const confirm = useMutation({
    mutationFn: (value: string) => apiClient.confirmEmailChange(value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me() }),
  });
  const { mutate } = confirm;

  useEffect(() => {
    if (token) mutate(token);
  }, [token, mutate]);

  return (
    <>
      <h1 className="text-heading">{t('auth.confirmEmail.title')}</h1>
      {!token ? <Notice tone="danger">{t('auth.reset.missingToken')}</Notice> : null}
      {confirm.isPending ? <Loading /> : null}
      {confirm.isSuccess ? <Notice tone="positive">{t('auth.confirmEmail.done')}</Notice> : null}
      {confirm.isError ? <Notice tone="danger">{errorMessage(t, confirm.error)}</Notice> : null}
      <Link to="/" className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}>
        {t('auth.confirmEmail.continue')}
      </Link>
    </>
  );
}
