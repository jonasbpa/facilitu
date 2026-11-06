import { accountsQueryOptions, goalsQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Account, Goal, GoalKind } from '@facilitu/contracts';
import { formatDate, formatMoney, formatPercent } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Pencil, Plus, ShieldCheck, Target } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { Meter } from '../../components/charts';
import {
  Button,
  Card,
  DateField,
  Dialog,
  EmptyState,
  IconButton,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  SelectItem,
  StatusPill,
  TextField,
} from '../../components/ui';
import { cx } from '../../lib/cx';
import { errorMessage, fieldErrors } from '../../lib/errors';
import { useHideValues } from '../../lib/hide-values-context';
import { centsToInput, parseMoneyInput } from '../../lib/money-input';

export const Route = createFileRoute('/_app/goals')({
  component: GoalsPage,
});

interface Draft {
  kind: GoalKind;
  name: string;
  targetCents: number;
}

function GoalsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const goals = useQuery(goalsQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [editing, setEditing] = useState<Goal | Draft | null>(null);

  if (goals.isPending) return <Loading />;
  if (goals.isError) return <Notice tone="danger">{errorMessage(t, goals.error)}</Notice>;
  const { emergencyFund } = goals.data;
  const active = goals.data.goals.filter((goal) => !goal.archived);
  const archived = goals.data.goals.filter((goal) => goal.archived);
  const hasEmergency = active.some((goal) => goal.kind === 'EMERGENCY_FUND');

  return (
    <>
      <PageHeader
        title={t('goals.title')}
        actions={
          <Button
            icon={<Plus aria-hidden className="size-4" />}
            onClick={() => setEditing({ kind: 'SAVINGS', name: '', targetCents: 0 })}
          >
            {t('goals.add')}
          </Button>
        }
      />
      {!hasEmergency ? (
        <Card className="flex flex-col gap-3">
          <h2 className="flex items-center gap-2 text-heading">
            <ShieldCheck aria-hidden className="size-5 text-brand" />
            {t('goals.emergencyTitle')}
          </h2>
          {emergencyFund.suggestedTargetCents > 0 ? (
            <>
              <p className="text-ink-muted">
                {t('goals.emergencyBody', {
                  average: formatMoney(emergencyFund.averageMonthlyExpenseCents, { hidden }),
                  target: formatMoney(emergencyFund.suggestedTargetCents, { hidden }),
                })}
              </p>
              <div>
                <Button
                  onClick={() =>
                    setEditing({
                      kind: 'EMERGENCY_FUND',
                      name: t('goals.emergencyTitle'),
                      targetCents: emergencyFund.suggestedTargetCents,
                    })
                  }
                >
                  {t('goals.emergencyCreate')}
                </Button>
              </div>
            </>
          ) : (
            <p className="text-ink-muted">{t('goals.emergencyNoData')}</p>
          )}
        </Card>
      ) : null}
      {active.length === 0 ? (
        <EmptyState title={t('goals.emptyTitle')} body={t('goals.emptyBody')} />
      ) : (
        <div className="grid gap-6 md:grid-cols-2">
          {active.map((goal) => (
            <GoalCard
              key={goal.id}
              goal={goal}
              accounts={accounts.data ?? []}
              onEdit={() => setEditing(goal)}
            />
          ))}
        </div>
      )}
      {archived.length > 0 ? (
        <Card>
          <h2 className="text-heading">{t('goals.archived')}</h2>
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {archived.map((goal) => (
              <li key={goal.id} className="flex items-center justify-between gap-3 py-2">
                <span className="truncate">{goal.name}</span>
                <Button variant="ghost" size="sm" onClick={() => setEditing(goal)}>
                  {t('common.edit')}
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      {editing ? (
        <GoalDialog
          goal={'id' in editing ? editing : null}
          draft={'id' in editing ? null : editing}
          accounts={accounts.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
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
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const account = accounts.find((candidate) => candidate.id === goal.accountId);
  const reached = goal.currentCents >= goal.targetCents;
  return (
    <Card className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <span
          aria-hidden
          className={cx(
            'flex size-10 shrink-0 items-center justify-center rounded-full',
            reached ? 'bg-positive-soft text-positive' : 'bg-brand-soft text-brand',
          )}
        >
          {goal.kind === 'EMERGENCY_FUND' ? (
            <ShieldCheck className="size-5" strokeWidth={1.75} />
          ) : (
            <Target className="size-5" strokeWidth={1.75} />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col">
          <h2 className="truncate text-heading">{goal.name}</h2>
          <span className="text-caption text-ink-muted normal-case">
            {t(`goals.kinds.${goal.kind}`)}
          </span>
        </div>
        <span className="text-heading tabular-nums">
          {formatPercent(
            Math.min(1, goal.targetCents > 0 ? goal.currentCents / goal.targetCents : 0),
          )}
        </span>
        <IconButton size="sm" label={t('goals.editNamed', { name: goal.name })} onClick={onEdit}>
          <Pencil aria-hidden className="size-4" />
        </IconButton>
      </div>
      <Meter
        value={goal.currentCents}
        max={goal.targetCents}
        tone={reached ? 'positive' : 'brand'}
        label={goal.name}
      />
      <p className="flex flex-wrap items-center justify-between gap-2">
        <span className="tabular-nums">
          {t('goals.progress', {
            current: formatMoney(goal.currentCents, { hidden }),
            target: formatMoney(goal.targetCents, { hidden }),
          })}
        </span>
        {reached ? <StatusPill tone="positive">{t('goals.reached')}</StatusPill> : null}
      </p>
      {!reached && goal.monthlyNeededCents && goal.targetDate ? (
        <p className="text-ink-muted">
          {t('goals.monthly', {
            amount: formatMoney(goal.monthlyNeededCents, { hidden }),
            date: formatDate(goal.targetDate, 'form'),
          })}
        </p>
      ) : null}
      {account ? (
        <p className="text-caption text-ink-muted normal-case">
          {t('goals.linked', { account: account.name })}
        </p>
      ) : null}
    </Card>
  );
}

function GoalDialog({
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
  const { t } = useTranslation(['common', 'errors', 'categories']);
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
  const [targetDate, setTargetDate] = useState(goal?.targetDate ?? '');
  const [accountId, setAccountId] = useState(goal?.accountId ?? '');
  const [saved, setSaved] = useState(goal ? centsToInput(goal.savedCents) : '0,00');
  const targetCents = parseMoneyInput(target);
  const savedCents = parseMoneyInput(saved);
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
          targetDate: targetDate || null,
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

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog open title={goal ? t('goals.editTitle') : t('goals.formTitle')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('goals.fields.name')}
          value={name}
          error={fields.name}
          onChange={(event) => setName(event.target.value)}
        />
        {goal ? null : (
          <SelectField
            label={t('goals.fields.kind')}
            value={kind}
            onValueChange={(value) => setKind(value as GoalKind)}
          >
            <SelectItem value="SAVINGS">{t('goals.kinds.SAVINGS')}</SelectItem>
            <SelectItem value="EMERGENCY_FUND">{t('goals.kinds.EMERGENCY_FUND')}</SelectItem>
          </SelectField>
        )}
        <TextField
          label={t('goals.fields.target')}
          inputMode="decimal"
          value={target}
          error={fields.targetCents}
          onChange={(event) => setTarget(event.target.value)}
        />
        <DateField
          label={t('goals.fields.targetDate')}
          value={targetDate}
          error={fields.targetDate}
          onValueChange={setTargetDate}
          clearable
        />
        <SelectField
          label={t('goals.fields.account')}
          value={accountId}
          onValueChange={(value) => setAccountId(value)}
        >
          <SelectItem value="">{t('goals.fields.noAccount')}</SelectItem>
          {savable.map((account) => (
            <SelectItem key={account.id} value={account.id}>
              {account.name}
            </SelectItem>
          ))}
        </SelectField>
        {accountId ? null : (
          <TextField
            label={t('goals.fields.saved')}
            inputMode="decimal"
            value={saved}
            error={fields.savedCents}
            onChange={(event) => setSaved(event.target.value)}
          />
        )}
        {save.isError && Object.keys(fields).length === 0 ? (
          <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
        ) : null}
        <div className="flex flex-wrap justify-between gap-2">
          {goal ? (
            <div className="flex gap-2">
              <Button
                variant="secondary"
                loading={archive.isPending}
                onClick={() => archive.mutate()}
              >
                {goal.archived ? t('goals.unarchive') : t('goals.archive')}
              </Button>
              <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
                {t('common.delete')}
              </Button>
            </div>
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
              disabled={!name.trim() || targetCents === null || targetCents <= 0}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
