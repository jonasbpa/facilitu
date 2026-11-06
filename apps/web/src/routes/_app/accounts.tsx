import {
  accountsQueryOptions,
  connectionsQueryOptions,
  meQueryOptions,
  queryKeys,
} from '@facilitu/api-client';
import {
  type Account,
  type AccountType,
  accountTypes,
  type Connection,
  type UpdateAccountRequest,
  type Visibility,
} from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Lock, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { Amount } from '../../components/money';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  SelectItem,
  StatusPill,
  TextField,
} from '../../components/ui';
import { connectionAttention, connectionTone } from '../../lib/connections';
import { errorMessage, fieldErrors } from '../../lib/errors';
import { centsToInput, parseMoneyInput } from '../../lib/money-input';
import { useSyncStatus } from '../../lib/realtime-status';

export const Route = createFileRoute('/_app/accounts')({
  component: AccountsPage,
});

/** Which explanation a connection that needs attention gets. */
function attentionKey(
  connection: Connection,
  attention: 'danger' | 'warning',
): 'reauthorize' | 'notConfigured' | 'error' | 'consent' {
  if (connection.status === 'LOGIN_ERROR') return 'reauthorize';
  if (connection.statusDetail === 'PROVIDER_NOT_CONFIGURED') return 'notConfigured';
  return attention === 'danger' ? 'error' : 'consent';
}

function AccountsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const connections = useQuery(connectionsQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [adding, setAdding] = useState<'connection' | 'account' | null>(null);
  const [editing, setEditing] = useState<Account | null>(null);

  if (connections.isPending || accounts.isPending) return <Loading />;
  const byConnection = new Map<string | null, Account[]>();
  for (const account of accounts.data ?? []) {
    const list = byConnection.get(account.connectionId) ?? [];
    list.push(account);
    byConnection.set(account.connectionId, list);
  }

  return (
    <>
      <PageHeader
        title={t('accounts.title')}
        actions={
          <>
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setAdding('connection')}
            >
              {t('accounts.connect')}
            </Button>
            <Button variant="secondary" onClick={() => setAdding('account')}>
              {t('accounts.addManual')}
            </Button>
          </>
        }
      />
      {(connections.data ?? []).length === 0 && (accounts.data ?? []).length === 0 ? (
        <EmptyState title={t('accounts.emptyTitle')} body={t('accounts.emptyBody')} />
      ) : null}
      {(connections.data ?? []).map((connection) => (
        <ConnectionCard
          key={connection.id}
          connection={connection}
          accounts={byConnection.get(connection.id) ?? []}
          onEdit={setEditing}
        />
      ))}
      {(byConnection.get(null) ?? []).length > 0 ? (
        <Card>
          <h2 className="text-heading">{t('accounts.manualTitle')}</h2>
          <AccountList accounts={byConnection.get(null) ?? []} onEdit={setEditing} />
        </Card>
      ) : null}
      <AddConnectionDialog open={adding === 'connection'} onClose={() => setAdding(null)} />
      <AccountDialog open={adding === 'account'} onClose={() => setAdding(null)} />
      {editing ? <AccountDialog open account={editing} onClose={() => setEditing(null)} /> : null}
    </>
  );
}

