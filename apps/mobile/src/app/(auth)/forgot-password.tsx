import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState } from 'react';

import { AuthFrame } from '@/components/auth-frame';
import { Button, LinkText, Notice, Text, TextField } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';

export default function ForgotPassword() {
  const t = useT();
  const [email, setEmail] = useState('');
  const forgot = useMutation({ mutationFn: () => apiClient.forgotPassword(email.trim()) });
  return (
    <AuthFrame title={t('auth.forgot.title')}>
      <Text color="inkMuted">{t('auth.forgot.body')}</Text>
      {forgot.isSuccess ? (
        <Notice tone="positive">{t('auth.forgot.sent')}</Notice>
      ) : (
        <>
          <TextField
            label={t('auth.fields.email')}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
          />
          {forgot.isError ? <Notice tone="danger">{errorMessage(t, forgot.error)}</Notice> : null}
          <Button loading={forgot.isPending} onPress={() => forgot.mutate()}>
            {t('auth.forgot.submit')}
          </Button>
        </>
      )}
      <LinkText onPress={() => router.replace('/login')}>{t('auth.forgot.back')}</LinkText>
    </AuthFrame>
  );
}
