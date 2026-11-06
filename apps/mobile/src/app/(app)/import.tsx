import { accountsQueryOptions, importsQueryOptions, queryKeys } from '@facilitu/api-client';
import { type ImportResult, MAX_IMPORT_BYTES } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { router, Stack } from 'expo-router';
import { FileUp } from 'lucide-react-native';
import { useState } from 'react';

import {
  Button,
  Card,
  Col,
  EmptyState,
  ErrorNotice,
  Loading,
  Notice,
  Screen,
  SelectField,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';

export default function ImportPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const history = useQuery(importsQueryOptions(apiClient));
  const [accountId, setAccountId] = useState('');
  const [picked, setPicked] = useState<DocumentPicker.DocumentPickerAsset | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const targets = (accounts.data ?? []).filter(
    (account) => account.source !== 'PROVIDER' && !account.archived,
  );
  const target = accountId || (targets[0]?.id ?? '');
  const tooBig = picked?.size !== undefined && picked.size > MAX_IMPORT_BYTES;
  const upload = useMutation({
    mutationFn: () => {
      if (!picked) throw new Error('no file');
      // Expo's File implements Blob, and its FormData reads the bytes from it.
      const file = (picked.file ?? new File(picked.uri)) as Blob;
      return apiClient.importStatement(target, file, picked.name);
    },
    onSuccess: async (imported) => {
      setResult(imported);
      setPicked(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    },
  });

  async function pick() {
    const chosen = await DocumentPicker.getDocumentAsync({
      // Banks label OFX files in many ways, so the API decides from the content.
      type: '*/*',
      copyToCacheDirectory: true,
      multiple: false,
    });
    if (!chosen.canceled && chosen.assets[0]) {
      setPicked(chosen.assets[0]);
      setResult(null);
      upload.reset();
    }
  }

  return (
    <Screen>
      <Stack.Screen options={{ title: t('importPage.title') }} />
      <Text color="inkMuted">{t('importPage.body')}</Text>
      {accounts.isPending ? <Loading /> : null}
      {accounts.isError ? (
        <ErrorNotice
          message={errorMessage(t, accounts.error)}
          onRetry={() => void accounts.refetch()}
        />
      ) : null}
      {accounts.data && targets.length === 0 ? (
        <EmptyState
          title={t('importPage.noAccountTitle')}
          body={t('importPage.noAccountBody')}
          actions={
            <Button onPress={() => router.push('/accounts')}>
              {t('importPage.createAccount')}
            </Button>
          }
        />
      ) : null}
      {targets.length > 0 ? (
        <Card gap={space[4]}>
          <SelectField
            label={t('importPage.account')}
            value={target}
            options={targets.map((account) => ({ value: account.id, label: account.name }))}
            onChange={setAccountId}
          />
          <Col gap={space[1]}>
            <Text>{t('importPage.file')}</Text>
            <Button variant="secondary" onPress={() => void pick()}>
              {picked?.name ?? t('mobile.chooseFile')}
            </Button>
            <Text variant="caption" color="inkMuted">
              {t('importPage.fileHint')}
            </Text>
          </Col>
          {tooBig ? <Notice tone="danger">{t('errors:PAYLOAD_TOO_LARGE')}</Notice> : null}
          {upload.isError ? <Notice tone="danger">{errorMessage(t, upload.error)}</Notice> : null}
          {result ? (
            <Notice tone={result.problems.length > 0 ? 'warning' : 'positive'}>
              {t('importPage.result', {
                imported: result.batch.importedRows,
                duplicates: result.batch.duplicateRows,
              })}
              {result.problems.length > 0
                ? ` ${t('importPage.problems', {
                    count: result.problems.length,
                    lines: result.problems
                      .slice(0, 10)
                      .map((problem) => problem.line)
                      .join(', '),
                  })}`
                : ''}
            </Notice>
          ) : null}
          <Button
            icon={FileUp}
            loading={upload.isPending}
            disabled={!picked || tooBig}
            onPress={() => upload.mutate()}
          >
            {t('importPage.submit')}
          </Button>
        </Card>
      ) : null}
      {(history.data ?? []).length > 0 ? (
        <Card>
          <Text variant="heading">{t('importPage.history')}</Text>
          {(history.data ?? []).map((batch) => (
            <Col key={batch.id}>
              <Text numberOfLines={1}>{batch.fileName}</Text>
              <Text variant="caption" color="inkMuted">
                {formatDate(batch.createdAt, 'form')} ·{' '}
                {t('importPage.result', {
                  imported: batch.importedRows,
                  duplicates: batch.duplicateRows,
                })}
              </Text>
            </Col>
          ))}
        </Card>
      ) : null}
    </Screen>
  );
}
