import { queryKeys } from '@facilitu/api-client';
import { type AuthResponse, isMfaChallenge, type Passkey } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, KeyRound } from 'lucide-react-native';
import { View } from 'react-native';

import {
  Button,
  Col,
  Divider,
  IconPlate,
  Notice,
  Row,
  SettingsSection,
  StatusPill,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';
import {
  createPasskey,
  passkeyCancelled,
  passkeysSupported,
  signInWithPasskey,
} from '@/lib/passkey';

/** "Sign in with a passkey" on the login screen. */
export function PasskeySignIn({
  onSignedIn,
  onMfa,
}: {
  onSignedIn: (response: AuthResponse) => void;
  onMfa: (mfaToken: string) => void;
}) {
  const t = useT();
  const signIn = useMutation({
    mutationFn: signInWithPasskey,
    onSuccess: (response) => {
      if (isMfaChallenge(response)) onMfa(response.mfaToken);
      else onSignedIn(response);
    },
  });
  if (!passkeysSupported()) return null;
  return (
    <View style={{ gap: space[2] }}>
      <Button
        variant="secondary"
        icon={Fingerprint}
        loading={signIn.isPending}
        onPress={() => signIn.mutate()}
      >
        {t('auth.passkey.signIn')}
      </Button>
      {signIn.isError ? (
        <Notice tone={passkeyCancelled(signIn.error) ? 'warning' : 'danger'}>
          {passkeyCancelled(signIn.error)
            ? t('auth.passkey.cancelled')
            : errorMessage(t, signIn.error)}
        </Notice>
      ) : null}
    </View>
  );
}

export function PasskeySettings() {
  const t = useT();
  const queryClient = useQueryClient();
  const passkeys = useQuery({
    queryKey: ['auth', 'passkeys'],
    queryFn: ({ signal }) => apiClient.listPasskeys(signal),
  });
  const refresh = async (list: Passkey[]) => {
    queryClient.setQueryData(['auth', 'passkeys'], list);
    await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
  };
  const add = useMutation({ mutationFn: createPasskey, onSuccess: refresh });
  const remove = useMutation({
    mutationFn: (id: string) => apiClient.removePasskey(id),
    onSuccess: refresh,
  });
  const supported = passkeysSupported();
  const list = passkeys.data ?? [];
  const error = remove.error ?? (add.error && !passkeyCancelled(add.error) ? add.error : null);

  return (
    <SettingsSection title={t('settings.passkeys.title')} description={t('settings.passkeys.body')}>
      {list.length === 0 ? <Text color="inkMuted">{t('settings.passkeys.empty')}</Text> : null}
      {list.map((passkey, index) => (
        <View key={passkey.id}>
          {index > 0 ? <Divider /> : null}
          <Row gap={space[3]} style={{ paddingTop: index > 0 ? space[3] : 0 }}>
            <IconPlate icon={KeyRound} size={36} />
            <Col gap={2} style={{ flex: 1 }}>
              <Row gap={space[2]}>
                <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {passkey.name}
                </Text>
                {passkey.synced ? (
                  <StatusPill tone="brand">{t('settings.passkeys.synced')}</StatusPill>
                ) : null}
              </Row>
              <Text variant="caption" color="inkMuted">
                {passkey.lastUsedAt
                  ? t('settings.passkeys.lastUsed', {
                      date: formatDate(passkey.lastUsedAt, 'sentence'),
                    })
                  : t('settings.passkeys.created', {
                      date: formatDate(passkey.createdAt, 'sentence'),
                    })}
              </Text>
            </Col>
            <Button
              variant="dangerGhost"
              size="sm"
              loading={remove.isPending && remove.variables === passkey.id}
              onPress={() => remove.mutate(passkey.id)}
            >
              {t('settings.passkeys.remove')}
            </Button>
          </Row>
        </View>
      ))}
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      {supported ? (
        <Button
          variant="secondary"
          icon={KeyRound}
          loading={add.isPending}
          onPress={() => add.mutate()}
        >
          {t('settings.passkeys.add')}
        </Button>
      ) : (
        <Text color="inkMuted">{t('settings.passkeys.unsupported')}</Text>
      )}
    </SettingsSection>
  );
}
