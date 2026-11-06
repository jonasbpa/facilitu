import { budgetsQueryOptions, categoriesQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Budget, Category } from '@facilitu/contracts';
import { formatMoney, formatPercent } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowUpRight, CircleDashed, Gauge, Pencil, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { CategoryOptions } from '../../components/category-options';
import { Meter } from '../../components/charts';
import { StatTile } from '../../components/stat-tile';
import { Amount } from '../../components/money';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  Loading,
  MonthPicker,
  Notice,
  PageHeader,
  SelectField,
  SelectItem,
  StatusPill,
  TextField,
} from '../../components/ui';
import { useCategoryName } from '../../lib/category-name';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { useHideValues } from '../../lib/hide-values-context';
import { centsToInput, parseMoneyInput } from '../../lib/money-input';
import { thisMonth } from '../../lib/months';

export const Route = createFileRoute('/_app/budgets')({
  validateSearch: z.object({
    month: z
      .string()
      .regex(/^\d{4}-\d{2}$/)
      .optional(),
  }),
  component: BudgetsPage,
});

const levelTone = { ok: 'positive', warning: 'warning', over: 'danger' } as const;

function BudgetsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const month = search.month ?? thisMonth();
  const overview = useQuery(budgetsQueryOptions(apiClient, month));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const [editing, setEditing] = useState<Budget | 'new' | null>(null);

  const monthInput = (
    <MonthPicker
      size="md"
      label={t('budgets.month')}
      value={month}
      onValueChange={(value) => void navigate({ search: { month: value } })}
    />
  );

  return (
    <>
      <PageHeader
        title={t('budgets.title')}
        actions={
          <>
            {monthInput}
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setEditing('new')}
            >
              {t('budgets.add')}
            </Button>
          </>
        }
      />
      {overview.isPending ? <Loading /> : null}
      {overview.isError ? <Notice tone="danger">{errorMessage(t, overview.error)}</Notice> : null}
      {overview.data && overview.data.budgets.length === 0 ? (
        <EmptyState title={t('budgets.emptyTitle')} body={t('budgets.emptyBody')} />
      ) : null}
      {overview.data && overview.data.budgets.length > 0 ? (
        <>
          <dl className="grid gap-3 sm:grid-cols-3">
            <StatTile
              icon={Gauge}
              tone="brand"
              label={t('budgets.total')}
              value={<Amount cents={overview.data.totalBudgetCents} size="heading" />}
              detail={
                overview.data.monthElapsed > 0 && overview.data.monthElapsed < 1
                  ? t('budgets.pace', { percent: formatPercent(overview.data.monthElapsed) })
                  : undefined
              }
            />
            <StatTile
              icon={ArrowUpRight}
              tone="neutral"
              label={t('budgets.spent')}
              value={<Amount cents={overview.data.totalSpentCents} size="heading" />}
            />
            <StatTile
              icon={CircleDashed}
              tone="neutral"
              label={t('budgets.unbudgeted')}
              value={<Amount cents={overview.data.unbudgetedSpentCents} size="heading" />}
            />
          </dl>
          <Card>
            <ul className="flex flex-col divide-y divide-line">
              {overview.data.budgets.map((budget) => {
                const category = categories.data?.find((c) => c.id === budget.categoryId);
                return (
                  <BudgetRow
                    key={budget.categoryId}
                    budget={budget}
                    name={categoryName(category)}
                    month={month}
                    onEdit={() => setEditing(budget)}
                  />
                );
              })}
            </ul>
          </Card>
        </>
      ) : null}
      {editing ? (
        <BudgetDialog
          budget={editing === 'new' ? null : editing}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function BudgetRow({
  budget,
  name,
  month,
  onEdit,
}: {
  budget: Budget;
  name: string;
  month: string;
  onEdit: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const left = budget.amountCents - budget.spentCents;
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link
          to="/transactions"
          search={{ month, categoryId: budget.categoryId }}
          className={cx('rounded-sm text-body-strong hover:underline', focusRing)}
        >
          {name}
        </Link>
        <div className="flex items-center gap-2">
          <StatusPill tone={levelTone[budget.level]}>
            {t(`budgets.levels.${budget.level}`)}
          </StatusPill>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('budgets.edit', { category: name })}
            icon={<Pencil aria-hidden className="size-4" />}
            onClick={onEdit}
          />
        </div>
      </div>
      <Meter value={budget.spentCents} max={budget.amountCents} label={name} />
      <div className="flex flex-wrap justify-between gap-2 text-caption text-ink-muted normal-case">
        <span>
          {t('budgets.spentOf', {
            spent: formatMoney(budget.spentCents, { hidden }),
            limit: formatMoney(budget.amountCents, { hidden }),
          })}
        </span>
        <span>
          {left >= 0
            ? t('budgets.left', { amount: formatMoney(left, { hidden }) })
            : t('budgets.over', { amount: formatMoney(-left, { hidden }) })}
        </span>
      </div>
    </li>
  );
}

function BudgetDialog({
  budget,
  categories,
  onClose,
}: {
  budget: Budget | null;
  categories: readonly Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [categoryId, setCategoryId] = useState(budget?.categoryId ?? '');
  const [amount, setAmount] = useState(budget ? centsToInput(budget.amountCents) : '');
  const cents = parseMoneyInput(amount);
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.budgets() });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => apiClient.setBudget(categoryId, cents ?? 0),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteBudget(budget?.categoryId ?? ''),
    onSuccess: done,
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog open title={t('budgets.formTitle')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <SelectField
          label={t('budgets.category')}
          value={categoryId}
          disabled={budget !== null}
          onValueChange={(value) => setCategoryId(value)}
        >
          <SelectItem value="" disabled>
            {t('categoriesPage.chooseCategory')}
          </SelectItem>
          <CategoryOptions categories={categories} kind="EXPENSE" />
        </SelectField>
        <TextField
          label={t('budgets.amount')}
          hint={t('budgets.amountHint')}
          inputMode="decimal"
          value={amount}
          error={
            amount && (cents === null || cents <= 0) ? t('errors:validation.INVALID') : undefined
          }
          onChange={(event) => setAmount(event.target.value)}
        />
        {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
        <div className="flex flex-wrap justify-between gap-2">
          {budget ? (
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t('budgets.remove')}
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
              disabled={!categoryId || cents === null || cents <= 0}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
