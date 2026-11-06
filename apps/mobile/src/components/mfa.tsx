import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import type { AuthResponse, TotpSetupResponse } from '@facilitu/contracts';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Share2 } from 'lucide-react-native';
import { useState } from 'react';
import { Linking, Share, View } from 'react-native';

import {
  Button,
  Col,
  Notice,
  Row,
  SettingsSection,
  StatusPill,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

/** Second sign-in step, after the password or a Google/GitHub sign-in. */
export function MfaStep({
  mfaToken,
  onSignedIn,
  onBack,
}: {
  mfaToken: string;
  onSignedIn: (response: AuthResponse) => void;
  onBack: () => void;
}) {
  const t = useT();
  const [code, setCode] = useState('');
  const verify = useMutation({
    mutationFn: () => apiClient.verifyMfa(mfaToken, code),
    onSuccess: onSignedIn,
  });
  return (
    <>
      <Text color="inkMuted">{t('auth.mfa.body')}</Text>
      <TextField
        label={t('auth.mfa.code')}
        value={code}
        onChangeText={setCode}
        autoFocus
        autoCapitalize="none"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        hint={t('auth.mfa.recoveryHint')}
        returnKeyType="go"
        onSubmitEditing={() => verify.mutate()}
      />
      {verify.isError ? <Notice tone="danger">{errorMessage(t, verify.error)}</Notice> : null}
      <Button loading={verify.isPending} disabled={!code.trim()} onPress={() => verify.mutate()}>
        {t('auth.mfa.submit')}
      </Button>
      <Button variant="ghost" onPress={onBack}>
        {t('auth.mfa.back')}
      </Button>
    </>
  );
}

/** Authenticator app setup; on the phone the otpauth link opens the app directly. */
export function MfaSettings() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const [setup, setSetup] = useState<TotpSetupResponse | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [action, setAction] = useState<'disable' | 'regenerate' | null>(null);
  const [code, setCode] = useState('');

  const start = useMutation({ mutationFn: () => apiClient.setupTotp(), onSuccess: setSetup });
  const confirm = useMutation({
    mutationFn: (kind: 'enable' | 'disable' | 'regenerate') =>
      kind === 'enable'
        ? apiClient.enableTotp(code.trim())
        : kind === 'regenerate'
          ? apiClient.regenerateRecoveryCodes(code.trim())
          : apiClient.disableMfa(code.trim()).then(() => null),
    onSuccess: async (result) => {
      setSetup(null);
      setAction(null);
      setCode('');
      setRecoveryCodes(result?.recoveryCodes ?? null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
    },
  });
  if (!me.data) return null;
  const { mfa } = me.data.user;

  const codeField = (label: string, kind: 'enable' | 'disable' | 'regenerate', submit: string) => (
    <>
      <TextField
        label={label}
        value={code}
        onChangeText={setCode}
        autoCapitalize="none"
        autoComplete="one-time-code"
        textContentType="oneTimeCode"
        keyboardType={kind === 'enable' ? 'number-pad' : 'default'}
      />
      {confirm.isError ? <Notice tone="danger">{errorMessage(t, confirm.error)}</Notice> : null}
      <Row gap={space[2]}>
        <Button
          size="sm"
          loading={confirm.isPending}
          disabled={!code.trim()}
          onPress={() => confirm.mutate(kind)}
        >
          {submit}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onPress={() => {
            setSetup(null);
            setAction(null);
            setCode('');
          }}
        >
          {t('settings.mfa.cancel')}
        </Button>
      </Row>
    </>
  );

  return (
    <SettingsSection
      title={t('settings.mfa.title')}
      description={mfa.totp ? t('settings.mfa.bodyOn') : t('settings.mfa.bodyOff')}
    >
      {recoveryCodes ? (
        <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
      ) : mfa.totp ? (
        <>
          <Row gap={space[2]} wrap>
            <StatusPill tone="positive">{t('settings.mfa.on')}</StatusPill>
            <Text color="inkMuted">
              {t('settings.mfa.codesLeft', { count: mfa.recoveryCodesLeft })}
            </Text>
          </Row>
          {action ? (
            codeField(t('settings.mfa.confirmTitle'), action, t('settings.mfa.confirm'))
          ) : (
            <Row gap={space[2]} wrap>
              <Button variant="secondary" size="sm" onPress={() => setAction('regenerate')}>
                {t('settings.mfa.regenerate')}
              </Button>
              <Button variant="dangerGhost" size="sm" onPress={() => setAction('disable')}>
                {t('settings.mfa.disable')}
              </Button>
            </Row>
          )}
        </>
      ) : setup ? (
        <>
          <Button
            variant="secondary"
            icon={ExternalLink}
            onPress={() => void Linking.openURL(setup.otpauthUrl)}
          >
            {t('settings.mfa.openApp')}
          </Button>
          <Text color="inkMuted">{t('settings.mfa.openAppHint')}</Text>
          <Col gap={space[1]}>
            <Text variant="caption" color="inkMuted" upper>
              {t('settings.mfa.secret')}
            </Text>
            <Text selectable>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</Text>
          </Col>
          {codeField(t('settings.mfa.confirmCode'), 'enable', t('settings.mfa.enable'))}
        </>
      ) : (
        <>
          <Button loading={start.isPending} onPress={() => start.mutate()}>
            {t('settings.mfa.start')}
          </Button>
          {start.isError ? <Notice tone="danger">{errorMessage(t, start.error)}</Notice> : null}
        </>
      )}
    </SettingsSection>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <Col gap={space[3]}>
      <Text variant="bodyStrong">{t('settings.mfa.codesTitle')}</Text>
      <Text color="inkMuted">{t('settings.mfa.codesBody')}</Text>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          rowGap: space[1],
          padding: space[3],
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: colors.line,
          backgroundColor: colors.surfaceSunken,
        }}
      >
        {codes.map((code) => (
          <Text key={code} selectable style={{ width: '50%', fontVariant: ['tabular-nums'] }}>
            {code}
          </Text>
        ))}
      </View>
      <Row gap={space[2]}>
        <Button
          variant="secondary"
          size="sm"
          icon={Share2}
          onPress={() => void Share.share({ message: codes.join('\n') })}
        >
          {t('mobile.share')}
        </Button>
        <Button size="sm" onPress={onDone}>
          {t('settings.mfa.done')}
        </Button>
      </Row>
    </Col>
  );
}
