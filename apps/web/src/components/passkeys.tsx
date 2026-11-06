import { queryKeys } from '@facilitu/api-client';
import type { AuthResponse } from '@facilitu/contracts';
import { isMfaChallenge } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import {
  browserSupportsWebAuthn,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  startAuthentication,
  startRegistration,
  WebAuthnError,
} from '@simplewebauthn/browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fingerprint, KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import { SettingsSection } from './settings-layout';
import { Button, Notice, StatusPill } from './ui';

/** The person closed the system prompt: not an error worth a red box. */
function cancelled(error: unknown): boolean {
  return (
    (error instanceof WebAuthnError && error.code === 'ERROR_CEREMONY_ABORTED') ||
    (error instanceof DOMException && error.name === 'NotAllowedError')
  );
}

/** "Chrome no Windows": enough to tell passkeys apart in the list. */
function deviceName(t: (key: string, options?: Record<string, string>) => string): string {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : null;
  const system = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Mac OS/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : null;
  return browser && system
    ? t('settings.passkeys.defaultName', { browser, system })
    : t('settings.passkeys.unknownDevice');
}

/** "Sign in with a passkey" on the login page; the device lists its passkeys for this site. */
export function PasskeySignIn({
  onSignedIn,
  onMfa,
}: {
  onSignedIn: (response: AuthResponse) => Promise<void> | void;
  onMfa: (mfaToken: string) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const signIn = useMutation({
    mutationFn: async () => {
      const options = await apiClient.passkeyLoginOptions();
      const credential = await startAuthentication({
        optionsJSON: options as unknown as PublicKeyCredentialRequestOptionsJSON,
      });
      return apiClient.passkeyLogin(credential as unknown as Record<string, unknown>);
    },
    onSuccess: async (response) => {
      if (isMfaChallenge(response)) onMfa(response.mfaToken);
      else await onSignedIn(response);
    },
  });
  if (!browserSupportsWebAuthn()) return null;
  return (
    <div className="flex flex-col gap-2">
      <Button
        variant="secondary"
        loading={signIn.isPending}
        icon={<Fingerprint aria-hidden className="size-4" />}
        onClick={() => signIn.mutate()}
      >
        {t('auth.passkey.signIn')}
      </Button>
      {signIn.isError ? (
        <Notice tone={cancelled(signIn.error) ? 'warning' : 'danger'}>
          {cancelled(signIn.error) ? t('auth.passkey.cancelled') : errorMessage(t, signIn.error)}
        </Notice>
      ) : null}
    </div>
  );
}

export function PasskeySettings() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const passkeys = useQuery({
    queryKey: ['auth', 'passkeys'],
    queryFn: ({ signal }) => apiClient.listPasskeys(signal),
  });
  const refresh = async (list: Awaited<ReturnType<typeof apiClient.listPasskeys>>) => {
    queryClient.setQueryData(['auth', 'passkeys'], list);
    await queryClient.invalidateQueries({ queryKey: queryKeys.me() });
  };
  const add = useMutation({
    mutationFn: async () => {
      const options = await apiClient.passkeyRegistrationOptions();
      const credential = await startRegistration({
        optionsJSON: options as unknown as PublicKeyCredentialCreationOptionsJSON,
      });
      return apiClient.registerPasskey(
        credential as unknown as Record<string, unknown>,
        deviceName(t as never),
      );
    },
    onSuccess: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiClient.removePasskey(id),
    onSuccess: refresh,
  });
  const supported = browserSupportsWebAuthn();
  const list = passkeys.data ?? [];
  const error = remove.error ?? (add.error && !cancelled(add.error) ? add.error : null);

  return (
    <SettingsSection
      title={t('settings.passkeys.title')}
      description={t('settings.passkeys.body')}
      footer={
        supported ? (
          <Button
            size="sm"
            variant="secondary"
            loading={add.isPending}
            icon={<KeyRound aria-hidden className="size-4" />}
            onClick={() => add.mutate()}
          >
            {t('settings.passkeys.add')}
          </Button>
        ) : (
          <span className="mr-auto text-ink-muted">{t('settings.passkeys.unsupported')}</span>
        )
      }
    >
      {list.length === 0 ? (
        <p className="text-ink-muted">{t('settings.passkeys.empty')}</p>
      ) : (
        <ul className="-mx-5 flex flex-col divide-y divide-line border-y border-line">
          {list.map((passkey) => (
            <li key={passkey.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
              <span
                aria-hidden
                className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-sunken text-ink-muted"
              >
                <KeyRound className="size-[18px]" strokeWidth={1.75} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex items-center gap-2">
                  <span className="truncate text-body-strong">{passkey.name}</span>
                  {passkey.synced ? (
                    <StatusPill tone="brand">{t('settings.passkeys.synced')}</StatusPill>
                  ) : null}
                </span>
                <span className="text-caption text-ink-muted normal-case">
                  {passkey.lastUsedAt
                    ? t('settings.passkeys.lastUsed', {
                        date: formatDate(passkey.lastUsedAt, 'sentence'),
                      })
                    : t('settings.passkeys.created', {
                        date: formatDate(passkey.createdAt, 'sentence'),
                      })}
                </span>
              </span>
              <Button
                variant="dangerGhost"
                size="sm"
                loading={remove.isPending && remove.variables === passkey.id}
                onClick={() => remove.mutate(passkey.id)}
              >
                {t('settings.passkeys.remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
    </SettingsSection>
  );
}
