import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  rulesQueryOptions,
} from '@facilitu/api-client';
import type { Category, CategoryKind } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Plus, Trash2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { CategoryChip } from '../../components/money';
import { useCategoryName } from '../../lib/category-name';
import {
  Button,
  Card,
  Dialog,
  Loading,
  Notice,
  PageHeader,
  SelectField,
  SelectItem,
  TextField,
} from '../../components/ui';
import { errorMessage, fieldErrors } from '../../lib/errors';

export const Route = createFileRoute('/_app/categories')({
  component: CategoriesPage,
});

const kinds: CategoryKind[] = ['EXPENSE', 'INCOME', 'TRANSFER'];

function CategoriesPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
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

  if (categories.isPending) return <Loading />;
  const all = categories.data ?? [];
  const byId = new Map(all.map((category) => [category.id, category]));

  return (
    <>
      <PageHeader
        title={t('categoriesPage.title')}
        actions={
          <>
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setRuleOpen(true)}
            >
              {t('categoriesPage.addRule')}
            </Button>
            <Button variant="secondary" onClick={() => setCreating(true)}>
              {t('categoriesPage.add')}
            </Button>
          </>
        }
      />
      <Card>
        <h2 className="text-heading">{t('categoriesPage.rulesTitle')}</h2>
        <p className="text-ink-muted">{t('categoriesPage.rulesBody')}</p>
        {(rules.data ?? []).length === 0 ? (
          <p className="mt-3 text-ink-muted">{t('categoriesPage.noRules')}</p>
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-line">
            {(rules.data ?? []).map((rule) => (
              <li key={rule.id} className="flex items-center gap-3 py-2">
                <span className="min-w-0 flex-1">
                  {t('categoriesPage.ruleText', { text: rule.matchText })}{' '}
                  <CategoryChip category={byId.get(rule.categoryId)} categories={all} />
                  {rule.accountId ? (
                    <span className="text-caption text-ink-muted normal-case">
                      {' · '}
                      {accounts.data?.find((account) => account.id === rule.accountId)?.name}
                    </span>
                  ) : null}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t('categoriesPage.deleteRule', { text: rule.matchText })}
                  icon={<Trash2 aria-hidden className="size-4" />}
                  onClick={() => deleteRule.mutate(rule.id)}
                />
              </li>
            ))}
          </ul>
        )}
      </Card>
      {kinds.map((kind) => (
        <Card key={kind}>
          <h2 className="text-heading">{t(`categoriesPage.kinds.${kind}`)}</h2>
          <ul className="mt-2 flex flex-col divide-y divide-line">
            {all
              .filter((category) => category.kind === kind && !category.parentId)
              .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
              .map((top) => (
                <li key={top.id} className="py-2">
                  <CategoryLine category={top} categories={all} onEdit={setEditing} />
                  <ul className="ml-5 flex flex-col">
                    {all
                      .filter((child) => child.parentId === top.id)
                      .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
                      .map((child) => (
                        <li key={child.id} className="py-1">
                          <CategoryLine category={child} categories={all} onEdit={setEditing} />
                        </li>
                      ))}
                  </ul>
                </li>
              ))}
          </ul>
        </Card>
      ))}
      <CategoryDialog open={creating} categories={all} onClose={() => setCreating(false)} />
      {editing ? (
        <CategoryDialog open category={editing} categories={all} onClose={() => setEditing(null)} />
      ) : null}
      <RuleDialog
        open={ruleOpen}
        categories={all}
        accounts={accounts.data ?? []}
        onClose={() => setRuleOpen(false)}
      />
    </>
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
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <div className="flex items-center justify-between gap-3">
      <span className={category.archived ? 'opacity-60' : ''}>
        <CategoryChip category={category} categories={categories} />
        {category.archived ? (
          <span className="text-caption text-ink-muted normal-case">
            {' '}
            · {t('categoriesPage.archived')}
          </span>
        ) : null}
      </span>
      <Button variant="ghost" size="sm" onClick={() => onEdit(category)}>
        {t('common.edit')}
      </Button>
    </div>
  );
}

function CategoryDialog({
  open,
  category,
  categories,
  onClose,
}: {
  open: boolean;
  category?: Category;
  categories: Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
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

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog
      open={open}
      title={category ? t('categoriesPage.editTitle') : t('categoriesPage.addTitle')}
      onClose={onClose}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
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
          error={fieldErrors(t, save.error).name}
          onChange={(event) => setLabel(event.target.value)}
        />
        {category ? null : (
          <>
            <SelectField
              label={t('categoriesPage.fields.kind')}
              value={kind}
              onValueChange={(value) => {
                setKind(value as CategoryKind);
                setParentId('');
              }}
            >
              {kinds.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(`categoriesPage.kinds.${value}`)}
                </SelectItem>
              ))}
            </SelectField>
            <SelectField
              label={t('categoriesPage.fields.parent')}
              value={parentId}
              onValueChange={(value) => setParentId(value)}
            >
              <SelectItem value="">{t('categoriesPage.noParent')}</SelectItem>
              {categories
                .filter(
                  (candidate) =>
                    !candidate.parentId && candidate.kind === kind && !candidate.archived,
                )
                .map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {name(candidate)}
                  </SelectItem>
                ))}
            </SelectField>
          </>
        )}
        {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
        <div className="flex flex-wrap justify-between gap-2">
          {category ? (
            <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate()}>
              {category.archived ? t('categoriesPage.unarchive') : t('categoriesPage.archive')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" loading={save.isPending}>
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

function RuleDialog({
  open,
  categories,
  accounts,
  onClose,
}: {
  open: boolean;
  categories: Category[];
  accounts: { id: string; name: string }[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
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

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <Dialog
      open={open}
      title={t('categoriesPage.ruleTitle')}
      onClose={() => {
        setResult(null);
        onClose();
      }}
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('categoriesPage.fields.matchText')}
          hint={t('categoriesPage.matchHint')}
          value={matchText}
          error={fieldErrors(t, create.error).matchText}
          onChange={(event) => setMatchText(event.target.value)}
        />
        <SelectField
          label={t('categoriesPage.fields.category')}
          value={categoryId}
          onValueChange={(value) => setCategoryId(value)}
        >
          <SelectItem value="" disabled>
            {t('categoriesPage.chooseCategory')}
          </SelectItem>
          {categories
            .filter((category) => !category.archived)
            .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
            .map((category) => (
              <SelectItem key={category.id} value={category.id}>
                {name(category)}
              </SelectItem>
            ))}
        </SelectField>
        <SelectField
          label={t('categoriesPage.fields.account')}
          value={accountId}
          onValueChange={(value) => setAccountId(value)}
        >
          <SelectItem value="">{t('transactions.filters.allAccounts')}</SelectItem>
          {accounts.map((account) => (
            <SelectItem key={account.id} value={account.id}>
              {account.name}
            </SelectItem>
          ))}
        </SelectField>
        {result !== null ? (
          <Notice tone="positive">{t('categoriesPage.ruleApplied', { count: result })}</Notice>
        ) : null}
        {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
        <div className="flex justify-end gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setResult(null);
              onClose();
            }}
          >
            {t('common.close')}
          </Button>
          <Button
            type="submit"
            loading={create.isPending}
            disabled={!categoryId || matchText.trim().length < 2}
          >
            {t('categoriesPage.ruleSubmit')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
