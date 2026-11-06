import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { Button, Notice, TextField } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_auth/forgot-password')({
  component: ForgotPassword,
});

function ForgotPassword() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [email, setEmail] = useState('');
  const forgot = useMutation({ mutationFn: () => apiClient.forgotPassword(email) });

  function submit(event: FormEvent) {
    event.preventDefault();
    forgot.mutate();
  }

  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-heading">{t('auth.forgot.title')}</h1>
        <p className="text-ink-muted">{t('auth.forgot.body')}</p>
      </div>
      {forgot.isSuccess ? (
        <Notice tone="positive">{t('auth.forgot.sent')}</Notice>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <TextField
            label={t('auth.fields.email')}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          {forgot.isError ? <Notice tone="danger">{errorMessage(t, forgot.error)}</Notice> : null}
          <Button type="submit" loading={forgot.isPending}>
            {t('auth.forgot.submit')}
          </Button>
        </form>
      )}
      <Link
        to="/login"
        className={`rounded-sm text-link underline underline-offset-4 ${focusRing}`}
      >
        {t('auth.forgot.back')}
      </Link>
    </>
  );
}
