import {
  aiSettingsQueryOptions,
  aiModelsQueryOptions,
  meQueryOptions,
  queryKeys,
} from '@facilitu/api-client';
import {
  aiModelSuggestions,
  type AiProvider,
  aiProviders,
  type AiSettings,
  hasRole,
  type UpdateAiSettingsRequest,
} from '@facilitu/contracts';
import { errorKey } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { type FormEvent, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage, fieldErrors } from '../lib/errors';
import { Button, Card, Loading, Notice, SelectField, SelectItem, TextField } from './ui';

/** The household's AI: everyone sees where data goes, admins pick the provider and the key. */
export function AssistantSettings() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const settings = useQuery(aiSettingsQueryOptions(apiClient));
  const admin = hasRole(me.workspace?.role ?? null, 'ADMIN');
  return (
    <Card className="flex flex-col gap-4">
      <h2 className="text-heading">{t('settings.ai.title')}</h2>
      <p className="text-ink-muted">{t('settings.ai.body')}</p>
      {settings.isPending ? <Loading /> : null}
      {settings.isError ? <Notice tone="danger">{errorMessage(t, settings.error)}</Notice> : null}
      {settings.data ? <Status settings={settings.data} /> : null}
      {settings.data && !settings.data.available ? (
        <Notice tone="warning">{t('settings.ai.unavailable')}</Notice>
      ) : null}
      {settings.data && !admin ? <p>{t('settings.ai.askAdmin')}</p> : null}
      {settings.data?.available && admin ? <Manage settings={settings.data} /> : null}
    </Card>
  );
}

function Status({ settings }: { settings: AiSettings }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  if (!settings.provider) return <p>{t('settings.ai.off')}</p>;
  return (
    <p>
      {t('settings.ai.active', {
        provider: t(`settings.ai.providers.${settings.provider}`),
        model: settings.model,
      })}
    </p>
  );
}

function Manage({ settings }: { settings: AiSettings }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const listId = useId();
  const [provider, setProvider] = useState<AiProvider>(settings.provider ?? 'ANTHROPIC');
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const saved = settings.credentials.find((row) => row.provider === provider);
  const currentModel = model ?? saved?.model ?? aiModelSuggestions[provider][0];

  const models = useQuery({
    ...aiModelsQueryOptions(apiClient, provider),
    enabled: Boolean(saved),
  });
  const options = [...new Set([...aiModelSuggestions[provider], ...(models.data ?? [])])];

  const apply = (next: AiSettings) => {
    queryClient.setQueryData(queryKeys.aiSettings(), next);
  };
  const save = useMutation({
    mutationFn: () =>
      apiClient.saveAiCredential(provider, {
        ...(apiKey ? { apiKey } : {}),
        model: currentModel,
      }),
    onSuccess: async (next) => {
      apply(next);
      setApiKey('');
      setModel(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiModels(provider) });
    },
  });
  const remove = useMutation({
    mutationFn: () => apiClient.removeAiCredential(provider),
    onSuccess: (next) => {
      apply(next);
      setModel(null);
      save.reset();
    },
  });
  const update = useMutation({
    mutationFn: (patch: UpdateAiSettingsRequest) => apiClient.updateAiSettings(patch),
    onSuccess: apply,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <SelectField
          label={t('settings.ai.provider')}
          value={provider}
          onValueChange={(value) => {
            setProvider(value as AiProvider);
            setApiKey('');
            setModel(null);
            save.reset();
          }}
        >
          {aiProviders.map((name) => (
            <SelectItem key={name} value={name}>
              {t(`settings.ai.providers.${name}`)}
            </SelectItem>
          ))}
        </SelectField>
        <TextField
          label={t('settings.ai.apiKey')}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          hint={
            saved
              ? t('settings.ai.apiKeySaved', { hint: saved.keyHint })
              : t('settings.ai.apiKeyHint')
          }
          error={fieldErrors(t, save.error)['apiKey']}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <TextField
          label={t('settings.ai.model')}
          list={listId}
          autoComplete="off"
          spellCheck={false}
          value={currentModel}
          hint={t('settings.ai.modelHint')}
          error={fieldErrors(t, save.error)['model']}
          onChange={(event) => setModel(event.target.value)}
        />
        <datalist id={listId}>
          {options.map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending || (!saved && !apiKey)}>
            {t('settings.ai.save')}
          </Button>
          {saved ? (
            <Button
              type="button"
              variant="secondary"
              disabled={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {t('settings.ai.remove')}
            </Button>
          ) : null}
        </div>
        {save.isSuccess ? <Notice tone="positive">{t('settings.ai.saved')}</Notice> : null}
        {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
        {remove.isError ? <Notice tone="danger">{errorMessage(t, remove.error)}</Notice> : null}
      </form>

      <div className="flex flex-wrap gap-2">
        {saved && settings.provider !== provider ? (
          <Button
            type="button"
            disabled={update.isPending}
            onClick={() => update.mutate({ provider })}
          >
            {t('settings.ai.use', { provider: t(`settings.ai.providers.${provider}`) })}
          </Button>
        ) : null}
        {settings.provider ? (
          <Button
            type="button"
            variant="secondary"
            disabled={update.isPending}
            onClick={() => update.mutate({ provider: null })}
          >
            {t('settings.ai.turnOff')}
          </Button>
        ) : null}
      </div>

      {settings.provider ? (
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 accent-brand"
            checked={settings.categorizationEnabled}
            disabled={update.isPending}
            onChange={(event) => update.mutate({ categorizationEnabled: event.target.checked })}
          />
          <span className="flex flex-col gap-1">
            <span>{t('settings.ai.categorization')}</span>
            <span className="text-ink-muted">{t('settings.ai.categorizationBody')}</span>
          </span>
        </label>
      ) : null}
      {settings.categorizationEnabled && settings.categorizationErrorCode ? (
        <Notice tone="warning">
          {t('settings.ai.categorizationError', {
            reason: t(errorKey(settings.categorizationErrorCode)),
          })}
        </Notice>
      ) : null}
      {update.isError ? <Notice tone="danger">{errorMessage(t, update.error)}</Notice> : null}
    </div>
  );
}
