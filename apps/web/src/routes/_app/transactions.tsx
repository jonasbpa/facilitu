import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  transactionsInfiniteOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import type { Account, Category, Member, Transaction, TransactionQuery } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { ArrowLeftRight, Download, Lock, Plus, Search, Split, X } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { Amount, CategoryChip } from '../../components/money';
import { useCategoryName } from '../../lib/category-name';
import {
  Button,
  Card,
  Dialog,
  EmptyState,
  Loading,
  Notice,
  PageHeader,
  Select,
  SelectField,
  SelectGroup,
  SelectItem,
  TextField,
} from '../../components/ui';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { centsToInput, parseMoneyInput } from '../../lib/money-input';
import { monthRange, thisMonth } from '../../lib/months';

const searchSchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/)
    .optional(),
  /** A custom period (a card bill's cycle) replaces the month. */
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  accountId: z.string().optional(),
  categoryId: z.string().optional(),
  spentById: z.string().optional(),
  q: z.string().optional(),
  direction: z.enum(['in', 'out']).optional(),
  tag: z.string().optional(),
});
type Search = z.infer<typeof searchSchema>;

export const Route = createFileRoute('/_app/transactions')({
  validateSearch: searchSchema,
  component: TransactionsPage,
});

function useReferenceData() {
  const accounts = useQuery(accountsQueryOptions(apiClient));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const workspace = useQuery(workspaceQueryOptions(apiClient));
  return {
    accounts: accounts.data ?? [],
    categories: categories.data ?? [],
    members: workspace.data?.members ?? [],
  };
}

/** Categories as a two-level list for selects: parents, then their children indented. */
function CategoryOptions({ categories }: { categories: Category[] }) {
  const name = useCategoryName();
  const visible = categories.filter((category) => !category.archived);
  const tops = visible
    .filter((category) => !category.parentId)
    .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'));
  return (
    <>
      {tops.map((top) => (
        <SelectGroup key={top.id} label={name(top)}>
          <SelectItem value={top.id}>{name(top)}</SelectItem>
          {visible
            .filter((child) => child.parentId === top.id)
            .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
            .map((child) => (
              <SelectItem key={child.id} value={child.id}>
                {name(child)}
              </SelectItem>
            ))}
        </SelectGroup>
      ))}
    </>
  );
}

function TransactionsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const queryClient = useQueryClient();
  const { accounts, categories, members } = useReferenceData();
  const month = search.month ?? thisMonth();
  const period = search.from && search.to ? { from: search.from, to: search.to } : null;
  const query: Omit<TransactionQuery, 'cursor'> = {
    ...(period ?? monthRange(month)),
    accountId: search.accountId,
    categoryId: search.categoryId,
    spentById: search.spentById,
    q: search.q,
    direction: search.direction,
    tag: search.tag,
    limit: 50,
  };
  const { limit: _limit, ...exportQuery } = query;
  const list = useInfiniteQuery(transactionsInfiniteOptions(apiClient, query));
  const rows = useMemo(() => list.data?.pages.flatMap((page) => page.items) ?? [], [list.data]);
  const totals = list.data?.pages[0]?.totals;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [creating, setCreating] = useState(false);
  const [text, setText] = useState(search.q ?? '');
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  const setFilter = (patch: Partial<Search>) => {
    setSelected(new Set());
    void navigate({ search: (current) => ({ ...current, ...patch }) });
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
  const bulk = useMutation({
    mutationFn: (patch: Parameters<typeof apiClient.bulkUpdateTransactions>[0]['patch']) =>
      apiClient.bulkUpdateTransactions({ ids: [...selected], patch }),
    onSuccess: async () => {
      setSelected(new Set());
      await refresh();
    },
  });

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setFilter({ q: text.trim() || undefined });
  }

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <>
      <PageHeader
        title={t('transactions.title')}
        actions={
          <>
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setCreating(true)}
            >
              {t('transactions.add')}
            </Button>
            {(['csv', 'xlsx'] as const).map((format) => (
              <a
                key={format}
                href={apiClient.exportTransactionsUrl(exportQuery, format)}
                className={cx(
                  'inline-flex h-10 items-center gap-2 rounded-md border border-line-strong bg-surface-raised px-4 font-medium text-ink hover:bg-surface-sunken',
                  focusRing,
                )}
              >
                <Download aria-hidden className="size-4" />
                {t(format === 'csv' ? 'transactions.export' : 'transactions.exportXlsx')}
              </a>
            ))}
          </>
        }
      />

      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {period ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<X aria-hidden className="size-4" />}
              onClick={() => setFilter({ from: undefined, to: undefined })}
            >
              {t('transactions.filters.period', {
                from: formatDate(period.from, 'list'),
                to: formatDate(period.to, 'list'),
              })}
            </Button>
          ) : (
            <input
              type="month"
              aria-label={t('transactions.filters.month')}
              value={month}
              onChange={(event) => setFilter({ month: event.target.value || undefined })}
              className={cx(
                'h-9 rounded-sm border border-line-strong bg-surface-raised px-2',
                focusRing,
              )}
            />
          )}
          <Select
            size="sm"
            label={t('transactions.filters.account')}
            value={search.accountId ?? ''}
            onValueChange={(value) => setFilter({ accountId: value || undefined })}
          >
            <SelectItem value="">{t('transactions.filters.allAccounts')}</SelectItem>
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {account.name}
              </SelectItem>
            ))}
          </Select>
          <Select
            size="sm"
            label={t('transactions.filters.category')}
            value={search.categoryId ?? ''}
            onValueChange={(value) => setFilter({ categoryId: value || undefined })}
          >
            <SelectItem value="">{t('transactions.filters.allCategories')}</SelectItem>
            <SelectItem value="none">{t('transactions.uncategorized')}</SelectItem>
            <CategoryOptions categories={categories} />
          </Select>
          {members.length > 1 ? (
            <Select
              size="sm"
              label={t('transactions.filters.person')}
              value={search.spentById ?? ''}
              onValueChange={(value) => setFilter({ spentById: value || undefined })}
            >
              <SelectItem value="">{t('transactions.filters.everyone')}</SelectItem>
              {members.map((member) => (
                <SelectItem key={member.userId} value={member.userId}>
                  {member.name}
                </SelectItem>
              ))}
            </Select>
          ) : null}
          <Select
            size="sm"
            label={t('transactions.filters.direction')}
            value={search.direction ?? ''}
            onValueChange={(value) =>
              setFilter({ direction: (value || undefined) as Search['direction'] })
            }
          >
            <SelectItem value="">{t('transactions.filters.bothDirections')}</SelectItem>
            <SelectItem value="out">{t('transactions.filters.out')}</SelectItem>
            <SelectItem value="in">{t('transactions.filters.in')}</SelectItem>
          </Select>
        </div>
        <form onSubmit={submitSearch} className="flex gap-2" role="search">
          <input
            type="search"
            aria-label={t('transactions.filters.search')}
            placeholder={t('transactions.filters.search')}
            value={text}
            onChange={(event) => setText(event.target.value)}
            className={cx(
              'h-9 min-w-0 flex-1 rounded-sm border border-line-strong bg-surface-raised px-3 placeholder:text-ink-muted',
              focusRing,
            )}
          />
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            icon={<Search aria-hidden className="size-4" />}
          >
            {t('transactions.filters.searchSubmit')}
          </Button>
        </form>
        {totals ? (
          <dl className="flex flex-wrap gap-x-6 gap-y-1">
            <div className="flex items-center gap-2">
              <dt className="text-caption text-ink-muted uppercase">
                {t('transactions.totals.in')}
              </dt>
              <dd>
                <Amount cents={totals.inCents} signed />
              </dd>
            </div>
            <div className="flex items-center gap-2">
              <dt className="text-caption text-ink-muted uppercase">
                {t('transactions.totals.out')}
              </dt>
              <dd>
                <Amount cents={totals.outCents} signed />
              </dd>
            </div>
            <div className="flex items-center gap-2">
              <dt className="text-caption text-ink-muted uppercase">
                {t('transactions.totals.count')}
              </dt>
              <dd className="tabular-nums">{totals.count}</dd>
            </div>
          </dl>
        ) : null}
      </Card>

      {selected.size > 0 ? (
        <Card className="flex flex-wrap items-center gap-2">
          <span className="text-body-strong">
            {t('transactions.bulk.selected', { count: selected.size })}
          </span>
          <Select
            size="sm"
            label={t('transactions.bulk.setCategory')}
            value=""
            onValueChange={(value) => {
              if (value) bulk.mutate({ categoryId: value });
            }}
          >
            <SelectItem value="">{t('transactions.bulk.setCategory')}</SelectItem>
            <CategoryOptions categories={categories} />
          </Select>
          <Button
            variant="secondary"
            size="sm"
            loading={bulk.isPending}
            onClick={() => bulk.mutate({ ignored: true })}
          >
            {t('transactions.bulk.ignore')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSelected(new Set())}>
            {t('transactions.bulk.clear')}
          </Button>
          {bulk.isError ? <Notice tone="danger">{errorMessage(t, bulk.error)}</Notice> : null}
        </Card>
      ) : null}

      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Notice tone="danger">{errorMessage(t, list.error)}</Notice>
      ) : rows.length === 0 ? (
        <EmptyState title={t('transactions.emptyTitle')} body={t('transactions.emptyBody')} />
      ) : (
        <Card className="p-0">
          <ul className="flex flex-col divide-y divide-line">
            {rows.map((row) => (
              <TransactionRow
                key={row.id}
                row={row}
                account={accountById.get(row.accountId)}
                categories={categories}
                members={members}
                selected={selected.has(row.id)}
                onToggle={() => toggle(row.id)}
                onOpen={() => setEditing(row)}
              />
            ))}
          </ul>
        </Card>
      )}
      {list.hasNextPage ? (
        <Button
          variant="secondary"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
          className="self-center"
        >
          {t('common.loadMore')}
        </Button>
      ) : null}

      {editing ? (
        <EditTransactionDialog
          row={editing}
          account={accountById.get(editing.accountId)}
          categories={categories}
          members={members}
          onClose={() => setEditing(null)}
        />
      ) : null}
      <NewTransactionDialog
        open={creating}
        accounts={accounts.filter((account) => account.source !== 'PROVIDER' && !account.archived)}
        onClose={() => setCreating(false)}
      />
    </>
  );
}

