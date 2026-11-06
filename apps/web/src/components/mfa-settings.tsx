import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import type { TotpSetupResponse } from '@facilitu/contracts';
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import QRCode from 'qrcode';
import { type FormEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import { SettingsSection } from './settings-layout';
import { Button, Notice, StatusPill, TextField } from './ui';

/**
 * Authenticator app setup: scan, confirm with the first code, then the recovery codes once.
 * Turning it off or renewing the codes asks for a current code.
 */
export function MfaSettings() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const [setup, setSetup] = useState<TotpSetupResponse | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [action, setAction] = useState<'disable' | 'regenerate' | null>(null);
  const refreshMe = () => queryClient.invalidateQueries({ queryKey: queryKeys.me() });

  const start = useMutation({ mutationFn: () => apiClient.setupTotp(), onSuccess: setSetup });
  const confirm = useMutation({
    mutationFn: ({ kind, code }: { kind: 'enable' | 'disable' | 'regenerate'; code: string }) =>
      kind === 'enable'
        ? apiClient.enableTotp(code)
        : kind === 'regenerate'
          ? apiClient.regenerateRecoveryCodes(code)
          : apiClient.disableMfa(code).then(() => null),
    onSuccess: async (result) => {
      setSetup(null);
      setAction(null);
      setRecoveryCodes(result?.recoveryCodes ?? null);
      await refreshMe();
    },
  });
  const { mfa } = me.user;

  return (
    <SettingsSection
      title={t('settings.mfa.title')}
      description={mfa.totp ? t('settings.mfa.bodyOn') : t('settings.mfa.bodyOff')}
    >
      {recoveryCodes ? (
        <RecoveryCodes codes={recoveryCodes} onDone={() => setRecoveryCodes(null)} />
      ) : mfa.totp ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <StatusPill tone="positive">{t('settings.mfa.on')}</StatusPill>
            <span className="text-ink-muted">
              {t('settings.mfa.codesLeft', { count: mfa.recoveryCodesLeft })}
            </span>
          </div>
          {action ? (
            <CodeForm
              label={t('settings.mfa.confirmTitle')}
              submitLabel={t('settings.mfa.confirm')}
              pending={confirm.isPending}
              error={confirm.error}
              allowRecovery
              onCancel={() => setAction(null)}
              onSubmit={(code) => confirm.mutate({ kind: action, code })}
            />
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" onClick={() => setAction('regenerate')}>
                {t('settings.mfa.regenerate')}
              </Button>
              <Button variant="dangerGhost" size="sm" onClick={() => setAction('disable')}>
                {t('settings.mfa.disable')}
              </Button>
            </div>
          )}
        </div>
      ) : setup ? (
        <div className="flex flex-col gap-4">
          <p>{t('settings.mfa.scan')}</p>
          <div className="flex flex-wrap items-start gap-4">
            <QrImage value={setup.otpauthUrl} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <p className="text-caption text-ink-muted uppercase">{t('settings.mfa.secret')}</p>
              <code className="text-body break-all">{setup.secret.replace(/(.{4})/g, '$1 ')}</code>
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                icon={<Copy aria-hidden className="size-4" />}
                onClick={() => void navigator.clipboard.writeText(setup.secret)}
              >
                {t('settings.mfa.copySecret')}
              </Button>
            </div>
          </div>
          <CodeForm
            label={t('settings.mfa.confirmCode')}
            submitLabel={t('settings.mfa.enable')}
            pending={confirm.isPending}
            error={confirm.error}
            onCancel={() => setSetup(null)}
            onSubmit={(code) => confirm.mutate({ kind: 'enable', code })}
          />
        </div>
      ) : (
        <div>
          <Button size="sm" loading={start.isPending} onClick={() => start.mutate()}>
            {t('settings.mfa.start')}
          </Button>
          {start.isError ? <Notice tone="danger">{errorMessage(t, start.error)}</Notice> : null}
        </div>
      )}
    </SettingsSection>
  );
}

function QrImage({ value }: { value: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toDataURL(value, { margin: 1, width: 176 }).then((url) => {
      if (live) setSrc(url);
    });
    return () => {
      live = false;
    };
  }, [value]);
  return (
    <div className="size-44 shrink-0 rounded-md border border-line bg-white p-1">
      {src ? <img src={src} alt="" className="size-full" /> : null}
    </div>
  );
}

function CodeForm({
  label,
  submitLabel,
  pending,
  error,
  allowRecovery = false,
  onCancel,
  onSubmit,
}: {
  label: string;
  submitLabel: string;
  pending: boolean;
  error: Error | null;
  allowRecovery?: boolean;
  onCancel: () => void;
  onSubmit: (code: string) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [code, setCode] = useState('');
  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit(code.trim());
  }
  return (
    <form onSubmit={submit} className="flex max-w-sm flex-col gap-3" noValidate>
      <TextField
        label={label}
        autoComplete="one-time-code"
        inputMode={allowRecovery ? 'text' : 'numeric'}
        autoFocus
        value={code}
        onChange={(event) => setCode(event.target.value)}
      />
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending} disabled={!code.trim()}>
          {submitLabel}
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('settings.mfa.cancel')}
        </Button>
      </div>
    </form>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      <p className="text-body-strong">{t('settings.mfa.codesTitle')}</p>
      <p className="text-ink-muted">{t('settings.mfa.codesBody')}</p>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-sm border border-line bg-surface-sunken p-3 font-mono sm:max-w-sm">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex gap-2">
        <Button
          variant="secondary"
          size="sm"
          icon={<Copy aria-hidden className="size-4" />}
          onClick={() =>
            void navigator.clipboard.writeText(codes.join('\n')).then(() => setCopied(true))
          }
        >
          {copied ? t('settings.mfa.copied') : t('settings.mfa.copyCodes')}
        </Button>
        <Button size="sm" onClick={onDone}>
          {t('settings.mfa.done')}
        </Button>
      </div>
    </div>
  );
}
