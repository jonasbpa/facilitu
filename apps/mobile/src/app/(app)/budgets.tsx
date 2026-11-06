import { budgetsQueryOptions, categoriesQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Budget, Category } from '@facilitu/contracts';
import { centsToInput, parseMoneyInput, thisMonth } from '@facilitu/domain';
import { formatMoney, formatPercent } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { ArrowUpRight, CircleDashed, Gauge, Pencil, Plus } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';

import { Meter } from '@/components/charts';
import { Amount, MonthStepper } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  EmptyState,
  ErrorNotice,
  IconButton,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  Sheet,
  StatRow,
  StatusPill,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useCategoryName, useCategoryOptions } from '@/lib/category';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';

const levelTone = { ok: 'positive', warning: 'warning', over: 'danger' } as const;

export default function BudgetsPage() {
  const t = useT();
  const params = useLocalSearchParams<{ month?: string }>();
  const [month, setMonth] = useState(params.month ?? thisMonth());
  const overview = useQuery(budgetsQueryOptions(apiClient, month));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const [editing, setEditing] = useState<Budget | 'new' | null>(null);

  return (
    <Screen>
      <Stack.Screen options={{ title: t('budgets.title') }} />
      <MonthStepper month={month} onChange={setMonth} />
      <Button icon={Plus} onPress={() => setEditing('new')}>
        {t('budgets.add')}
      </Button>
      {overview.isPending ? <Loading /> : null}
      {overview.isError ? (
        <ErrorNotice
          message={errorMessage(t, overview.error)}
          onRetry={() => void overview.refetch()}
        />
      ) : null}
      {overview.data?.budgets.length === 0 ? (
        <EmptyState title={t('budgets.emptyTitle')} body={t('budgets.emptyBody')} />
      ) : null}
      {overview.data && overview.data.budgets.length > 0 ? (
        <>
          <Card gap={space[3]}>
            <StatRow
              icon={Gauge}
              tone="brand"
              label={t('budgets.total')}
              value={<Amount cents={overview.data.totalBudgetCents} />}
            />
            <StatRow
              icon={ArrowUpRight}
              tone="neutral"
              label={t('budgets.spent')}
              value={<Amount cents={overview.data.totalSpentCents} />}
            />
            <StatRow
              icon={CircleDashed}
              tone="neutral"
              label={t('budgets.unbudgeted')}
              value={<Amount cents={overview.data.unbudgetedSpentCents} />}
            />
            {overview.data.monthElapsed > 0 && overview.data.monthElapsed < 1 ? (
              <Text variant="caption" color="inkMuted" style={{ textAlign: 'right' }}>
                {t('budgets.pace', { percent: formatPercent(overview.data.monthElapsed) })}
              </Text>
            ) : null}
          </Card>
          <Card gap={0}>
            {overview.data.budgets.map((budget, index) => (
              <View key={budget.categoryId}>
                {index > 0 ? <Divider /> : null}
                <BudgetRow
                  budget={budget}
                  name={categoryName(categories.data?.find((c) => c.id === budget.categoryId))}
                  month={month}
                  onEdit={() => setEditing(budget)}
                />
              </View>
            ))}
          </Card>
        </>
      ) : null}
      {editing ? (
        <BudgetSheet
          budget={editing === 'new' ? null : editing}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Screen>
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
  const t = useT();
  const { hidden } = useHideValues();
  const left = budget.amountCents - budget.spentCents;
  return (
    <Col gap={space[2]} style={{ paddingVertical: space[3] }}>
      <Row justify="space-between" gap={space[2]}>
        <Text
          variant="bodyStrong"
          numberOfLines={1}
          style={{ flexShrink: 1 }}
          onPress={() =>
            router.push({
              pathname: '/transactions',
              params: { month, categoryId: budget.categoryId },
            })
          }
        >
          {name}
        </Text>
        <Row gap={space[1]}>
          <StatusPill tone={levelTone[budget.level]}>
            {t(`budgets.levels.${budget.level}`)}
          </StatusPill>
          <IconButton
            icon={Pencil}
            label={t('budgets.edit', { category: name })}
            onPress={onEdit}
          />
        </Row>
      </Row>
      <Meter value={budget.spentCents} max={budget.amountCents} label={name} />
      <Text variant="caption" color="inkMuted">
        {t('budgets.spentOf', {
          spent: formatMoney(budget.spentCents, { hidden }),
          limit: formatMoney(budget.amountCents, { hidden }),
        })}
      </Text>
      <Text variant="caption" color="inkMuted">
        {left >= 0
          ? t('budgets.left', { amount: formatMoney(left, { hidden }) })
          : t('budgets.over', { amount: formatMoney(-left, { hidden }) })}
      </Text>
    </Col>
  );
}

function BudgetSheet({
  budget,
  categories,
  onClose,
}: {
  budget: Budget | null;
  categories: readonly Category[];
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const options = useCategoryOptions(categories, 'EXPENSE');
  const categoryName = useCategoryName();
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

  return (
    <Sheet open title={t('budgets.formTitle')} onClose={onClose}>
      {budget ? (
        <Text variant="bodyStrong">
          {categoryName(categories.find((category) => category.id === budget.categoryId))}
        </Text>
      ) : (
        <SelectField
          label={t('budgets.category')}
          value={categoryId}
          placeholder={t('categoriesPage.chooseCategory')}
          options={options}
          onChange={setCategoryId}
        />
      )}
      <TextField
        label={t('budgets.amount')}
        hint={t('budgets.amountHint')}
        keyboardType="decimal-pad"
        value={amount}
        onChangeText={setAmount}
        error={
          amount && (cents === null || cents <= 0) ? t('errors:validation.INVALID') : undefined
        }
      />
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
      {remove.isError ? <Notice tone="danger">{errorMessage(t, remove.error)}</Notice> : null}
      <Button
        loading={save.isPending}
        disabled={!categoryId || cents === null || cents <= 0}
        onPress={() => save.mutate()}
      >
        {t('common.save')}
      </Button>
      {budget ? (
        <Button variant="danger" loading={remove.isPending} onPress={() => remove.mutate()}>
          {t('budgets.remove')}
        </Button>
      ) : null}
    </Sheet>
  );
}
