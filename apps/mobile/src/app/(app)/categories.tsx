import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  rulesQueryOptions,
} from '@facilitu/api-client';
import type { Category, CategoryKind } from '@facilitu/contracts';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { ArrowRight, ChevronRight, Pencil, Plus, Trash2, Wand2 } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { CategoryChip } from '@/components/money';
import {
  Button,
  Card,
  ChipTabs,
  Col,
  Divider,
  ErrorNotice,
  IconButton,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  SettingRow,
  Sheet,
  StatusPill,
  Switch,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { categoryColor, useCategoryName } from '@/lib/category';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

const kinds: CategoryKind[] = ['EXPENSE', 'INCOME', 'TRANSFER'];
type Tab = CategoryKind | 'rules';

interface Draft {
  category?: Category;
  kind?: CategoryKind;
  parentId?: string;
}

export default function CategoriesPage() {
  const t = useT();
  const name = useCategoryName();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const rules = useQuery(rulesQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [tab, setTab] = useState<Tab>('EXPENSE');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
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
  const ruleList = rules.data ?? [];
  const byName = (a: Category, b: Category) => name(a).localeCompare(name(b), 'pt-BR');
  const visible = (category: Category) => showArchived || !category.archived;
  const kind = tab === 'rules' ? null : tab;
  const tops = kind
    ? all
        .filter((category) => category.kind === kind && !category.parentId && visible(category))
        .sort(byName)
    : [];
  const archivedCount = kind
    ? all.filter((category) => category.kind === kind && category.archived).length
    : 0;
  const activeCount = (value: CategoryKind) =>
    all.filter((category) => category.kind === value && !category.archived).length;

  return (
    <Screen>
      {title}
      <Row gap={space[2]}>
        <Button grow icon={Plus} onPress={() => setDraft({ kind: kind ?? 'EXPENSE' })}>
          {t('categoriesPage.add')}
        </Button>
        <Button grow variant="secondary" icon={Wand2} onPress={() => setRuleOpen(true)}>
          {t('categoriesPage.addRule')}
        </Button>
      </Row>
      <ChipTabs
        label={t('categoriesPage.tabsLabel')}
        value={tab}
        onChange={setTab}
        options={[
          ...kinds.map((value) => ({
            value,
            label: t('categoriesPage.tabCount', {
              label: t(`categoriesPage.kinds.${value}`),
              count: activeCount(value),
            }),
          })),
          {
            value: 'rules' as const,
            label: t('categoriesPage.tabCount', {
              label: t('categoriesPage.rulesTitle'),
              count: ruleList.length,
            }),
          },
        ]}
      />
      {kind && archivedCount > 0 ? (
        <SettingRow label={t('categoriesPage.showArchived', { count: archivedCount })}>
          <Switch
            label={t('categoriesPage.showArchived', { count: archivedCount })}
            value={showArchived}
            onChange={setShowArchived}
          />
        </SettingRow>
      ) : null}

      {kind
        ? tops.map((top) => {
            const children = all
              .filter((child) => child.parentId === top.id && visible(child))
              .sort(byName);
            return (
              <Card key={top.id} gap={0} style={{ padding: 0, opacity: top.archived ? 0.6 : 1 }}>
                <Row gap={space[3]} style={{ padding: space[4], paddingBottom: space[3] }}>
                  <View
                    style={{
                      width: 36,
                      height: 36,
                      borderRadius: radius.md,
                      backgroundColor: colors.surfaceSunken,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <View
                      style={{
                        width: 12,
                        height: 12,
                        borderRadius: radius.full,
                        backgroundColor: colors[categoryColor(top, all)],
                      }}
                    />
                  </View>
                  <Col gap={2} style={{ flex: 1 }}>
                    <Text variant="bodyStrong" numberOfLines={1}>
                      {name(top)}
                    </Text>
                    <Text variant="caption" color="inkMuted">
                      {top.archived
                        ? t('categoriesPage.archived')
                        : t('categoriesPage.subcategories', { count: children.length })}
                    </Text>
                  </Col>
                  <IconButton
                    icon={Pencil}
                    label={t('categoriesPage.editNamed', { name: name(top) })}
                    onPress={() => setDraft({ category: top })}
                  />
                </Row>
                <Divider />
                <Col style={{ padding: space[1] }}>
                  {children.map((child) => (
                    <Pressable
                      key={child.id}
                      accessibilityRole="button"
                      accessibilityLabel={t('categoriesPage.editNamed', { name: name(child) })}
                      onPress={() => setDraft({ category: child })}
                      style={({ pressed }) => ({
                        minHeight: 44,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: space[2],
                        paddingHorizontal: space[3],
                        borderRadius: radius.sm,
                        backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
                        opacity: child.archived ? 0.6 : 1,
                      })}
                    >
                      <Text style={{ flex: 1 }} numberOfLines={1}>
                        {name(child)}
                      </Text>
                      {child.archived ? (
                        <StatusPill>{t('categoriesPage.archived')}</StatusPill>
                      ) : null}
                      <ChevronRight size={16} color={colors.inkMuted} strokeWidth={1.75} />
                    </Pressable>
                  ))}
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => setDraft({ kind: top.kind, parentId: top.id })}
                    style={({ pressed }) => ({
                      minHeight: 44,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: space[2],
                      paddingHorizontal: space[3],
                      borderRadius: radius.sm,
                      backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
                    })}
                  >
                    <Plus size={16} color={colors.inkMuted} strokeWidth={1.75} />
                    <Text color="inkMuted">{t('categoriesPage.addChild')}</Text>
                  </Pressable>
                </Col>
              </Card>
            );
          })
        : null}

      {tab === 'rules' ? (
        <Card gap={0} style={{ padding: 0 }}>
          <Col gap={space[1]} style={{ padding: space[4] }}>
            <Text variant="heading">{t('categoriesPage.rulesTitle')}</Text>
            <Text color="inkMuted">{t('categoriesPage.rulesBody')}</Text>
          </Col>
          {ruleList.length === 0 ? (
            <View style={{ padding: space[4], paddingTop: 0 }}>
              <Text color="inkMuted">{t('categoriesPage.noRulesBody')}</Text>
            </View>
          ) : (
            ruleList.map((rule) => (
              <View key={rule.id}>
                <Divider />
                <Row gap={space[2]} style={{ padding: space[4], paddingVertical: space[3] }}>
                  <Col gap={space[1]} style={{ flex: 1 }}>
                    <Row gap={space[2]} wrap>
                      <Text variant="caption" color="inkMuted" upper>
                        {t('categoriesPage.contains')}
                      </Text>
                      <View
                        style={{
                          paddingHorizontal: space[2],
                          paddingVertical: 2,
                          borderRadius: radius.sm,
                          borderWidth: 1,
                          borderColor: colors.line,
                          backgroundColor: colors.surfaceSunken,
                        }}
                      >
                        <Text>{rule.matchText}</Text>
                      </View>
                      <ArrowRight size={14} color={colors.inkMuted} strokeWidth={1.75} />
                      <CategoryChip category={byId.get(rule.categoryId)} categories={all} />
                    </Row>
                    {rule.accountId ? (
                      <Text variant="caption" color="inkMuted">
                        {accounts.data?.find((account) => account.id === rule.accountId)?.name}
                      </Text>
                    ) : null}
                  </Col>
                  <IconButton
                    icon={Trash2}
                    color="danger"
                    label={t('categoriesPage.deleteRule', { text: rule.matchText })}
                    onPress={() => deleteRule.mutate(rule.id)}
                  />
                </Row>
              </View>
            ))
          )}
        </Card>
      ) : null}

      {draft ? (
        <CategorySheet
          {...(draft.category ? { category: draft.category } : {})}
          initialKind={draft.kind ?? 'EXPENSE'}
          initialParentId={draft.parentId ?? ''}
          categories={all}
          onClose={() => setDraft(null)}
        />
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

function CategorySheet({
  category,
  initialKind = 'EXPENSE',
  initialParentId = '',
  categories,
  onClose,
}: {
  category?: Category;
  /** Where a new category starts: the open tab, or the card's group for a subcategory. */
  initialKind?: CategoryKind;
  initialParentId?: string;
  categories: Category[];
  onClose: () => void;
}) {
  const t = useT();
  const name = useCategoryName();
  const queryClient = useQueryClient();
  const [label, setLabel] = useState(category?.name ?? '');
  const [kind, setKind] = useState<CategoryKind>(category?.kind ?? initialKind);
  const [parentId, setParentId] = useState(initialParentId);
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
