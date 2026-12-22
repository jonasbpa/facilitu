import {
  type OperationFilters,
  type InstanceSettingsRequest,
  type OperationalEvent,
  operationalEventsSchema,
  operationResults,
  operationTypes,
  type UpdateSchedule,
} from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import { SettingRow, SettingsSection } from './settings-layout';
import { Button, Dialog, Loading, Notice, SelectField, SelectItem, Switch, TextField } from './ui';

const statusKey = ['instance-status'] as const;

export function InstanceSettings() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const cache = useQueryClient();
  const status = useQuery({
    queryKey: statusKey,
    queryFn: ({ signal }) => apiClient.getInstanceStatus(signal),
    refetchInterval: 5000,
  });
  const [filters, setFilters] = useState<OperationFilters>({});
  const history = useQuery({
    queryKey: ['instance-events', filters],
    queryFn: async ({ signal }) => {
      try {
        return await apiClient.getInstanceEvents(filters, signal);
      } catch (error) {
        const live = status.data?.updater?.livePath;
        if (!live || (error instanceof Error && error.message === 'FORBIDDEN')) throw error;
        const response = await fetch(live, {
          signal,
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
        });
        if (!response.ok) throw error;
        return operationalEventsSchema
          .parse(await response.json())
          .reverse()
          .filter(
            (event) =>
              (!filters.type || event.type === filters.type) &&
              (!filters.result || event.result === filters.result),
          );
      }
    },
    refetchInterval: 5000,
  });
  const refresh = () =>
    Promise.all([
      cache.invalidateQueries({ queryKey: statusKey }),
      cache.invalidateQueries({ queryKey: ['instance-events'] }),
    ]);
  const save = useMutation({
    mutationFn: (body: InstanceSettingsRequest) => apiClient.saveInstanceSettings(body),
    onSuccess: (_saved, body) => {
      if (body.pluggy !== undefined) test.reset();
      return refresh();
    },
  });
  const test = useMutation({
    mutationFn: () => apiClient.testInstancePluggy(),
    onSettled: refresh,
  });
  const update = useMutation({
    mutationFn: () => apiClient.requestInstanceUpdate(),
    onSuccess: refresh,
  });
  const schedule = useMutation({
    mutationFn: (body: UpdateSchedule) => apiClient.saveInstanceSchedule(body),
    onSuccess: refresh,
  });
  const [removing, setRemoving] = useState<'pluggy' | 'resend'>();
  const [clipboard, setClipboard] = useState<'url' | 'logs' | 'failed'>();
  const copy = (value: string, kind: 'url' | 'logs') => {
    void navigator.clipboard.writeText(value).then(
      () => setClipboard(kind),
      () => setClipboard('failed'),
    );
  };

  if (status.isPending) return <Loading />;
  if (status.isError && !status.data)
    return <Notice tone="danger">{errorMessage(t, status.error)}</Notice>;
  const data = status.data;
  if (!data) return null;
  const replaced = data.updater?.recovery.find((copy) => copy.kind === 'replaced');
  const usable = data.updater?.recovery.find((copy) => copy.id)?.id;
  const date = (value: string | null, timeZone?: string) =>
    value
      ? new Intl.DateTimeFormat('pt-BR', {
          dateStyle: 'short',
          timeStyle: 'short',
          ...(timeZone ? { timeZone } : {}),
        }).format(new Date(value))
      : t('settings.instance.unknown');

  function submit(event: FormEvent<HTMLFormElement>, kind: 'pluggy' | 'resend') {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = (name: string) => {
      const field = fields.get(name);
      return typeof field === 'string' ? field.trim() : '';
    };
    const secret = value('webhookSecret');
    const body =
      kind === 'pluggy'
        ? {
            pluggy: {
              clientId: value('clientId'),
              clientSecret: value('clientSecret'),
              ...(secret ? { webhookSecret: secret } : {}),
            },
          }
        : { resend: { apiKey: value('apiKey'), from: value('from') } };
    save.mutate(body, { onSuccess: () => form.reset() });
  }

  return (
    <>
      {status.isError ? <Notice tone="warning">{t('settings.instance.unreachable')}</Notice> : null}
      <SettingsSection title={t('settings.instance.status')}>
        <SettingRow label={t('settings.instance.version')}>
          {data.version ?? t('settings.instance.unknown')}
        </SettingRow>
        <SettingRow label={t('settings.instance.lastSync')}>{date(data.lastSync)}</SettingRow>
        <SettingRow label={t('settings.instance.lastBackup')}>
          {date(data.updater?.lastBackup ?? null)}
        </SettingRow>
        <SettingRow label={t('settings.instance.disk')}>
          {data.diskFreeBytes !== null
            ? t('settings.instance.diskValue', {
                count: Math.floor(data.diskFreeBytes / 2 ** 30),
              })
            : t('settings.instance.unknown')}
        </SettingRow>
      </SettingsSection>
      <SettingsSection
        title={t('settings.instance.pluggy')}
        description={t('settings.instance.precedence')}
      >
        <SettingRow label={t('settings.instance.source')}>
          {t(`settings.instance.sources.${data.pluggy}`)}
        </SettingRow>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
          <div className="min-w-0">
            <p className="text-body-strong">{t('settings.instance.webhook')}</p>
            <p className="break-all text-ink-muted">{data.webhookUrl}</p>
          </div>
          <Button variant="secondary" onClick={() => copy(data.webhookUrl, 'url')}>
            {t('settings.instance.copy')}
          </Button>
        </div>
        <SettingRow label={t('settings.instance.webhookSecret')}>
          {t(
            data.webhookConfigured
              ? 'settings.instance.configured'
              : 'settings.instance.sources.unset',
          )}
        </SettingRow>
        {data.canSaveSecrets ? (
          <form className="grid gap-3" onSubmit={(event) => submit(event, 'pluggy')}>
            <TextField
              label={t('settings.instance.clientId')}
              name="clientId"
              type="password"
              autoComplete="off"
              required
              maxLength={1024}
            />
            <TextField
              label={t('settings.instance.clientSecret')}
              name="clientSecret"
              type="password"
              autoComplete="new-password"
              required
              maxLength={1024}
            />
            <TextField
              label={t('settings.instance.webhookSecretOptional')}
              hint={t('settings.instance.webhookHint')}
              name="webhookSecret"
              type="password"
              autoComplete="new-password"
              maxLength={1024}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending}>
                {t('settings.instance.save')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={test.isPending || !['saved', 'environment'].includes(data.pluggy)}
                onClick={() => test.mutate()}
              >
                {t('settings.instance.testPluggy')}
              </Button>
              {data.pluggy === 'saved' || data.pluggy === 'unreadable' ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={save.isPending}
                  onClick={() => setRemoving('pluggy')}
                >
                  {t('settings.instance.environment')}
                </Button>
              ) : null}
            </div>
          </form>
        ) : (
          <Notice tone="warning">{t('settings.instance.sealingUnavailable')}</Notice>
        )}
        {test.data ? (
          <Notice tone={test.data.ok ? 'positive' : 'danger'}>
            {t(test.data.ok ? 'settings.instance.testPassed' : 'settings.instance.testFailed')}
          </Notice>
        ) : null}
      </SettingsSection>
      <SettingsSection title={t('settings.instance.mail')}>
        <SettingRow label={t('settings.instance.source')}>
          {t(`settings.instance.sources.${data.resend}`)}
        </SettingRow>
        {data.canSaveSecrets ? (
          <form className="grid gap-3" onSubmit={(event) => submit(event, 'resend')}>
            <TextField name="from" type="email" label={t('settings.instance.sender')} required />
            <TextField
              name="apiKey"
              type="password"
              autoComplete="new-password"
              label={t('settings.instance.mailKey')}
              required
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={save.isPending}>
                {t('settings.instance.save')}
              </Button>
              {data.resend === 'saved' || data.resend === 'unreadable' ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={save.isPending}
                  onClick={() => setRemoving('resend')}
                >
                  {t('settings.instance.environment')}
                </Button>
              ) : null}
            </div>
          </form>
        ) : null}
      </SettingsSection>
      {data.schedule && data.updater ? (
        <SettingsSection title={t('settings.instance.updates')}>
          <ScheduleEditor
            key={`${data.schedule.autoUpdate}:${data.schedule.time}`}
            initial={data.schedule}
            disabled={schedule.isPending}
            save={schedule.mutate}
          />
          <SettingRow label={t('settings.instance.timezone')}>{data.updater.timezone}</SettingRow>
          <SettingRow label={t('settings.instance.nextRun')}>
            {date(data.updater.nextRun, data.updater.timezone)}
          </SettingRow>
          <SettingRow label={t('settings.instance.result')}>
            <span className="min-w-0 basis-2/3 text-right">
              {t(`settings.instance.phases.${data.updater.phase}`, {
                defaultValue: data.updater.phase,
              })}
            </span>
          </SettingRow>
          <div className="grid gap-2 border-t border-line pt-4">
            <p className="text-body-strong">{t('settings.instance.copies')}</p>
            {data.updater.recovery.length ? (
              <>
                <ul className="grid gap-1 text-sm">
                  {data.updater.recovery.map((copy, index) => (
                    <li key={copy.id ?? index} className="break-words">
                      {t(`settings.instance.recovery.${copy.kind}`, {
                        version: copy.version,
                        date: date(copy.since ?? null),
                      })}
                      {copy.id ? ` · ${t('settings.instance.copyCode', { id: copy.id })}` : ''}
                    </li>
                  ))}
                </ul>
                {usable ? (
                  <>
                    <p className="text-sm text-ink-muted">{t('settings.instance.copyHelp')}</p>
                    <HostCommand>{`sudo facilitu-host use-copy ${usable}`}</HostCommand>
                  </>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-ink-muted">{t('settings.instance.noCopies')}</p>
            )}
          </div>
          {replaced?.id ? (
            <Notice tone="warning">
              {t('settings.instance.paused')}
              <HostCommand>{`sudo facilitu-host discard-copy ${replaced.id}`}</HostCommand>
            </Notice>
          ) : null}
          {data.updater.hostFilesOutdated ? (
            <Notice tone="warning">
              {t('settings.instance.hostFiles')}
              <HostCommand>sudo facilitu-host install-files</HostCommand>
            </Notice>
          ) : null}
          {data.updater.releaseNotes ? (
            <details className="min-w-0">
              <summary className="cursor-pointer">
                {t('settings.instance.releaseNotes', { version: data.updater.nextVersion })}
              </summary>
              <p className="mt-2 max-h-80 overflow-auto text-sm whitespace-pre-wrap break-words text-ink-muted">
                {data.updater.releaseNotes}
              </p>
            </details>
          ) : null}
          {!data.updater.backupReady ? (
            <Notice tone="warning">{t('settings.instance.noBackup')}</Notice>
          ) : null}
          <Button
            disabled={
              !data.updater.backupReady ||
              !data.updater.nextVersion ||
              data.updateRequested ||
              data.updater.result === 'started' ||
              update.isPending
            }
            onClick={() => update.mutate()}
          >
            {t(
              data.updateRequested
                ? 'settings.instance.updateQueued'
                : 'settings.instance.updateNow',
            )}
          </Button>
        </SettingsSection>
      ) : null}
      {save.isSuccess ? <Notice tone="positive">{t('settings.saved')}</Notice> : null}
      {[save.error, test.error, update.error, schedule.error]
        .filter((error) => error !== null)
        .map((error, index) => (
          <Notice tone="danger" key={index}>
            {errorMessage(t, error)}
          </Notice>
        ))}
      <SettingsSection title={t('settings.instance.history')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <SelectField
            label={t('settings.instance.type')}
            value={filters.type ?? ''}
            onValueChange={(next) => {
              const type = operationTypes.find((value) => value === next);
              setFilters((previous) => ({ ...previous, type }));
            }}
          >
            <SelectItem value="">{t('settings.instance.all')}</SelectItem>
            {operationTypes.map((value) => (
              <SelectItem value={value} key={value}>
                {t(`settings.instance.types.${value}`)}
              </SelectItem>
            ))}
          </SelectField>
          <SelectField
            label={t('settings.instance.result')}
            value={filters.result ?? ''}
            onValueChange={(next) => {
              const result = operationResults.find((value) => value === next);
              setFilters((previous) => ({ ...previous, result }));
            }}
          >
            <SelectItem value="">{t('settings.instance.all')}</SelectItem>
            {operationResults.map((value) => (
              <SelectItem value={value} key={value}>
                {t(`settings.instance.results.${value}`)}
              </SelectItem>
            ))}
          </SelectField>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={!history.data?.length}
            onClick={() => copy(JSON.stringify(history.data, null, 2), 'logs')}
          >
            {t('settings.instance.copyLogs')}
          </Button>
          <Button
            variant="secondary"
            disabled={!history.data?.length}
            onClick={() => downloadLogs(history.data ?? [])}
          >
            {t('settings.instance.downloadLogs')}
          </Button>
        </div>
        {clipboard ? (
          <p role="status" className="text-sm text-ink-muted">
            {t(
              clipboard === 'failed' ? 'settings.instance.copyFailed' : 'settings.instance.copied',
            )}
          </p>
        ) : null}
        {history.isError ? <Notice tone="danger">{errorMessage(t, history.error)}</Notice> : null}
        {history.data?.length === 0 ? (
          <p className="text-sm text-ink-muted">{t('settings.instance.empty')}</p>
        ) : null}
        <ul className="max-h-96 divide-y divide-line overflow-auto">
          {history.data?.map((event) => (
            <li key={event.id} className="grid gap-1 py-2 text-sm">
              <span>
                {t(`settings.instance.types.${event.type}`)} ·{' '}
                {t(`settings.instance.results.${event.result}`)}
              </span>
              <span className="break-words text-ink-muted">
                {date(event.createdAt)} ·{' '}
                {t(`settings.instance.phases.${event.code}`, { defaultValue: event.code })}
                {event.fromVersion && event.toVersion
                  ? ` · ${event.fromVersion} → ${event.toVersion}`
                  : ''}
                {event.trigger ? ` · ${t(`settings.instance.triggers.${event.trigger}`)}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </SettingsSection>
      <Dialog
        open={removing !== undefined}
        title={t('settings.instance.removeCredentials')}
        onClose={() => setRemoving(undefined)}
      >
        <p>{t('settings.instance.removeCredentialsBody')}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={() => setRemoving(undefined)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={save.isPending}
            onClick={() => {
              save.mutate(removing === 'pluggy' ? { pluggy: null } : { resend: null });
              setRemoving(undefined);
            }}
          >
            {t('settings.instance.removeCredentialsConfirm')}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

function HostCommand({ children }: { children: string }) {
  return (
    <code className="mt-2 block rounded-md bg-surface-sunken px-3 py-2 text-sm break-all text-ink select-all">
      {children}
    </code>
  );
}

function downloadLogs(events: OperationalEvent[]) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(events, null, 2)], { type: 'application/json' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = 'facilitu-historico.json';
  link.click();
  URL.revokeObjectURL(url);
}

function ScheduleEditor({
  initial,
  disabled,
  save,
}: {
  initial: UpdateSchedule;
  disabled: boolean;
  save: (value: UpdateSchedule) => void;
}) {
  const { t } = useTranslation('common');
  const [value, setValue] = useState(initial);
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save(value);
      }}
    >
      <SettingRow label={t('settings.instance.auto')} htmlFor="instance-auto-update">
        <Switch
          id="instance-auto-update"
          checked={value.autoUpdate}
          onCheckedChange={(autoUpdate) => setValue({ ...value, autoUpdate })}
        />
      </SettingRow>
      <TextField
        label={t('settings.instance.time')}
        type="time"
        value={value.time}
        required
        onChange={(event) => setValue({ ...value, time: event.target.value })}
      />
      <Button type="submit" disabled={disabled}>
        {t('settings.instance.saveSchedule')}
      </Button>
    </form>
  );
}
