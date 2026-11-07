import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  rulesQueryOptions,
} from '@facilitu/api-client';
import type { Category, CategoryKind } from '@facilitu/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { ArrowRight, Pencil, Plus, Trash2, Wand2 } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { CategoryChip } from '../../components/money';
import { useCategoryName } from '../../lib/category-name';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  IconButton,
  Loading,
  Notice,
  PageHeader,
  SegmentedControl,
  SelectField,
  SelectItem,
  StatusPill,
  Switch,
  TextField,
} from '../../components/ui';
import { categoryMark } from '../../lib/chart-colors';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage, fieldErrors } from '../../lib/errors';

const kinds: CategoryKind[] = ['EXPENSE', 'INCOME', 'TRANSFER'];
const tabs = ['EXPENSE', 'INCOME', 'TRANSFER', 'rules'] as const;
type Tab = (typeof tabs)[number];

export const Route = createFileRoute('/_app/categories')({
  validateSearch: z.object({ tab: z.enum(tabs).optional() }),
  component: CategoriesPage,
});

interface Draft {
  category?: Category;
  kind?: CategoryKind;
  parentId?: string;
}

function CategoriesPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const name = useCategoryName();
  const navigate = Route.useNavigate();
  const tab: Tab = Route.useSearch().tab ?? 'EXPENSE';
  const queryClient = useQueryClient();
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const rules = useQuery(rulesQueryOptions(apiClient));
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ruleOpen, setRuleOpen] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const deleteRule = useMutation({
    mutationFn: (id: string) => apiClient.deleteRule(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.rules() }),
  });

  if (categories.isPending) return <Loading />;
  const all = categories.data ?? [];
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
    <>
      <PageHeader
        title={t('categoriesPage.title')}
        actions={
          <>
            <Button
              variant="secondary"
              icon={<Wand2 aria-hidden className="size-4" />}
              onClick={() => setRuleOpen(true)}
            >
              {t('categoriesPage.addRule')}
            </Button>
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setDraft({ kind: kind ?? 'EXPENSE' })}
              className="max-md:order-first"
            >
              {t('categoriesPage.add')}
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label={t('categoriesPage.tabsLabel')}
          value={tab}
          onValueChange={(value) => void navigate({ search: { tab: value } })}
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
          className="max-w-full overflow-x-auto"
        />
        {kind && archivedCount > 0 ? (
          <label className="flex items-center gap-2 text-ink-muted">
            <Switch checked={showArchived} onCheckedChange={setShowArchived} />
            {t('categoriesPage.showArchived', { count: archivedCount })}
          </label>
        ) : null}
      </div>

      {kind ? (
        <ul className="columns-1 gap-4 sm:columns-2 xl:columns-3">
          {tops.map((top) => {
            const children = all
              .filter((child) => child.parentId === top.id && visible(child))
              .sort(byName);
            return (
              <li
                key={top.id}
                className={cx(
                  'mb-4 flex break-inside-avoid flex-col overflow-hidden rounded-md border border-line bg-surface-raised',
                  top.archived && 'opacity-60',
                )}
              >
                <div className="flex items-center gap-3 px-4 pt-4 pb-3">
                  <span
                    aria-hidden
                    className="flex size-9 shrink-0 items-center justify-center rounded-md bg-surface-sunken"
                  >
                    <span className={cx('size-3 rounded-full', categoryMark(top, all))} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-body-strong">{name(top)}</span>
                    <span className="text-caption text-ink-muted normal-case">
                      {top.archived
                        ? t('categoriesPage.archived')
                        : t('categoriesPage.subcategories', { count: children.length })}
                    </span>
                  </span>
                  <IconButton
                    size="sm"
                    label={t('categoriesPage.editNamed', { name: name(top) })}
                    onClick={() => setDraft({ category: top })}
                  >
                    <Pencil aria-hidden className="size-4" />
                  </IconButton>
                </div>
                <ul className="flex flex-col border-t border-line p-1">
                  {children.map((child) => (
                    <li key={child.id}>
                      <button
                        type="button"
                        onClick={() => setDraft({ category: child })}
                        aria-label={t('categoriesPage.editNamed', { name: name(child) })}
                        className={cx(
                          'group flex h-9 w-full items-center gap-2 rounded-sm px-3 text-left text-ink hover:bg-surface-sunken',
                          child.archived && 'opacity-60',
                          focusRing,
                        )}
                      >
                        <span className="flex-1 truncate">{name(child)}</span>
                        {child.archived ? (
                          <StatusPill>{t('categoriesPage.archived')}</StatusPill>
                        ) : null}
                        <Pencil
                          aria-hidden
                          className="size-3.5 text-ink-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                        />
                      </button>
                    </li>
                  ))}
                  <li>
                    <button
                      type="button"
                      onClick={() => setDraft({ kind: top.kind, parentId: top.id })}
                      className={cx(
                        'flex h-9 w-full items-center gap-2 rounded-sm px-3 text-left text-ink-muted hover:bg-surface-sunken hover:text-ink',
                        focusRing,
                      )}
                    >
                      <Plus aria-hidden className="size-4" />
                      {t('categoriesPage.addChild')}
                    </button>
                  </li>
                </ul>
              </li>
            );
          })}
        </ul>
      ) : (
        <Card flush>
          <div className="flex flex-col gap-1 px-4 pt-4 pb-3">
            <h2 className="text-heading">{t('categoriesPage.rulesTitle')}</h2>
            <p className="text-ink-muted">{t('categoriesPage.rulesBody')}</p>
          </div>
          {ruleList.length === 0 ? (
            <div className="border-t border-line p-4">
              <EmptyState
                title={t('categoriesPage.noRules')}
                body={t('categoriesPage.noRulesBody')}
                actions={
                  <Button size="sm" onClick={() => setRuleOpen(true)}>
                    {t('categoriesPage.addRule')}
                  </Button>
                }
              />
            </div>
          ) : (
            <ul className="flex flex-col divide-y divide-line border-t border-line">
              {ruleList.map((rule) => (
                <li key={rule.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="text-caption text-ink-muted uppercase">
                    {t('categoriesPage.contains')}
                  </span>
                  <code className="rounded-sm border border-line bg-surface-sunken px-2 py-0.5 text-body">
                    {rule.matchText}
                  </code>
                  <ArrowRight aria-hidden className="size-4 text-ink-muted" />
                  <span className="min-w-0 flex-1">
                    <CategoryChip category={byId.get(rule.categoryId)} categories={all} />
                  </span>
                  {rule.accountId ? (
                    <span className="text-caption text-ink-muted normal-case">
                      {accounts.data?.find((account) => account.id === rule.accountId)?.name}
                    </span>
                  ) : null}
                  <IconButton
                    size="sm"
                    label={t('categoriesPage.deleteRule', { text: rule.matchText })}
                    onClick={() => deleteRule.mutate(rule.id)}
                    className="hover:bg-danger-soft hover:text-danger"
                  >
                    <Trash2 aria-hidden className="size-4" />
                  </IconButton>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}

      {draft ? (
        <CategoryDialog
          open
          {...(draft.category ? { category: draft.category } : {})}
          initialKind={draft.kind ?? 'EXPENSE'}
          initialParentId={draft.parentId ?? ''}
          categories={all}
          onClose={() => setDraft(null)}
        />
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

function CategoryDialog({
  open,
  category,
  initialKind = 'EXPENSE',
  initialParentId = '',
  categories,
  onClose,
}: {
  open: boolean;
  category?: Category;
  /** Where a new category starts: the open tab, or the card's group for a subcategory. */
  initialKind?: CategoryKind;
  initialParentId?: string;
  categories: Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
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
