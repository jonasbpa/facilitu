import { accountsQueryOptions, importsQueryOptions, queryKeys } from '@facilitu/api-client';
import { type ImportResult, MAX_IMPORT_BYTES } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { FileUp } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import {
  Button,
  Card,
  EmptyState,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  SelectItem,
} from '../../components/ui';
import { buttonClass } from '../../lib/controls';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_app/import')({
  component: ImportPage,
});

function ImportPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const history = useQuery(importsQueryOptions(apiClient));
  const [accountId, setAccountId] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const targets = (accounts.data ?? []).filter(
    (account) => account.source !== 'PROVIDER' && !account.archived,
  );
  const target = accountId || (targets[0]?.id ?? '');
  const tooBig = file !== null && file.size > MAX_IMPORT_BYTES;
  const upload = useMutation({
    mutationFn: () =>
      apiClient.importStatement(target, file ?? new Blob(), file?.name ?? 'extrato'),
    onSuccess: async (imported) => {
      setResult(imported);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    setResult(null);
    upload.mutate();
  }

  if (accounts.isPending) return <Loading />;

  return (
    <>
      <PageHeader title={t('importPage.title')} />
      <p className="text-ink-muted">{t('importPage.body')}</p>
      {targets.length === 0 ? (
        <EmptyState
          title={t('importPage.noAccountTitle')}
          body={t('importPage.noAccountBody')}
          actions={
            <Link to="/accounts" className={buttonClass('primary')}>
              {t('importPage.createAccount')}
            </Link>
          }
        />
      ) : (
        <Card>
          <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
            <SelectField
              label={t('importPage.account')}
              value={target}
              onValueChange={(value) => setAccountId(value)}
            >
              {targets.map((account) => (
                <SelectItem key={account.id} value={account.id}>
                  {account.name}
                </SelectItem>
              ))}
            </SelectField>
            <div className="flex flex-col gap-1">
              <label htmlFor="statement-file" className="text-body-strong">
                {t('importPage.file')}
              </label>
              <input
                id="statement-file"
                type="file"
                accept=".ofx,.csv,.txt,application/x-ofx,text/csv"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                className={cx(
                  'rounded-sm border border-dashed border-line-strong bg-surface-raised p-2 text-ink-muted',
                  'file:mr-3 file:h-9 file:cursor-pointer file:rounded-md file:border file:border-line-strong file:bg-surface-sunken file:px-3 file:font-medium file:text-ink hover:file:bg-surface',
                  focusRing,
                )}
              />
              <p className="text-caption text-ink-muted normal-case">{t('importPage.fileHint')}</p>
            </div>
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
              type="submit"
              loading={upload.isPending}
              disabled={!file || tooBig}
              icon={<FileUp aria-hidden className="size-4" />}
              className="self-start"
            >
              {t('importPage.submit')}
            </Button>
          </form>
        </Card>
      )}
      {(history.data ?? []).length > 0 ? (
        <Card>
          <h2 className="text-heading">{t('importPage.history')}</h2>
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {(history.data ?? []).map((batch) => (
              <li key={batch.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="truncate">{batch.fileName}</span>
                <span className="text-caption text-ink-muted normal-case">
                  {formatDate(batch.createdAt, 'form')} ·{' '}
                  {t('importPage.result', {
                    imported: batch.importedRows,
                    duplicates: batch.duplicateRows,
                  })}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
