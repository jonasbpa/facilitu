import { useMutation } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import { Button, Dialog, Notice, TextField } from './ui';

/** Creates another household from the sidebar switcher, then opens it. */
export function NewHouseholdDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (workspaceId: string) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => apiClient.createWorkspace(name),
    onSuccess: (workspace) => {
      onCreated(workspace.id);
      onClose();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (name.trim()) create.mutate();
  }
  return (
    <Dialog open title={t('settings.newHousehold')} onClose={onClose}>
      <p className="text-ink-muted">{t('settings.newHouseholdBody')}</p>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('auth.fields.workspaceName')}
          value={name}
          autoFocus
          onChange={(event) => setName(event.target.value)}
        />
        {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={create.isPending} disabled={!name.trim()}>
            {t('settings.createHousehold')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