function ConnectionCard({
  connection,
  accounts,
  onEdit,
}: {
  connection: Connection;
  accounts: Account[];
  onEdit: (account: Account) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const live = useSyncStatus(connection.id);
  const [confirming, setConfirming] = useState(false);
  const sync = useMutation({ mutationFn: () => apiClient.syncConnection(connection.id) });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteConnection(connection.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.finance() }),
  });
  const attention = connectionAttention(connection);
  const syncing = live === 'started' || connection.status === 'PENDING';
  const bank = connection.institutionName ?? t('accounts.unnamedBank');

  return (
    <Card>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          {connection.institutionImageUrl ? (
            <img src={connection.institutionImageUrl} alt="" className="size-10 rounded-full" />
          ) : (
            <span
              aria-hidden
              className="flex size-10 items-center justify-center rounded-full bg-surface-sunken text-body-strong text-ink-muted"
            >
              {bank.slice(0, 2).toUpperCase()}
            </span>
          )}
          <div className="flex flex-col">
            <h2 className="text-heading">{bank}</h2>
            <p className="text-caption text-ink-muted normal-case">
              {connection.lastSyncAt
                ? t('accounts.lastSync', { date: formatDate(connection.lastSyncAt, 'sentence') })
                : t('accounts.neverSynced')}
              {' · '}
              {t('accounts.ownedBy', { name: connection.ownerName })}
            </p>
          </div>
        </div>
        <StatusPill tone={syncing ? 'brand' : connectionTone(connection.status)}>
          {syncing ? t('accounts.status.SYNCING') : t(`accounts.status.${connection.status}`)}
        </StatusPill>
      </div>
      {attention ? (
        <div className="mt-3">
          <Notice tone={attention}>
            {t(`accounts.attention.${attentionKey(connection, attention)}`, {
              bank,
              date: connection.consentExpiresAt
                ? formatDate(connection.consentExpiresAt, 'sentence')
                : '',
            })}
          </Notice>
        </div>
      ) : null}
      <AccountList accounts={accounts} onEdit={onEdit} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          size="sm"
          loading={sync.isPending}
          disabled={syncing}
          icon={<RefreshCw aria-hidden className="size-4" />}
          onClick={() => sync.mutate()}
        >
          {t('accounts.syncNow')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={<Trash2 aria-hidden className="size-4" />}
          onClick={() => setConfirming(true)}
        >
          {t('accounts.removeConnection')}
        </Button>
      </div>
      {sync.isError ? (
        <div className="mt-3">
          <Notice tone="danger">{errorMessage(t, sync.error)}</Notice>
        </div>
      ) : null}
      <Dialog
        open={confirming}
        title={t('accounts.removeTitle', { bank })}
        onClose={() => setConfirming(false)}
      >
        <p>{t('accounts.removeBody')}</p>
        {remove.isError ? <Notice tone="danger">{errorMessage(t, remove.error)}</Notice> : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={() => setConfirming(false)}>
            {t('common.cancel')}
          </Button>
          <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
            {t('accounts.removeConfirm')}
          </Button>
        </div>
      </Dialog>
    </Card>
  );
}

function AccountList({
  accounts,
  onEdit,
}: {
  accounts: Account[];
  onEdit: (account: Account) => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  if (accounts.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col divide-y divide-line">
      {accounts.map((account) => (
        <li key={account.id} className="flex items-center gap-3 py-2">
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5 truncate text-body-strong">
              {account.visibility === 'PRIVATE' ? (
                <Lock aria-label={t('accounts.private')} className="size-4 text-ink-muted" />
              ) : null}
              {account.name}
              {account.number ? <span className="text-ink-muted"> •{account.number}</span> : null}
            </span>
            <span className="text-caption text-ink-muted normal-case">
              {t(`accounts.types.${account.type}`)}
              {account.archived ? ` · ${t('accounts.archived')}` : ''}
            </span>
          </span>
          <Amount cents={account.balanceCents} />
          <Button variant="ghost" size="sm" onClick={() => onEdit(account)}>
            {t('common.edit')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function AddConnectionDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [itemId, setItemId] = useState('');
  const create = useMutation({
    mutationFn: () => apiClient.createConnection(itemId.trim()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.connections() });
      setItemId('');
      onClose();
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }
  return (
    <Dialog open={open} title={t('accounts.connectTitle')} onClose={onClose}>
      <ol className="list-decimal space-y-1 pl-5 text-ink-muted">
        <li>{t('accounts.connectSteps.one')}</li>
        <li>{t('accounts.connectSteps.two')}</li>
        <li>{t('accounts.connectSteps.three')}</li>
      </ol>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('accounts.itemId')}
          hint={t('accounts.itemIdHint')}
          value={itemId}
          autoComplete="off"
          spellCheck={false}
          error={fieldErrors(t, create.error).itemId}
          onChange={(event) => setItemId(event.target.value)}
        />
        {create.isError && !fieldErrors(t, create.error).itemId ? (
          <Notice tone="danger">{errorMessage(t, create.error)}</Notice>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={create.isPending}>
            {t('accounts.connectSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Creates a manual account, or edits any account when `account` is given. */
function AccountDialog({
  open,
  onClose,
  account,
}: {
  open: boolean;
  onClose: () => void;
  account?: Account;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const [name, setName] = useState(account?.name ?? '');
  const [type, setType] = useState<AccountType>(account?.type ?? 'CHECKING');
  const [visibility, setVisibility] = useState<Visibility>(account?.visibility ?? 'SHARED');
  const [balance, setBalance] = useState(account ? centsToInput(account.balanceCents) : '0,00');
  const [closingDay, setClosingDay] = useState(account?.closingDay?.toString() ?? '');
  const [dueDay, setDueDay] = useState(account?.dueDay?.toString() ?? '');
  const isOwner = !account || account.ownerId === me.data?.user.id;
  const manual = !account || account.source !== 'PROVIDER';
  const balanceCents = parseMoneyInput(balance);
  const day = (value: string) => (value ? Number(value) : null);

  const save = useMutation({
    mutationFn: async () => {
      if (!account) {
        return apiClient.createAccount({
          name,
          type,
          visibility,
          balanceCents: balanceCents ?? 0,
          ...(type === 'CREDIT_CARD' && day(closingDay) ? { closingDay: Number(closingDay) } : {}),
          ...(type === 'CREDIT_CARD' && day(dueDay) ? { dueDay: Number(dueDay) } : {}),
        });
      }
      const patch: UpdateAccountRequest = { name };
      if (isOwner) patch.visibility = visibility;
      if (manual && balanceCents !== null) patch.balanceCents = balanceCents;
      if (account.type === 'CREDIT_CARD') {
        patch.closingDay = day(closingDay);
        patch.dueDay = day(dueDay);
      }
      return apiClient.updateAccount(account.id, patch);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
      onClose();
    },
  });
  const archive = useMutation({
    mutationFn: () => apiClient.updateAccount(account?.id ?? '', { archived: !account?.archived }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
      onClose();
    },
  });
  const fields = fieldErrors(t, save.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog
      open={open}
      title={account ? t('accounts.editTitle') : t('accounts.addManualTitle')}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('accounts.fields.name')}
          value={name}
          error={fields.name}
          onChange={(event) => setName(event.target.value)}
        />
        {account ? null : (
          <SelectField
            label={t('accounts.fields.type')}
            value={type}
            onValueChange={(value) => setType(value as AccountType)}
          >
            {accountTypes.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`accounts.types.${value}`)}
              </SelectItem>
            ))}
          </SelectField>
        )}
        {manual ? (
          <TextField
            label={t('accounts.fields.balance')}
            inputMode="decimal"
            value={balance}
            error={balanceCents === null ? t('errors:validation.INVALID') : fields.balanceCents}
            onChange={(event) => setBalance(event.target.value)}
          />
        ) : null}
        {(account?.type ?? type) === 'CREDIT_CARD' ? (
          <div className="grid grid-cols-2 gap-3">
            <TextField
              label={t('accounts.fields.closingDay')}
              inputMode="numeric"
              value={closingDay}
              error={fields.closingDay}
              onChange={(event) => setClosingDay(event.target.value.replace(/\D/g, '').slice(0, 2))}
            />
            <TextField
              label={t('accounts.fields.dueDay')}
              inputMode="numeric"
              value={dueDay}
              error={fields.dueDay}
              onChange={(event) => setDueDay(event.target.value.replace(/\D/g, '').slice(0, 2))}
            />
          </div>
        ) : null}
        {isOwner ? (
          <SelectField
            label={t('accounts.fields.visibility')}
            hint={t('accounts.visibilityHint')}
            value={visibility}
            onValueChange={(value) => setVisibility(value as Visibility)}
          >
            <SelectItem value="SHARED">{t('accounts.visibility.SHARED')}</SelectItem>
            <SelectItem value="PRIVATE">{t('accounts.visibility.PRIVATE')}</SelectItem>
          </SelectField>
        ) : null}
        {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
        <div className="flex flex-wrap justify-between gap-2">
          {account ? (
            <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate()}>
              {account.archived ? t('accounts.unarchive') : t('accounts.archive')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              loading={save.isPending}
              disabled={manual && balanceCents === null}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
