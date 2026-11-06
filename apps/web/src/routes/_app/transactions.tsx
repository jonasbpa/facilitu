import {
  accountsQueryOptions,
  categoriesQueryOptions,
  queryKeys,
  transactionsInfiniteOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import type { Account, Category, Member, Transaction, TransactionQuery } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import * as Popover from '@radix-ui/react-popover';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  ChevronDown,
  Download,
  EyeOff,
  FilterX,
  Lock,
  type LucideIcon,
  Plus,
  Scale,
  Split,
  Tag,
  X,
} from 'lucide-react';
import { type FormEvent, type MouseEvent, type ReactNode, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { CategoryOptions } from '../../components/category-options';
import { Amount, CategoryChip } from '../../components/money';
import {
  Button,
  Card,
  Checkbox,
  CheckboxField,
  DateField,
  Dialog,
  EmptyState,
  Loading,
  MonthPicker,
  Notice,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Select,
  SelectField,
  SelectItem,
  TextField,
} from '../../components/ui';
import { buttonClass } from '../../lib/controls';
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

/** "Sexta, 6 de novembro": the day heading of the statement. */
function dayHeading(date: string): string {
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/-feira$/, '');
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${formatDate(date, 'sentence')}`;
}

interface DayGroup {
  date: string;
  /** Net of the day, ignored rows left out like in the totals. */
  netCents: number;
  rows: { row: Transaction; index: number }[];
}

function groupByDay(rows: Transaction[]): DayGroup[] {
  const groups: DayGroup[] = [];
  rows.forEach((row, index) => {
    let group = groups.at(-1);
    if (!group || group.date !== row.date) {
      group = { date: row.date, netCents: 0, rows: [] };
      groups.push(group);
    }
    group.rows.push({ row, index });
    if (!row.ignored) group.netCents += row.amountCents;
  });
  return groups;
}

/** Statement grid: checkbox, description, category, account, amount (columns from md up). */
const rowGrid =
  'grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 md:grid-cols-[auto_minmax(0,1fr)_11rem_10rem_8.5rem]';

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
  const groups = useMemo(() => groupByDay(rows), [rows]);
  const totals = list.data?.pages[0]?.totals;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const anchor = useRef<number | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [creating, setCreating] = useState(false);
  const [text, setText] = useState(search.q ?? '');
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const filtered = Boolean(
    search.accountId || search.categoryId || search.spentById || search.q || search.direction,
  );

  const setFilter = (patch: Partial<Search>) => {
    setSelected(new Set());
    anchor.current = null;
    void navigate({ search: (current) => ({ ...current, ...patch }) });
  };
  const clearFilters = () => {
    setText('');
    setFilter({
      accountId: undefined,
      categoryId: undefined,
      spentById: undefined,
      q: undefined,
      direction: undefined,
      tag: undefined,
    });
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
  const bulk = useMutation({
    mutationFn: (patch: Parameters<typeof apiClient.bulkUpdateTransactions>[0]['patch']) =>
      apiClient.bulkUpdateTransactions({ ids: [...selected], patch }),
    onSuccess: async () => {
      setSelected(new Set());
      anchor.current = null;
      await refresh();
    },
  });

  function submitSearch(event: FormEvent) {
    event.preventDefault();
    setFilter({ q: text.trim() || undefined });
  }

  /** Click toggles one row; Shift+click sets every row between it and the last one clicked. */
  const select = (index: number, event: MouseEvent) => {
    event.preventDefault();
    const row = rows[index];
    if (!row) return;
    setSelected((current) => {
      const next = new Set(current);
      const on = !current.has(row.id);
      const from = event.shiftKey && anchor.current !== null ? anchor.current : index;
      const [low, high] = from < index ? [from, index] : [index, from];
      for (const item of rows.slice(low, high + 1)) {
        if (on) next.add(item.id);
        else next.delete(item.id);
      }
      return next;
    });
    anchor.current = index;
  };
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.id));
  const toggleAll = () => {
    anchor.current = null;
    setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.id)));
  };

  return (
    <>
      <PageHeader
        title={t('transactions.title')}
        actions={
          <>
            <ExportMenu
              csv={apiClient.exportTransactionsUrl(exportQuery, 'csv')}
              xlsx={apiClient.exportTransactionsUrl(exportQuery, 'xlsx')}
            />
            <Button
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => setCreating(true)}
            >
              {t('transactions.add')}
            </Button>
          </>
        }
      />

      {totals ? (
        <dl className="grid gap-3 sm:grid-cols-3">
          <StatTile
            icon={ArrowDownLeft}
            tone="positive"
            label={t('transactions.totals.in')}
            value={<Amount cents={totals.inCents} signed size="heading" />}
          />
          <StatTile
            icon={ArrowUpRight}
            tone="neutral"
            label={t('transactions.totals.out')}
            value={<Amount cents={totals.outCents} signed size="heading" />}
          />
          <StatTile
            icon={Scale}
            tone="brand"
            label={t('transactions.totals.net')}
            value={<Amount cents={totals.inCents + totals.outCents} signed size="heading" />}
            detail={t('transactions.totals.count', { count: totals.count })}
          />
        </dl>
      ) : null}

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
            <MonthPicker
              label={t('transactions.filters.month')}
              value={month}
              onValueChange={(value) => setFilter({ month: value })}
            />
          )}
          <SegmentedControl
            label={t('transactions.filters.direction')}
            value={search.direction ?? 'all'}
            onValueChange={(value) => setFilter({ direction: value === 'all' ? undefined : value })}
            options={[
              { value: 'all', label: t('transactions.filters.allDirections') },
              { value: 'out', label: t('transactions.filters.out') },
              { value: 'in', label: t('transactions.filters.in') },
            ]}
          />
          <form
            onSubmit={submitSearch}
            role="search"
            className="flex min-w-56 flex-1 basis-64 items-center"
          >
            <SearchInput
              label={t('transactions.filters.search')}
              value={text}
              onValueChange={(value) => {
                setText(value);
                if (!value && search.q) setFilter({ q: undefined });
              }}
              className="w-full"
            />
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            label={t('transactions.filters.account')}
            value={search.accountId ?? ''}
            onValueChange={(value) => setFilter({ accountId: value || undefined })}
            className="w-full sm:w-48"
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
            className="w-full sm:w-52"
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
              className="w-full sm:w-44"
            >
              <SelectItem value="">{t('transactions.filters.everyone')}</SelectItem>
              {members.map((member) => (
                <SelectItem key={member.userId} value={member.userId}>
                  {member.name}
                </SelectItem>
              ))}
            </Select>
          ) : null}
          {filtered ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<FilterX aria-hidden className="size-4" />}
              onClick={clearFilters}
            >
              {t('transactions.filters.clear')}
            </Button>
          ) : null}
        </div>
      </Card>

      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <Notice tone="danger">{errorMessage(t, list.error)}</Notice>
      ) : rows.length === 0 ? (
        <EmptyState title={t('transactions.emptyTitle')} body={t('transactions.emptyBody')} />
      ) : (
        <Card flush>
          <div
            className={cx(
              rowGrid,
              'border-b border-line bg-surface-sunken px-4 py-2 text-caption text-ink-muted uppercase',
            )}
          >
            <Checkbox
              label={t('transactions.selectAll')}
              checked={allSelected ? true : selected.size > 0 ? 'indeterminate' : false}
              onCheckedChange={toggleAll}
            />
            <span>{t('transactions.columns.description')}</span>
            <span className="hidden md:block">{t('transactions.columns.category')}</span>
            <span className="hidden md:block">{t('transactions.columns.account')}</span>
            <span className="text-right">{t('transactions.columns.amount')}</span>
          </div>
          {groups.map((group) => (
            <section key={group.date} aria-label={dayHeading(group.date)}>
              <h2 className="flex items-center justify-between gap-3 border-b border-line bg-surface px-4 py-2">
                <span className="text-caption text-ink-muted uppercase">
                  {dayHeading(group.date)}
                </span>
                <Amount cents={group.netCents} signed size="caption" />
              </h2>
              <ul className="divide-y divide-line">
                {group.rows.map(({ row, index }) => (
                  <TransactionRow
                    key={row.id}
                    row={row}
                    account={accountById.get(row.accountId)}
                    categories={categories}
                    members={members}
                    selected={selected.has(row.id)}
                    onSelect={(event) => select(index, event)}
                    onOpen={() => setEditing(row)}
                  />
                ))}
              </ul>
            </section>
          ))}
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

      {selected.size > 0 ? (
        <div
          role="region"
          aria-label={t('transactions.bulk.label')}
          className="sticky bottom-4 z-20 mx-auto flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface-raised p-2 pl-4 shadow-lg"
        >
          <span className="mr-auto text-body-strong">
            {t('transactions.bulk.selected', { count: selected.size })}
          </span>
          <Select
            size="sm"
            label={t('transactions.bulk.setCategory')}
            placeholder={t('transactions.bulk.setCategory')}
            value=""
            onValueChange={(value) => {
              if (value) bulk.mutate({ categoryId: value });
            }}
            className="w-52"
          >
            <CategoryOptions categories={categories} />
          </Select>
          <Button
            variant="secondary"
            size="sm"
            loading={bulk.isPending}
            icon={<EyeOff aria-hidden className="size-4" />}
            onClick={() => bulk.mutate({ ignored: true })}
          >
            {t('transactions.bulk.ignore')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setSelected(new Set());
              anchor.current = null;
            }}
          >
            {t('transactions.bulk.clear')}
          </Button>
          {bulk.isError ? (
            <div className="w-full">
              <Notice tone="danger">{errorMessage(t, bulk.error)}</Notice>
            </div>
          ) : null}
        </div>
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

const tileTones = {
  positive: 'bg-positive-soft text-positive',
  neutral: 'bg-surface-sunken text-ink',
  brand: 'bg-brand-soft text-brand',
} as const;

function StatTile({
  icon: Icon,
  tone,
  label,
  value,
  detail,
}: {
  icon: LucideIcon;
  tone: keyof typeof tileTones;
  label: string;
  value: ReactNode;
  detail?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-md border border-line bg-surface-raised p-4">
      <span
        aria-hidden
        className={cx(
          'flex size-10 shrink-0 items-center justify-center rounded-full',
          tileTones[tone],
        )}
      >
        <Icon className="size-5" strokeWidth={1.75} />
      </span>
      <div className="flex min-w-0 flex-col">
        <dt className="text-body-strong text-ink-muted">{label}</dt>
        <dd className="flex flex-wrap items-baseline gap-x-2">
          {value}
          {detail ? (
            <span className="text-caption text-ink-muted normal-case">{detail}</span>
          ) : null}
        </dd>
      </div>
    </div>
  );
}

function ExportMenu({ csv, xlsx }: { csv: string; xlsx: string }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const item = cx(
    'flex h-9 items-center gap-2 rounded-sm px-2 text-body text-ink hover:bg-surface-sunken',
    focusRing,
  );
  return (
    <Popover.Root>
      <Popover.Trigger className={buttonClass('secondary', 'md', 'group')}>
        <Download aria-hidden className="size-4" />
        {t('transactions.exportMenu')}
        <ChevronDown
          aria-hidden
          className="size-4 text-ink-muted transition-transform group-data-[state=open]:rotate-180"
        />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={4}
          className="z-50 flex w-44 flex-col rounded-md border border-line bg-surface-raised p-1 shadow-lg"
        >
          <a href={csv} className={item}>
            {t('transactions.export')}
          </a>
          <a href={xlsx} className={item}>
            {t('transactions.exportXlsx')}
          </a>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function TransactionRow({
  row,
  account,
  categories,
  members,
  selected,
  onSelect,
  onOpen,
}: {
  row: Transaction;
  account: Account | undefined;
  categories: Category[];
  members: Member[];
  selected: boolean;
  onSelect: (event: MouseEvent) => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const spentBy = members.find((member) => member.userId === row.spentById);
  const category = categories.find((item) => item.id === row.categoryId);
  return (
    <li
      className={cx(
        rowGrid,
        'group relative px-4 py-3 transition-colors',
        selected ? 'bg-brand-soft' : 'hover:bg-surface-sunken',
        row.ignored && 'opacity-60',
      )}
    >
      <Checkbox
        label={t('transactions.select', { description: row.description })}
        checked={selected}
        onCheckedChange={() => undefined}
        onClick={onSelect}
        className="relative z-10"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <button
          type="button"
          onClick={onOpen}
          className={cx(
            'min-w-0 truncate rounded-sm text-left text-body-strong text-ink',
            'after:absolute after:inset-0 after:content-[""]',
            focusRing,
          )}
        >
          {row.description}
        </button>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-ink-muted normal-case">
          <span className="md:hidden">
            <CategoryChip category={category} categories={categories} />
          </span>
          <span className="flex items-center gap-1 md:hidden">
            {account?.visibility === 'PRIVATE' ? <Lock aria-hidden className="size-3" /> : null}
            {account?.name}
          </span>
          {row.totalInstallments ? (
            <span className="tabular-nums">
              {row.installmentNumber}/{row.totalInstallments}
            </span>
          ) : null}
          {spentBy && members.length > 1 ? <span>{spentBy.name}</span> : null}
          {row.tags.map((tag) => (
            <span key={tag} className="inline-flex items-center gap-0.5">
              <Tag aria-hidden className="size-3" />
              {tag}
            </span>
          ))}
          {row.transferPairId ? (
            <span className="inline-flex items-center gap-1">
              <ArrowLeftRight aria-hidden className="size-3" />
              {t('transactions.transfer')}
            </span>
          ) : null}
          {row.status === 'PENDING' ? (
            <span className="rounded-full bg-warning-soft px-2 text-warning uppercase">
              {t('transactions.pending')}
            </span>
          ) : null}
          {row.ignored ? <span>{t('transactions.ignored')}</span> : null}
        </span>
      </div>
      <span className="hidden min-w-0 md:block">
        <CategoryChip category={category} categories={categories} />
      </span>
      <span className="hidden min-w-0 items-center gap-1 truncate text-caption text-ink-muted normal-case md:flex">
        {account?.visibility === 'PRIVATE' ? (
          <Lock aria-hidden className="size-3 shrink-0" />
        ) : null}
        <span className="truncate">{account?.name}</span>
      </span>
      <Amount
        cents={row.amountCents}
        signed
        className={cx('text-right', row.ignored && 'line-through')}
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
        <div className="flex flex-col gap-3">
          <CheckboxField
            label={t('transactions.fields.ignored')}
            checked={ignored}
            onCheckedChange={setIgnored}
          />
          <CheckboxField
            label={t('transactions.fields.taxDeductible')}
            checked={taxDeductible}
            onCheckedChange={setTaxDeductible}
          />
        </div>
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
          <DateField label={t('transactions.fields.date')} value={date} onValueChange={setDate} />
          <TextField
            label={t('transactions.fields.description')}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
          <div className="grid grid-cols-2 items-end gap-3">
            <SegmentedControl
              size="md"
              label={t('transactions.filters.direction')}
              value={direction}
              onValueChange={setDirection}
              options={[
                { value: 'out', label: t('transactions.filters.out') },
                { value: 'in', label: t('transactions.filters.in') },
              ]}
              className="w-full [&>button]:flex-1 [&>button]:justify-center"
            />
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
