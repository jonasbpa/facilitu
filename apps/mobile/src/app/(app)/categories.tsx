import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  rulesQueryOptions,
} from '@facilitu/api-client';
import type { Category, CategoryKind } from '@facilitu/contracts';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Plus, Trash2 } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';

import { CategoryChip } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  ErrorNotice,
  IconButton,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  Sheet,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useCategoryName } from '@/lib/category';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';

const kinds: CategoryKind[] = ['EXPENSE', 'INCOME', 'TRANSFER'];

export default function CategoriesPage() {
  const t = useT();
  const name = useCategoryName();
  const queryClient = useQueryClient();
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const rules = useQuery(rulesQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Category | null>(null);
  const [ruleOpen, setRuleOpen] = useState(false);
  const deleteRule = useMutation({
    mutationFn: (id: string) => apiClient.deleteRule(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.rules() }),
  });
  const title = <Stack.Screen options={{ title: t('categoriesPage.title') }} />;

  if (categories.isPending) {
    return (
      <Screen>
        {title}
        <Loading />
      </Screen>
    );
  }
  if (categories.isError) {
    return (
      <Screen>
        {title}
        <ErrorNotice
          message={errorMessage(t, categories.error)}
          onRetry={() => void categories.refetch()}
        />
      </Screen>
    );
  }
  const all = categories.data;
  const byId = new Map(all.map((category) => [category.id, category]));
  const byName = (a: Category, b: Category) => name(a).localeCompare(name(b), 'pt-BR');

  return (
    <Screen>
      {title}
      <Row gap={space[2]}>
        <Button grow icon={Plus} onPress={() => setRuleOpen(true)}>
          {t('categoriesPage.addRule')}
        </Button>
        <Button grow variant="secondary" onPress={() => setCreating(true)}>
          {t('categoriesPage.add')}
        </Button>
      </Row>
      <Card>
        <Text variant="heading">{t('categoriesPage.rulesTitle')}</Text>
        <Text color="inkMuted">{t('categoriesPage.rulesBody')}</Text>
        {(rules.data ?? []).length === 0 ? (
          <Text color="inkMuted">{t('categoriesPage.noRules')}</Text>
        ) : (
          (rules.data ?? []).map((rule) => (
            <Row key={rule.id} gap={space[2]}>
              <Col gap={2} style={{ flex: 1 }}>
                <Text>{t('categoriesPage.ruleText', { text: rule.matchText })}</Text>
                <CategoryChip category={byId.get(rule.categoryId)} categories={all} />
                {rule.accountId ? (
                  <Text variant="caption" color="inkMuted">
                    {accounts.data?.find((account) => account.id === rule.accountId)?.name}
                  </Text>
                ) : null}
              </Col>
              <IconButton
                icon={Trash2}
                label={t('categoriesPage.deleteRule', { text: rule.matchText })}
                onPress={() => deleteRule.mutate(rule.id)}
              />
            </Row>
          ))
        )}
      </Card>
      {kinds.map((kind) => (
        <Card key={kind} gap={0}>
          <Text variant="heading" style={{ paddingBottom: space[2] }}>
            {t(`categoriesPage.kinds.${kind}`)}
          </Text>
          {all
            .filter((category) => category.kind === kind && !category.parentId)
            .sort(byName)
            .map((top, index) => (
              <View key={top.id}>
                {index > 0 ? <Divider /> : null}
                <CategoryLine category={top} categories={all} onEdit={setEditing} />
                <View style={{ paddingLeft: space[4] }}>
                  {all
                    .filter((child) => child.parentId === top.id)
                    .sort(byName)
                    .map((child) => (
                      <CategoryLine
                        key={child.id}
                        category={child}
                        categories={all}
                        onEdit={setEditing}
                      />
                    ))}
                </View>
              </View>
            ))}
        </Card>
      ))}
      {creating ? <CategorySheet categories={all} onClose={() => setCreating(false)} /> : null}
      {editing ? (
        <CategorySheet category={editing} categories={all} onClose={() => setEditing(null)} />
      ) : null}
      {ruleOpen ? (
        <RuleSheet
          categories={all}
          accounts={accounts.data ?? []}
          onClose={() => setRuleOpen(false)}
        />
      ) : null}
    </Screen>
  );
}

function CategoryLine({
  category,
  categories,
  onEdit,
}: {
  category: Category;
  categories: Category[];
  onEdit: (category: Category) => void;
}) {
  const t = useT();
  return (
    <Row justify="space-between" gap={space[3]}>
      <Row gap={space[1]} style={{ flexShrink: 1, opacity: category.archived ? 0.6 : 1 }}>
        <CategoryChip category={category} categories={categories} />
        {category.archived ? (
          <Text variant="caption" color="inkMuted">
            · {t('categoriesPage.archived')}
          </Text>
        ) : null}
      </Row>
      <Button variant="ghost" size="sm" onPress={() => onEdit(category)}>
        {t('common.edit')}
      </Button>
    </Row>
  );
}

