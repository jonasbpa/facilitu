import type { AuthResponse } from '@facilitu/contracts';
import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import { Button, Notice, TextField } from './ui';

/** Second sign-in step, after the password or a Google/GitHub sign-in. */
export function MfaStep({
  mfaToken,
  onSignedIn,
  onBack,
}: {
  mfaToken: string;
  onSignedIn: (response: AuthResponse) => Promise<void> | void;
  onBack: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [code, setCode] = useState('');
  const verify = useMutation({
    mutationFn: () => apiClient.verifyMfa(mfaToken, code),
    onSuccess: onSignedIn,
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    verify.mutate();
  }
  return (
    <>
      <h1 className="text-heading">{t('auth.mfa.title')}</h1>
      <p className="text-ink-muted">{t('auth.mfa.body')}</p>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('auth.mfa.code')}
          autoComplete="one-time-code"
          inputMode="text"
          autoFocus
          hint={t('auth.mfa.recoveryHint')}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
        {verify.isError ? <Notice tone="danger">{errorMessage(t, verify.error)}</Notice> : null}
        <Button type="submit" loading={verify.isPending} disabled={!code.trim()}>
          {t('auth.mfa.submit')}
        </Button>
        <Button variant="ghost" onClick={onBack}>
          {t('auth.mfa.back')}
        </Button>
      </form>
    </>
  );
}
