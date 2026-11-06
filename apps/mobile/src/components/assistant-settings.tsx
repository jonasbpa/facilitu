import {
  aiModelsQueryOptions,
  aiSettingsQueryOptions,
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
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { apiClient } from '../lib/api';
import { errorMessage, fieldErrors, useT } from '../lib/i18n';
import {
  Button,
  Col,
  Loading,
  Notice,
  Row,
  SelectField,
  SettingRow,
  SettingsSection,
  Switch,
  Text,
  TextField,
} from './ui';

/** The household's AI: everyone sees where data goes, admins pick the provider and the key. */
export function AssistantSettings() {
  const t = useT();
  const me = useQuery(meQueryOptions(apiClient));
  const settings = useQuery(aiSettingsQueryOptions(apiClient));
  const admin = hasRole(me.data?.workspace?.role ?? null, 'ADMIN');
  return (
    <SettingsSection title={t('settings.ai.title')} description={t('settings.ai.body')}>
      {settings.isPending ? <Loading /> : null}
      {settings.isError ? <Notice tone="danger">{errorMessage(t, settings.error)}</Notice> : null}
      {settings.data ? (
        <Text>
          {settings.data.provider
            ? t('settings.ai.active', {
                provider: t(`settings.ai.providers.${settings.data.provider}`),
                model: settings.data.model,
              })
            : t('settings.ai.off')}
        </Text>
      ) : null}
      {settings.data && !settings.data.available ? (
        <Notice tone="warning">{t('settings.ai.unavailable')}</Notice>
      ) : null}
      {settings.data && !admin ? <Text>{t('settings.ai.askAdmin')}</Text> : null}
      {settings.data?.available && admin ? <Manage settings={settings.data} /> : null}
    </SettingsSection>
  );
}

function Manage({ settings }: { settings: AiSettings }) {
  const t = useT();
  const queryClient = useQueryClient();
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
  const fields = fieldErrors(t, save.error);
  const modelChoices = options.includes(currentModel) ? options : [currentModel, ...options];

  return (
    <Col gap={space[4]}>
      <SelectField
        label={t('settings.ai.provider')}
        value={provider}
        options={aiProviders.map((name) => ({
          value: name,
          label: t(`settings.ai.providers.${name}`),
        }))}
        onChange={(value) => {
          setProvider(value as AiProvider);
          setApiKey('');
          setModel(null);
          save.reset();
        }}
      />
      <TextField
        label={t('settings.ai.apiKey')}
        value={apiKey}
        onChangeText={setApiKey}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        hint={
          saved
            ? t('settings.ai.apiKeySaved', { hint: saved.keyHint })
            : t('settings.ai.apiKeyHint')
        }
        error={fields.apiKey}
      />
      <SelectField
        label={t('settings.ai.model')}
        value={currentModel}
        options={modelChoices.map((value) => ({ value, label: value }))}
        onChange={setModel}
        error={fields.model}
      />
      <Text variant="caption" color="inkMuted">
        {t('settings.ai.modelHint')}
      </Text>
      <Row gap={space[2]} wrap>
        <Button disabled={save.isPending || (!saved && !apiKey)} onPress={() => save.mutate()}>
          {t('settings.ai.save')}
        </Button>
        {saved ? (
          <Button variant="secondary" disabled={remove.isPending} onPress={() => remove.mutate()}>
            {t('settings.ai.remove')}
          </Button>
        ) : null}
      </Row>
      {save.isSuccess ? <Notice tone="positive">{t('settings.ai.saved')}</Notice> : null}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
      {remove.isError ? <Notice tone="danger">{errorMessage(t, remove.error)}</Notice> : null}
      {saved && settings.provider !== provider ? (
        <Button disabled={update.isPending} onPress={() => update.mutate({ provider })}>
          {t('settings.ai.use', { provider: t(`settings.ai.providers.${provider}`) })}
        </Button>
      ) : null}
      {settings.provider ? (
        <Button
          variant="secondary"
          disabled={update.isPending}
          onPress={() => update.mutate({ provider: null })}
        >
          {t('settings.ai.turnOff')}
        </Button>
      ) : null}
      {settings.provider ? (
        <SettingRow
          label={t('settings.ai.categorization')}
          hint={t('settings.ai.categorizationBody')}
        >
          <Switch
            label={t('settings.ai.categorization')}
            value={settings.categorizationEnabled}
            disabled={update.isPending}
            onChange={(categorizationEnabled) => update.mutate({ categorizationEnabled })}
          />
        </SettingRow>
      ) : null}
      {settings.categorizationEnabled && settings.categorizationErrorCode ? (
        <Notice tone="warning">
          {t('settings.ai.categorizationError', {
            reason: t(errorKey(settings.categorizationErrorCode)),
          })}
        </Notice>
      ) : null}
      {update.isError ? <Notice tone="danger">{errorMessage(t, update.error)}</Notice> : null}
    </Col>
  );
}