function CategorySheet({
  category,
  categories,
  onClose,
}: {
  category?: Category;
  categories: Category[];
  onClose: () => void;
}) {
  const t = useT();
  const name = useCategoryName();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(category?.name ?? '');
  const [kind, setKind] = useState<CategoryKind>(category?.kind ?? 'EXPENSE');
  const [parentId, setParentId] = useState('');
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.categories() });
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      category
        ? apiClient.updateCategory(category.id, { name: label.trim() || null })
        : apiClient.createCategory({ name: label, kind, ...(parentId ? { parentId } : {}) }),
    onSuccess: done,
  });
  const archive = useMutation({
    mutationFn: () =>
      apiClient.updateCategory(category?.id ?? '', { archived: !category?.archived }),
    onSuccess: done,
  });

  return (
    <Sheet
      open
      title={category ? t('categoriesPage.editTitle') : t('categoriesPage.addTitle')}
      onClose={onClose}
    >
      <TextField
        label={t('categoriesPage.fields.name')}
        hint={
          category?.key
            ? t('categoriesPage.renameHint', {
                name: t(`categories:${category.key}` as 'categories:groceries'),
              })
            : undefined
        }
        value={label}
        onChangeText={setLabel}
        error={fieldErrors(t, save.error).name}
      />
      {category ? null : (
        <>
          <SelectField
            label={t('categoriesPage.fields.kind')}
            value={kind}
            options={kinds.map((value) => ({
              value,
              label: t(`categoriesPage.kinds.${value}`),
            }))}
            onChange={(value) => {
              setKind(value as CategoryKind);
              setParentId('');
            }}
          />
          <SelectField
            label={t('categoriesPage.fields.parent')}
            value={parentId}
            options={[
              { value: '', label: t('categoriesPage.noParent') },
              ...categories
                .filter(
                  (candidate) =>
                    !candidate.parentId && candidate.kind === kind && !candidate.archived,
                )
                .map((candidate) => ({ value: candidate.id, label: name(candidate) })),
            ]}
            onChange={setParentId}
          />
        </>
      )}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
      {archive.isError ? <Notice tone="danger">{errorMessage(t, archive.error)}</Notice> : null}
      <Button loading={save.isPending} onPress={() => save.mutate()}>
        {t('common.save')}
      </Button>
      {category ? (
        <Button variant="ghost" loading={archive.isPending} onPress={() => archive.mutate()}>
          {category.archived ? t('categoriesPage.unarchive') : t('categoriesPage.archive')}
        </Button>
      ) : null}
    </Sheet>
  );
}

function RuleSheet({
  categories,
  accounts,
  onClose,
}: {
  categories: Category[];
  accounts: { id: string; name: string }[];
  onClose: () => void;
}) {
  const t = useT();
  const name = useCategoryName();
  const queryClient = useQueryClient();
  const [matchText, setMatchText] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [result, setResult] = useState<number | null>(null);
  const create = useMutation({
    mutationFn: () =>
      apiClient.createRule({ matchText, categoryId, ...(accountId ? { accountId } : {}) }),
    onSuccess: async (created) => {
      setResult(created.updatedTransactions);
      setMatchText('');
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    },
  });

  return (
    <Sheet open title={t('categoriesPage.ruleTitle')} onClose={onClose}>
      <TextField
        label={t('categoriesPage.fields.matchText')}
        hint={t('categoriesPage.matchHint')}
        value={matchText}
        onChangeText={setMatchText}
        error={fieldErrors(t, create.error).matchText}
      />
      <SelectField
        label={t('categoriesPage.fields.category')}
        value={categoryId}
        placeholder={t('categoriesPage.chooseCategory')}
        options={categories
          .filter((category) => !category.archived)
          .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
          .map((category) => ({ value: category.id, label: name(category) }))}
        onChange={setCategoryId}
      />
      <SelectField
        label={t('categoriesPage.fields.account')}
        value={accountId}
        options={[
          { value: '', label: t('transactions.filters.allAccounts') },
          ...accounts.map((account) => ({ value: account.id, label: account.name })),
        ]}
        onChange={setAccountId}
      />
      {result !== null ? (
        <Notice tone="positive">{t('categoriesPage.ruleApplied', { count: result })}</Notice>
      ) : null}
      {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
      <Button
        loading={create.isPending}
        disabled={!categoryId || matchText.trim().length < 2}
        onPress={() => create.mutate()}
      >
        {t('categoriesPage.ruleSubmit')}
      </Button>
    </Sheet>
  );
}
