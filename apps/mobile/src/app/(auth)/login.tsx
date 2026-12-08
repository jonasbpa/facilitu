import { queryKeys, signupStatusQueryOptions } from '@facilitu/api-client';
import { type AuthResponse, isMfaChallenge } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { AuthFrame } from '@/components/auth-frame';
import { MfaStep } from '@/components/mfa';
import { OAuthButtons } from '@/components/oauth';
import { PasskeySignIn } from '@/components/passkeys';
import { Button, Col, LinkText, Notice, Text, TextField } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';

/** Only paths inside the app. */
function safeRedirect(target: string | undefined): string | null {
  return target?.startsWith('/') && !target.startsWith('//') ? target : null;
}

export default function Login() {
  const t = useT();
  const { redirect, mfa } = useLocalSearchParams<{ redirect?: string; mfa?: string }>();
  const queryClient = useQueryClient();
  const signupStatus = useQuery(signupStatusQueryOptions(apiClient));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // A Google/GitHub sign-in started on the sign-up screen may land here for the 2FA code.
  const [mfaToken, setMfaToken] = useState<string | null>(mfa ?? null);
  function signedIn(me: AuthResponse) {
    // Holding tokens now swaps this stack for the app.
    queryClient.setQueryData(queryKeys.me(), me);
    const target = safeRedirect(redirect);
    if (target) router.replace(target);
  }
  const login = useMutation({
    mutationFn: () => apiClient.login({ email: email.trim(), password }),
    onSuccess: (response) => {
      if (isMfaChallenge(response)) setMfaToken(response.mfaToken);
      else signedIn(response);
    },
  });

  if (mfaToken) {
    return (
      <AuthFrame title={t('auth.mfa.title')}>
        <MfaStep
          mfaToken={mfaToken}
          onSignedIn={signedIn}
          onBack={() => {
            setMfaToken(null);
            setPassword('');
          }}
        />
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={t('auth.login.title')}>
      <TextField
        label={t('auth.fields.email')}
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoComplete="email"
        keyboardType="email-address"
        textContentType="username"
      />
      <TextField
        label={t('auth.fields.password')}
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoComplete="current-password"
        textContentType="password"
        returnKeyType="go"
        onSubmitEditing={() => login.mutate()}
      />
      {login.isError ? <Notice tone="danger">{errorMessage(t, login.error)}</Notice> : null}
      <Button loading={login.isPending} onPress={() => login.mutate()}>
        {t('auth.login.submit')}
      </Button>
      <PasskeySignIn onSignedIn={signedIn} onMfa={setMfaToken} />
      <OAuthButtons onSignedIn={signedIn} onMfa={setMfaToken} />
      <Col gap={8}>
        <LinkText onPress={() => router.push('/forgot-password')}>
          {t('auth.login.forgot')}
        </LinkText>
        {signupStatus.isSuccess && signupStatus.data.signupOpen ? (
          <>
            <Text color="inkMuted">{t('auth.login.noAccount')}</Text>
            <LinkText onPress={() => router.push('/signup')}>{t('auth.login.signup')}</LinkText>
          </>
        ) : null}
      </Col>
    </AuthFrame>
  );
}
