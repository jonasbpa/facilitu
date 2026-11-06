import { PASSWORD_MIN_LENGTH } from '@facilitoo/contracts';
import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Button, Notice, TextField } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage, fieldErrors } from '../../lib/errors';

export const Route = createFileRoute('/_auth/reset-password')({
  validateSearch: z.object({ token: z.string().optional() }),
  component: ResetPassword,
});

function ResetPassword() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { token } = Route.useSearch();
  const [password, setPassword] = useState('');
  const reset = useMutation({ mutationFn: () => apiClient.resetPassword(token ?? '', password) });

  function submit(event: FormEvent) {
    event.preventDefault();
    reset.mutate();
  }

  const login = (
    <Link to="/login" className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}>
      {t('auth.forgot.back')}
    </Link>
  );

  if (!token) {
    return (
      <>
        <h1 className="text-heading">{t('auth.reset.title')}</h1>
        <Notice tone="danger">{t('auth.reset.missingToken')}</Notice>
        {login}
      </>
    );
  }

  return (
    <>
      <h1 className="text-heading">{t('auth.reset.title')}</h1>
      {reset.isSuccess ? (
        <Notice tone="positive">{t('auth.reset.done')}</Notice>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <TextField
            label={t('auth.fields.newPassword')}
            type="password"
            autoComplete="new-password"
            required
            minLength={PASSWORD_MIN_LENGTH}
            hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
            error={fieldErrors(t, reset.error).password}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
          {reset.isError ? <Notice tone="danger">{errorMessage(t, reset.error)}</Notice> : null}
          <Button type="submit" loading={reset.isPending}>
            {t('auth.reset.submit')}
          </Button>
        </form>
      )}
      {login}
    </>
  );
}
