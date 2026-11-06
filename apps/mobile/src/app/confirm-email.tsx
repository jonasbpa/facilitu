import { queryKeys } from '@facilitu/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';

import { AuthFrame } from '@/components/auth-frame';
import { LinkText, Loading, Notice } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';

export default function ConfirmEmail() {
  const t = useT();
  const { token } = useLocalSearchParams<{ token?: string }>();
  const queryClient = useQueryClient();
  const verify = useMutation({
    mutationFn: (value: string) => apiClient.confirmEmailChange(value),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.me() }),
  });
  const { mutate } = verify;

  useEffect(() => {
    if (token) mutate(token);
  }, [token, mutate]);

  return (
    <AuthFrame title={t('auth.confirmEmail.title')}>
      {!token ? <Notice tone="danger">{t('auth.reset.missingToken')}</Notice> : null}
      {verify.isPending ? <Loading /> : null}
      {verify.isSuccess ? <Notice tone="positive">{t('auth.confirmEmail.done')}</Notice> : null}
      {verify.isError ? <Notice tone="danger">{errorMessage(t, verify.error)}</Notice> : null}
      <LinkText onPress={() => router.replace('/')}>{t('auth.confirmEmail.continue')}</LinkText>
    </AuthFrame>
  );
}
