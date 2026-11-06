import { accountsQueryOptions, goalsQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Account, Goal, GoalKind } from '@facilitu/contracts';
import { centsToInput, parseMoneyInput } from '@facilitu/domain';
import { formatDate, formatMoney, formatPercent } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Pencil, Plus, ShieldCheck, Target } from 'lucide-react-native';
import { useState } from 'react';

import { Meter } from '@/components/charts';
import {
  Button,
  Card,
  Col,
  EmptyState,
  ErrorNotice,
  IconButton,
  IconPlate,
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
import { dateToInput, maskDateInput, parseDateInput } from '@/lib/date-input';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

interface Draft {
  kind: GoalKind;
  name: string;
  targetCents: number;
}

export default function GoalsPage() {
  const t = useT();
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const goals = useQuery(goalsQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [editing, setEditing] = useState<Goal | Draft | null>(null);
  const title = <Stack.Screen options={{ title: t('goals.title') }} />;

  if (goals.isPending) {
    return (
      <Screen>
        {title}
        <Loading />
      </Screen>
    );
  }
  if (goals.isError) {
    return (
      <Screen>
        {title}
        <ErrorNotice message={errorMessage(t, goals.error)} onRetry={() => void goals.refetch()} />
      </Screen>
    );
  }
  const { emergencyFund } = goals.data;
  const active = goals.data.goals.filter((goal) => !goal.archived);
  const archived = goals.data.goals.filter((goal) => goal.archived);
  const hasEmergency = active.some((goal) => goal.kind === 'EMERGENCY_FUND');

  return (
    <Screen>
      {title}
      <Button icon={Plus} onPress={() => setEditing({ kind: 'SAVINGS', name: '', targetCents: 0 })}>
        {t('goals.add')}
      </Button>
      {!hasEmergency ? (
        <Card>
          <Row gap={space[2]}>
            <ShieldCheck size={20} color={colors.brand} strokeWidth={1.75} />
            <Text variant="heading" style={{ flexShrink: 1 }}>
              {t('goals.emergencyTitle')}
            </Text>
          </Row>
          {emergencyFund.suggestedTargetCents > 0 ? (
            <>
              <Text color="inkMuted">
                {t('goals.emergencyBody', {
                  average: formatMoney(emergencyFund.averageMonthlyExpenseCents, { hidden }),
                  target: formatMoney(emergencyFund.suggestedTargetCents, { hidden }),
                })}
              </Text>
              <Button
                onPress={() =>
                  setEditing({
                    kind: 'EMERGENCY_FUND',
                    name: t('goals.emergencyTitle'),
                    targetCents: emergencyFund.suggestedTargetCents,
                  })
                }
              >
                {t('goals.emergencyCreate')}
              </Button>
            </>
          ) : (
            <Text color="inkMuted">{t('goals.emergencyNoData')}</Text>
          )}
        </Card>
      ) : null}
      {active.length === 0 ? (
        <EmptyState title={t('goals.emptyTitle')} body={t('goals.emptyBody')} />
      ) : (
        active.map((goal) => (
          <GoalCard
            key={goal.id}
            goal={goal}
            accounts={accounts.data ?? []}
            onEdit={() => setEditing(goal)}
          />
        ))
      )}
      {archived.length > 0 ? (
        <Card>
          <Text variant="heading">{t('goals.archived')}</Text>
          {archived.map((goal) => (
            <Row key={goal.id} justify="space-between" gap={space[3]}>
              <Text numberOfLines={1} style={{ flexShrink: 1 }}>
                {goal.name}
              </Text>
              <Button variant="ghost" size="sm" onPress={() => setEditing(goal)}>
                {t('common.edit')}
              </Button>
            </Row>
          ))}
        </Card>
      ) : null}
      {editing ? (
        <GoalSheet
          goal={'id' in editing ? editing : null}
          draft={'id' in editing ? null : editing}
          accounts={accounts.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Screen>
  );
}

function GoalCard({
  goal,
  accounts,
  onEdit,
}: {
  goal: Goal;
  accounts: readonly Account[];
  onEdit: () => void;
}) {
  const t = useT();
  const { hidden } = useHideValues();
  const account = accounts.find((candidate) => candidate.id === goal.accountId);
  const reached = goal.currentCents >= goal.targetCents;
  return (
    <Card>
      <Row gap={space[3]}>
        <IconPlate
          icon={goal.kind === 'EMERGENCY_FUND' ? ShieldCheck : Target}
          tone={reached ? 'positive' : 'brand'}
        />
        <Col gap={2} style={{ flex: 1 }}>
          <Text variant="heading" numberOfLines={1}>
            {goal.name}
          </Text>
          <Text variant="caption" color="inkMuted">
            {t(`goals.kinds.${goal.kind}`)}
          </Text>
        </Col>
        <Text variant="heading" tabular>
          {formatPercent(
            Math.min(1, goal.targetCents > 0 ? goal.currentCents / goal.targetCents : 0),
          )}
        </Text>
        <IconButton
          icon={Pencil}
          label={t('goals.editNamed', { name: goal.name })}
          onPress={onEdit}
        />
      </Row>
      <Meter
        value={goal.currentCents}
        max={goal.targetCents}
        tone={reached ? 'positive' : 'brand'}
        label={goal.name}
      />
      <Text tabular>
        {t('goals.progress', {
          current: formatMoney(goal.currentCents, { hidden }),
          target: formatMoney(goal.targetCents, { hidden }),
        })}
      </Text>
      {reached ? <StatusPill tone="positive">{t('goals.reached')}</StatusPill> : null}
      {!reached && goal.monthlyNeededCents && goal.targetDate ? (
        <Text color="inkMuted">
          {t('goals.monthly', {
            amount: formatMoney(goal.monthlyNeededCents, { hidden }),
            date: formatDate(goal.targetDate, 'form'),
          })}
        </Text>
      ) : null}
      {account ? (
        <Text variant="caption" color="inkMuted">
          {t('goals.linked', { account: account.name })}
        </Text>
      ) : null}
    </Card>
  );
}

function GoalSheet({
  goal,
  draft,
  accounts,
  onClose,
}: {
  goal: Goal | null;
  draft: Draft | null;
  accounts: readonly Account[];
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState(goal?.name ?? draft?.name ?? '');
  const [kind, setKind] = useState<GoalKind>(goal?.kind ?? draft?.kind ?? 'SAVINGS');
  const [target, setTarget] = useState(
    goal
      ? centsToInput(goal.targetCents)
      : draft?.targetCents
        ? centsToInput(draft.targetCents)
        : '',
  );
  const [targetDateText, setTargetDateText] = useState(
    goal?.targetDate ? dateToInput(goal.targetDate) : '',
  );
  const [accountId, setAccountId] = useState(goal?.accountId ?? '');
  const [saved, setSaved] = useState(goal ? centsToInput(goal.savedCents) : '0,00');
  const targetCents = parseMoneyInput(target);
  const savedCents = parseMoneyInput(saved);
  const targetDate = parseDateInput(targetDateText);
  const dateInvalid = targetDateText !== '' && !targetDate;
  const savable = accounts.filter(
    (account) => !account.archived && account.type !== 'CREDIT_CARD' && account.type !== 'LOAN',
  );

  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.goals() });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      if (goal) {
        return apiClient.updateGoal(goal.id, {
          name,
          targetCents: targetCents ?? 0,
          targetDate,
          accountId: accountId || null,
          ...(savedCents !== null ? { savedCents } : {}),
        });
      }
      return apiClient.createGoal({
        name,
        kind,
        targetCents: targetCents ?? 0,
        ...(targetDate ? { targetDate } : {}),
        ...(accountId ? { accountId } : {}),
        savedCents: savedCents ?? 0,
      });
    },
    onSuccess: done,
  });
  const archive = useMutation({
    mutationFn: () => apiClient.updateGoal(goal?.id ?? '', { archived: !goal?.archived }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteGoal(goal?.id ?? ''),
    onSuccess: done,
  });
  const fields = fieldErrors(t, save.error);

  return (
    <Sheet open title={goal ? t('goals.editTitle') : t('goals.formTitle')} onClose={onClose}>
      <TextField
        label={t('goals.fields.name')}
        value={name}
        onChangeText={setName}
        error={fields.name}
      />
      {goal ? null : (
        <SelectField
          label={t('goals.fields.kind')}
          value={kind}
          options={[
            { value: 'SAVINGS', label: t('goals.kinds.SAVINGS') },
            { value: 'EMERGENCY_FUND', label: t('goals.kinds.EMERGENCY_FUND') },
          ]}
          onChange={(value) => setKind(value as GoalKind)}
        />
      )}
      <TextField
        label={t('goals.fields.target')}
        keyboardType="decimal-pad"
        value={target}
        onChangeText={setTarget}
        error={fields.targetCents}
      />
      <TextField
        label={t('goals.fields.targetDate')}
        keyboardType="number-pad"
        placeholder="DD/MM/AAAA"
        value={targetDateText}
        onChangeText={(value) => setTargetDateText(maskDateInput(value))}
        error={
          targetDateText.length === 10 && dateInvalid
            ? t('errors:validation.INVALID')
            : fields.targetDate
        }
      />
      <SelectField
        label={t('goals.fields.account')}
        value={accountId}
        options={[
          { value: '', label: t('goals.fields.noAccount') },
          ...savable.map((account) => ({ value: account.id, label: account.name })),
        ]}
        onChange={setAccountId}
      />
      {accountId ? null : (
        <TextField
          label={t('goals.fields.saved')}
          keyboardType="decimal-pad"
          value={saved}
          onChangeText={setSaved}
          error={fields.savedCents}
        />
      )}
      {save.isError && Object.keys(fields).length === 0 ? (
        <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
      ) : null}
      <Button
        loading={save.isPending}
        disabled={!name.trim() || targetCents === null || targetCents <= 0 || dateInvalid}
        onPress={() => save.mutate()}
      >
        {t('common.save')}
      </Button>
      {goal ? (
        <Row gap={space[2]}>
          <Button
            grow
            variant="secondary"
            loading={archive.isPending}
            onPress={() => archive.mutate()}
          >
            {goal.archived ? t('goals.unarchive') : t('goals.archive')}
          </Button>
          <Button grow variant="danger" loading={remove.isPending} onPress={() => remove.mutate()}>
            {t('common.delete')}
          </Button>
        </Row>
      ) : null}
    </Sheet>
  );
}