function TransactionRow({
  row,
  account,
  categories,
  members,
  selected,
  onToggle,
  onOpen,
}: {
  row: Transaction;
  account: Account | undefined;
  categories: Category[];
  members: Member[];
  selected: boolean;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const spentBy = members.find((member) => member.userId === row.spentById);
  return (
    <li className={cx('flex items-center gap-3 px-4 py-3', selected && 'bg-brand-soft')}>
      <input
        type="checkbox"
        checked={selected}
        onChange={onToggle}
        aria-label={t('transactions.select', { description: row.description })}
        className={cx('size-4 shrink-0 accent-brand', focusRing)}
      />
      <span className="w-14 shrink-0 text-caption text-ink-muted uppercase">
        {formatDate(row.date, 'list')}
      </span>
      <button
        type="button"
        onClick={onOpen}
        className={cx('flex min-w-0 flex-1 flex-col items-start rounded-sm text-left', focusRing)}
      >
        <span className="flex w-full items-center gap-1.5 truncate text-body-strong">
          {row.description}
          {row.totalInstallments ? (
            <span className="text-caption text-ink-muted">
              {row.installmentNumber}/{row.totalInstallments}
            </span>
          ) : null}
        </span>
        <span className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
          <CategoryChip
            category={categories.find((category) => category.id === row.categoryId)}
            categories={categories}
          />
          <span className="flex items-center gap-1 text-caption text-ink-muted normal-case">
            {account?.visibility === 'PRIVATE' ? <Lock aria-hidden className="size-3" /> : null}
            {account?.name}
            {spentBy && members.length > 1 ? ` · ${spentBy.name}` : ''}
          </span>
          {row.transferPairId ? (
            <span className="flex items-center gap-1 text-caption text-ink-muted normal-case">
              <ArrowLeftRight aria-hidden className="size-3" />
              {t('transactions.transfer')}
            </span>
          ) : null}
          {row.status === 'PENDING' ? (
            <span className="text-caption text-warning uppercase">{t('transactions.pending')}</span>
          ) : null}
        </span>
      </button>
      <Amount
        cents={row.amountCents}
        signed
        className={row.ignored ? 'line-through opacity-60' : ''}
      />
    </li>
  );
}

function EditTransactionDialog({
  row,
  account,
  categories,
  members,
  onClose,
}: {
  row: Transaction;
  account: Account | undefined;
  categories: Category[];
  members: Member[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [description, setDescription] = useState(row.description);
  const [categoryId, setCategoryId] = useState(row.categoryId ?? '');
  const [notes, setNotes] = useState(row.notes ?? '');
  const [tags, setTags] = useState(row.tags.join(', '));
  const [ignored, setIgnored] = useState(row.ignored);
  const [taxDeductible, setTaxDeductible] = useState(row.taxDeductible);
  const [spentById, setSpentById] = useState(row.spentById ?? '');
  const [splitting, setSplitting] = useState(false);
  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      apiClient.updateTransaction(row.id, {
        description,
        categoryId: categoryId || null,
        notes: notes || null,
        tags: tags
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean),
        ignored,
        taxDeductible,
        spentById: spentById || null,
      }),
    onSuccess: done,
  });
  const unlink = useMutation({
    mutationFn: () => apiClient.unlinkTransfer(row.id),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteTransaction(row.id),
    onSuccess: done,
  });
  const unsplit = useMutation({
    mutationFn: () => apiClient.unsplitTransaction(row.parentId ?? row.id),
    onSuccess: done,
  });
  const error = save.error ?? unlink.error ?? remove.error ?? unsplit.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  if (splitting) {
    return <SplitDialog row={row} categories={categories} onClose={onClose} />;
  }

  return (
    <Dialog open title={t('transactions.editTitle')} onClose={onClose}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-ink-muted">
          {formatDate(row.date, 'sentence')} · {account?.name}
        </span>
        <Amount cents={row.amountCents} signed />
      </div>
      {row.descriptionRaw !== row.description ? (
        <p className="text-caption text-ink-muted normal-case">{row.descriptionRaw}</p>
      ) : null}
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('transactions.fields.description')}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
        <SelectField
          label={t('transactions.fields.category')}
          hint={t('transactions.rememberHint')}
          value={categoryId}
          onValueChange={(value) => setCategoryId(value)}
        >
          <SelectItem value="">{t('transactions.uncategorized')}</SelectItem>
          <CategoryOptions categories={categories} />
        </SelectField>
        {members.length > 1 ? (
          <SelectField
            label={t('transactions.fields.spentBy')}
            value={spentById}
            onValueChange={(value) => setSpentById(value)}
          >
            <SelectItem value="">{t('transactions.accountOwner')}</SelectItem>
            {members.map((member) => (
              <SelectItem key={member.userId} value={member.userId}>
                {member.name}
              </SelectItem>
            ))}
          </SelectField>
        ) : null}
        <TextField
          label={t('transactions.fields.tags')}
          hint={t('transactions.tagsHint')}
          value={tags}
          onChange={(event) => setTags(event.target.value)}
        />
        <TextField
          label={t('transactions.fields.notes')}
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={ignored}
            onChange={(event) => setIgnored(event.target.checked)}
            className={cx('size-4 accent-brand', focusRing)}
          />
          {t('transactions.fields.ignored')}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={taxDeductible}
            onChange={(event) => setTaxDeductible(event.target.checked)}
            className={cx('size-4 accent-brand', focusRing)}
          />
          {t('transactions.fields.taxDeductible')}
        </label>
        {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
        <div className="flex flex-wrap gap-2">
          {!row.parentId && !row.isSplit ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<Split aria-hidden className="size-4" />}
              onClick={() => setSplitting(true)}
            >
              {t('transactions.split')}
            </Button>
          ) : null}
          {row.parentId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={unsplit.isPending}
              onClick={() => unsplit.mutate()}
            >
              {t('transactions.unsplit')}
            </Button>
          ) : null}
          {row.transferPairId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={unlink.isPending}
              onClick={() => unlink.mutate()}
            >
              {t('transactions.unlinkTransfer')}
            </Button>
          ) : null}
          {row.source !== 'PROVIDER' && !row.parentId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={remove.isPending}
              onClick={() => remove.mutate()}
            >
              {t('common.delete')}
            </Button>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={save.isPending}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function SplitDialog({
  row,
  categories,
  onClose,
}: {
  row: Transaction;
  categories: Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const half = Math.trunc(row.amountCents / 2);
  const [parts, setParts] = useState([
    { amount: centsToInput(row.amountCents - half), categoryId: row.categoryId ?? '' },
    { amount: centsToInput(half), categoryId: '' },
  ]);
  const cents = parts.map((part) => parseMoneyInput(part.amount));
  const sum = cents.reduce<number>((total, value) => total + (value ?? 0), 0);
  const remaining = row.amountCents - sum;
  const split = useMutation({
    mutationFn: () =>
      apiClient.splitTransaction(row.id, {
        parts: parts.map((part, index) => ({
          amountCents: cents[index] ?? 0,
          categoryId: part.categoryId || null,
        })),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      onClose();
    },
  });
  const update = (index: number, patch: Partial<(typeof parts)[number]>) =>
    setParts((current) => current.map((part, i) => (i === index ? { ...part, ...patch } : part)));

  return (
    <Dialog open title={t('transactions.splitTitle')} onClose={onClose}>
      <p className="text-ink-muted">
        {t('transactions.splitBody')} <Amount cents={row.amountCents} signed />
      </p>
      {parts.map((part, index) => (
        <div key={index} className="grid grid-cols-[8rem_1fr] gap-2">
          <TextField
            label={t('transactions.fields.amount')}
            inputMode="decimal"
            value={part.amount}
            onChange={(event) => update(index, { amount: event.target.value })}
          />
          <SelectField
            label={t('transactions.fields.category')}
            value={part.categoryId}
            onValueChange={(value) => update(index, { categoryId: value })}
          >
            <SelectItem value="">{t('transactions.uncategorized')}</SelectItem>
            <CategoryOptions categories={categories} />
          </SelectField>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        icon={<Plus aria-hidden className="size-4" />}
        onClick={() => setParts((current) => [...current, { amount: '0,00', categoryId: '' }])}
      >
        {t('transactions.addPart')}
      </Button>
      <p className={remaining === 0 ? 'text-ink-muted' : 'text-warning'}>
        {t('transactions.remaining')} <Amount cents={remaining} />
      </p>
      {split.isError ? <Notice tone="danger">{errorMessage(t, split.error)}</Notice> : null}
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          loading={split.isPending}
          disabled={remaining !== 0 || cents.some((value) => value === null)}
          onClick={() => split.mutate()}
        >
          {t('transactions.splitSubmit')}
        </Button>
      </div>
    </Dialog>
  );
}

function NewTransactionDialog({
  open,
  accounts,
  onClose,
}: {
  open: boolean;
  accounts: Account[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [accountId, setAccountId] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [direction, setDirection] = useState<'out' | 'in'>('out');
  const cents = parseMoneyInput(amount);
  const create = useMutation({
    mutationFn: () =>
      apiClient.createTransaction({
        accountId: accountId || (accounts[0]?.id ?? ''),
        date,
        description,
        amountCents: direction === 'out' ? -Math.abs(cents ?? 0) : Math.abs(cents ?? 0),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      setDescription('');
      setAmount('');
      onClose();
    },
  });

  function submit(event: FormEvent) {
    event.preventDefault();
    create.mutate();
  }

  return (
    <Dialog open={open} title={t('transactions.addTitle')} onClose={onClose}>
      {accounts.length === 0 ? (
        <Notice tone="warning">{t('transactions.needsManualAccount')}</Notice>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <SelectField
            label={t('transactions.fields.account')}
            value={accountId || (accounts[0]?.id ?? '')}
            onValueChange={(value) => setAccountId(value)}
          >
            {accounts.map((account) => (
              <SelectItem key={account.id} value={account.id}>
                {account.name}
              </SelectItem>
            ))}
          </SelectField>
          <TextField
            label={t('transactions.fields.date')}
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
          />
          <TextField
            label={t('transactions.fields.description')}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <div className="grid grid-cols-2 gap-3">
            <SelectField
              label={t('transactions.filters.direction')}
              value={direction}
              onValueChange={(value) => setDirection(value as 'out' | 'in')}
            >
              <SelectItem value="out">{t('transactions.filters.out')}</SelectItem>
              <SelectItem value="in">{t('transactions.filters.in')}</SelectItem>
            </SelectField>
            <TextField
              label={t('transactions.fields.amount')}
              inputMode="decimal"
              value={amount}
              error={amount && cents === null ? t('errors:validation.INVALID') : undefined}
              onChange={(event) => setAmount(event.target.value)}
            />
          </div>
          {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              loading={create.isPending}
              disabled={!cents || !description.trim()}
            >
              {t('transactions.addSubmit')}
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
