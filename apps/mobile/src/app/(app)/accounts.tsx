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
import {
  centsToInput,
  connectionAttention,
  connectionTone,
  parseMoneyInput,
} from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Lock, Plus, RefreshCw, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { Image, View } from 'react-native';

import { Amount } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  EmptyState,
  ErrorNotice,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  Sheet,
  StatusPill,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { confirmAction } from '@/lib/confirm';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { useSyncStatus } from '@/lib/realtime-status';
import { useTheme } from '@/lib/theme';

/** Which explanation a connection that needs attention gets. */
function attentionKey(
  connection: Connection,
  attention: 'danger' | 'warning',
): 'reauthorize' | 'notConfigured' | 'error' | 'consent' {
  if (connection.status === 'LOGIN_ERROR') return 'reauthorize';
  if (connection.statusDetail === 'PROVIDER_NOT_CONFIGURED') return 'notConfigured';
  return attention === 'danger' ? 'error' : 'consent';
}

export default function AccountsPage() {
  const t = useT();
  const connections = useQuery(connectionsQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [adding, setAdding] = useState<'connection' | 'account' | null>(null);
  const [editing, setEditing] = useState<Account | null>(null);

  const byConnection = new Map<string | null, Account[]>();
  for (const account of accounts.data ?? []) {
    const list = byConnection.get(account.connectionId) ?? [];
    list.push(account);
    byConnection.set(account.connectionId, list);
  }
  const error = connections.error ?? accounts.error;

  return (
    <Screen>
      <Stack.Screen options={{ title: t('accounts.title') }} />
      <Row gap={space[2]}>
        <Button grow icon={Plus} onPress={() => setAdding('connection')}>
          {t('accounts.connect')}
        </Button>
        <Button grow variant="secondary" onPress={() => setAdding('account')}>
          {t('accounts.addManual')}
        </Button>
      </Row>
      {connections.isPending || accounts.isPending ? <Loading /> : null}
      {error ? (
        <ErrorNotice
          message={errorMessage(t, error)}
          onRetry={() => {
            void connections.refetch();
            void accounts.refetch();
          }}
        />
      ) : null}
      {connections.data?.length === 0 && accounts.data?.length === 0 ? (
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
          <Text variant="heading">{t('accounts.manualTitle')}</Text>
          <AccountList accounts={byConnection.get(null) ?? []} onEdit={setEditing} />
        </Card>
      ) : null}
      <AddConnectionSheet open={adding === 'connection'} onClose={() => setAdding(null)} />
      {adding === 'account' ? <AccountSheet onClose={() => setAdding(null)} /> : null}
      {editing ? <AccountSheet account={editing} onClose={() => setEditing(null)} /> : null}
    </Screen>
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
  const t = useT();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const live = useSyncStatus(connection.id);
  const sync = useMutation({ mutationFn: () => apiClient.syncConnection(connection.id) });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteConnection(connection.id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.finance() }),
  });
  const attention = connectionAttention(connection);
  const syncing = live === 'started' || connection.status === 'PENDING';
  const bank = connection.institutionName ?? t('accounts.unnamedBank');

  async function askRemove() {
    const yes = await confirmAction(
      t('accounts.removeTitle', { bank }),
      t('accounts.removeBody'),
      t('accounts.removeConfirm'),
      t('common.cancel'),
    );
    if (yes) remove.mutate();
  }

  return (
    <Card>
      <Row gap={space[3]}>
        {connection.institutionImageUrl ? (
          <Image
            source={{ uri: connection.institutionImageUrl }}
            style={{ width: 40, height: 40, borderRadius: radius.full }}
          />
        ) : (
          <View
            style={{
              width: 40,
              height: 40,
              borderRadius: radius.full,
              backgroundColor: colors.surfaceSunken,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Text variant="bodyStrong" color="inkMuted">
              {bank.slice(0, 2).toUpperCase()}
            </Text>
          </View>
        )}
        <Col style={{ flex: 1 }}>
          <Text variant="heading" numberOfLines={1}>
            {bank}
          </Text>
          <Text variant="caption" color="inkMuted">
            {connection.lastSyncAt
              ? t('accounts.lastSync', { date: formatDate(connection.lastSyncAt, 'sentence') })
              : t('accounts.neverSynced')}
            {' · '}
            {t('accounts.ownedBy', { name: connection.ownerName })}
          </Text>
        </Col>
      </Row>
      <StatusPill tone={syncing ? 'brand' : connectionTone(connection.status)}>
        {syncing ? t('accounts.status.SYNCING') : t(`accounts.status.${connection.status}`)}
      </StatusPill>
      {attention ? (
        <Notice tone={attention}>
          {t(`accounts.attention.${attentionKey(connection, attention)}`, {
            bank,
            date: connection.consentExpiresAt
              ? formatDate(connection.consentExpiresAt, 'sentence')
              : '',
          })}
        </Notice>
      ) : null}
      <AccountList accounts={accounts} onEdit={onEdit} />
      <Row gap={space[2]} wrap>
        <Button
          variant="secondary"
          size="sm"
          icon={RefreshCw}
          loading={sync.isPending}
          disabled={syncing}
          onPress={() => sync.mutate()}
        >
          {t('accounts.syncNow')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={Trash2}
          loading={remove.isPending}
          onPress={() => void askRemove()}
        >
          {t('accounts.removeConnection')}
        </Button>
      </Row>
      {sync.isError ? <Notice tone="danger">{errorMessage(t, sync.error)}</Notice> : null}
      {remove.isError ? <Notice tone="danger">{errorMessage(t, remove.error)}</Notice> : null}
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
  const t = useT();
  const { colors } = useTheme();
  if (accounts.length === 0) return null;
  return (
    <Col>
      {accounts.map((account, index) => (
        <View key={account.id}>
          {index > 0 ? <Divider /> : null}
          <Row gap={space[2]} style={{ paddingVertical: space[2] }}>
            <Col style={{ flex: 1 }}>
              <Row gap={space[1]}>
                {account.visibility === 'PRIVATE' ? (
                  <Lock
                    size={14}
                    color={colors.inkMuted}
                    strokeWidth={1.75}
                    accessibilityLabel={t('accounts.private')}
                  />
                ) : null}
                <Text variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
                  {account.name}
                  {account.number ? ` •${account.number}` : ''}
                </Text>
              </Row>
              <Text variant="caption" color="inkMuted">
                {t(`accounts.types.${account.type}`)}
                {account.archived ? ` · ${t('accounts.archived')}` : ''}
              </Text>
              <Amount cents={account.balanceCents} />
            </Col>
            <Button variant="ghost" size="sm" onPress={() => onEdit(account)}>
              {t('common.edit')}
            </Button>
          </Row>
        </View>
      ))}
    </Col>
  );
}

function AddConnectionSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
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
  const fieldError = fieldErrors(t, create.error).itemId;
  return (
    <Sheet open={open} title={t('accounts.connectTitle')} onClose={onClose}>
      <Col gap={space[1]}>
        <Text color="inkMuted">{`1. ${t('accounts.connectSteps.one')}`}</Text>
        <Text color="inkMuted">{`2. ${t('accounts.connectSteps.two')}`}</Text>
        <Text color="inkMuted">{`3. ${t('accounts.connectSteps.three')}`}</Text>
      </Col>
      <TextField
        label={t('accounts.itemId')}
        hint={t('accounts.itemIdHint')}
        value={itemId}
        onChangeText={setItemId}
        autoCapitalize="none"
        autoCorrect={false}
        error={fieldError}
      />
      {create.isError && !fieldError ? (
        <Notice tone="danger">{errorMessage(t, create.error)}</Notice>
      ) : null}
      <Button loading={create.isPending} onPress={() => create.mutate()}>
        {t('accounts.connectSubmit')}
      </Button>
    </Sheet>
  );
}

/** Creates a manual account, or edits any account when `account` is given. */
function AccountSheet({ account, onClose }: { account?: Account; onClose: () => void }) {
  const t = useT();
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

  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
    onClose();
  };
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
    onSuccess: done,
  });
  const archive = useMutation({
    mutationFn: () => apiClient.updateAccount(account?.id ?? '', { archived: !account?.archived }),
    onSuccess: done,
  });
  const fields = fieldErrors(t, save.error);
  const digits = (value: string) => value.replace(/\D/g, '').slice(0, 2);

  return (
    <Sheet
      open
      title={account ? t('accounts.editTitle') : t('accounts.addManualTitle')}
      onClose={onClose}
    >
      <TextField
        label={t('accounts.fields.name')}
        value={name}
        onChangeText={setName}
        error={fields.name}
      />
      {account ? null : (
        <SelectField
          label={t('accounts.fields.type')}
          value={type}
          options={accountTypes.map((value) => ({
            value,
            label: t(`accounts.types.${value}`),
          }))}
          onChange={(value) => setType(value as AccountType)}
        />
      )}
      {manual ? (
        <TextField
          label={t('accounts.fields.balance')}
          value={balance}
          onChangeText={setBalance}
          error={balanceCents === null ? t('errors:validation.INVALID') : fields.balanceCents}
        />
      ) : null}
      {(account?.type ?? type) === 'CREDIT_CARD' ? (
        <Row gap={space[3]} align="flex-start">
          <View style={{ flex: 1 }}>
            <TextField
              label={t('accounts.fields.closingDay')}
              keyboardType="number-pad"
              value={closingDay}
              onChangeText={(value) => setClosingDay(digits(value))}
              error={fields.closingDay}
            />
          </View>
          <View style={{ flex: 1 }}>
            <TextField
              label={t('accounts.fields.dueDay')}
              keyboardType="number-pad"
              value={dueDay}
              onChangeText={(value) => setDueDay(digits(value))}
              error={fields.dueDay}
            />
          </View>
        </Row>
      ) : null}
      {isOwner ? (
        <Col gap={space[1]}>
          <SelectField
            label={t('accounts.fields.visibility')}
            value={visibility}
            options={[
              { value: 'SHARED', label: t('accounts.visibility.SHARED') },
              { value: 'PRIVATE', label: t('accounts.visibility.PRIVATE') },
            ]}
            onChange={(value) => setVisibility(value as Visibility)}
          />
          <Text variant="caption" color="inkMuted">
            {t('accounts.visibilityHint')}
          </Text>
        </Col>
      ) : null}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
      {archive.isError ? <Notice tone="danger">{errorMessage(t, archive.error)}</Notice> : null}
      <Button
        loading={save.isPending}
        disabled={manual && balanceCents === null}
        onPress={() => save.mutate()}
      >
        {t('common.save')}
      </Button>
      {account ? (
        <Button variant="ghost" loading={archive.isPending} onPress={() => archive.mutate()}>
          {account.archived ? t('accounts.unarchive') : t('accounts.archive')}
        </Button>
      ) : null}
    </Sheet>
  );
}
