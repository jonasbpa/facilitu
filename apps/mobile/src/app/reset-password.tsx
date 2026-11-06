import { PASSWORD_MIN_LENGTH } from '@facilitu/contracts';
import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { AuthFrame } from '@/components/auth-frame';
import { Button, LinkText, Notice, TextField } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';

/** Outside the signed-in and signed-out groups: the email link works in either state. */
export default function ResetPassword() {
  const t = useT();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const [password, setPassword] = useState('');
  const reset = useMutation({ mutationFn: () => apiClient.resetPassword(token ?? '', password) });
  const back = <LinkText onPress={() => router.replace('/')}>{t('auth.forgot.back')}</LinkText>;

  if (!token) {
    return (
      <AuthFrame title={t('auth.reset.title')}>
        <Notice tone="danger">{t('auth.reset.missingToken')}</Notice>
        {back}
      </AuthFrame>
    );
  }
  return (
    <AuthFrame title={t('auth.reset.title')}>
      {reset.isSuccess ? (
        <Notice tone="positive">{t('auth.reset.done')}</Notice>
      ) : (
        <>
          <TextField
            label={t('auth.fields.newPassword')}
            value={password}
            onChangeText={setPassword}
            secureTextEntry
            autoComplete="new-password"
            hint={t('auth.fields.passwordHint', { minimum: PASSWORD_MIN_LENGTH })}
            error={fieldErrors(t, reset.error).password}
          />
          {reset.isError ? <Notice tone="danger">{errorMessage(t, reset.error)}</Notice> : null}
          <Button loading={reset.isPending} onPress={() => reset.mutate()}>
            {t('auth.reset.submit')}
          </Button>
        </>
      )}
      {back}
    </AuthFrame>
  );
}
