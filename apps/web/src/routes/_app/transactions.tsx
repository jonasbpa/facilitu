import {
  accountsQueryOptions,
  categoriesQueryOptions,
  meQueryOptions,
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
  Plus,
  Scale,
  SlidersHorizontal,
  Split,
  Tag,
} from 'lucide-react';
import { type FormEvent, type MouseEvent, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { CategoryOptions } from '../../components/category-options';
import { Amount, CategoryChip } from '../../components/money';
import { StatTile, StatTiles } from '../../components/stat-tile';
import {
  Button,
  Card,
  Checkbox,
  CheckboxField,
  DateField,
  Dialog,
  EmptyState,
  IconButton,
  Loading,
  MoneyField,
  PeriodPicker,
  MultiSelect,
  Notice,
  PageHeader,
  SearchInput,
  SegmentedControl,
  Select,
  SelectField,
  SelectItem,
  TextField,
} from '../../components/ui';
import { useCategoryMultiOptions } from '../../lib/category-tree';
import { buttonClass } from '../../lib/controls';
import { cx, focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';
import { periodSearchSchema } from '../../lib/period-search';
import { useIsPhone } from '../../lib/use-phone';
import {
  categoryFitsAmount,
  categoryKindsFor,
  periodFromSearch,
  periodRange,
  periodToSearch,
  thisMonth,
} from '@facilitu/domain';

const searchSchema = z.object({
  /** A month (the default), a year, or any span of days such as a card bill's cycle. */
  ...periodSearchSchema,
  /** One id or several joined by commas, as the API takes them. */
  accountId: z.string().optional(),
  categoryId: z.string().optional(),
  spentById: z.string().optional(),
  q: z.string().optional(),
  direction: z.enum(['in', 'out']).optional(),
  tag: z.string().optional(),
});
type Search = z.infer<typeof searchSchema>;

const splitList = (value: string | undefined) => value?.split(',').filter(Boolean) ?? [];
const joinList = (values: readonly string[]) => (values.length > 0 ? values.join(',') : undefined);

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
  const period = periodFromSearch(search, thisMonth());
  const query: Omit<TransactionQuery, 'cursor'> = {
    ...periodRange(period),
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
  const phone = useIsPhone();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const accountById = new Map(accounts.map((account) => [account.id, account]));
  const accountIds = splitList(search.accountId);
  const categoryIds = splitList(search.categoryId);
  const categoryOptions = useCategoryMultiOptions(categories);
  const filtered = Boolean(
    search.accountId ||
    search.categoryId ||
    search.spentById ||
    search.q ||
    search.direction ||
    search.tag,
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
          // Phones get the export icon by the search and a floating add button, as the app.
          phone ? undefined : (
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
          )
        }
      />

      {totals ? (
        <StatTiles compact>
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
            detail={t('transactions.totals.entries', { count: totals.count })}
          />
        </StatTiles>
      ) : null}

      {/* Phones: the filters come first and sit on the page, as in the Android app. */}
      <Card className="flex flex-col gap-3 max-md:-order-1 max-md:border-0 max-md:bg-transparent max-md:p-0">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodPicker
            label={t('picker.period')}
            value={period}
            onValueChange={(value) => setFilter(periodToSearch(value))}
          />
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
            className={cx('flex flex-1 items-center', phone ? 'min-w-0' : 'min-w-56 basis-64')}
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
          {phone ? (
            <>
              <IconButton
                label={t('mobile.filters')}
                aria-expanded={filtersOpen}
                aria-controls="transaction-filters"
                onClick={() => setFiltersOpen((open) => !open)}
                className={cx('relative', filtersOpen && 'bg-surface-sunken text-ink')}
              >
                <SlidersHorizontal aria-hidden className="size-5" strokeWidth={1.75} />
                {filtered ? (
                  <span
                    aria-hidden
                    className="absolute top-2 right-2 size-2 rounded-full bg-brand"
                  />
                ) : null}
              </IconButton>
              <ExportMenu
                compact
                csv={apiClient.exportTransactionsUrl(exportQuery, 'csv')}
                xlsx={apiClient.exportTransactionsUrl(exportQuery, 'xlsx')}
              />
            </>
          ) : null}
        </div>
        <div
          id="transaction-filters"
          hidden={phone && !filtersOpen}
          className="flex flex-wrap items-center gap-2"
        >
          <MultiSelect
            size="sm"
            label={t('transactions.filters.account')}
            allLabel={t('transactions.filters.allAccounts')}
            values={accountIds}
            onValuesChange={(values) => setFilter({ accountId: joinList(values) })}
            options={accounts.map((account) => ({ value: account.id, label: account.name }))}
            className="w-full sm:w-48"
          />
          <MultiSelect
            size="sm"
            label={t('transactions.filters.category')}
            allLabel={t('transactions.filters.allCategories')}
            values={categoryIds}
            onValuesChange={(values) => setFilter({ categoryId: joinList(values) })}
            options={[
              {
                value: 'none',
                label: t('transactions.uncategorized'),
                mark: 'border border-line-strong',
              },
              ...categoryOptions,
            ]}
            className="w-full sm:w-52"
          />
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

      {phone && selected.size === 0 ? (
        <Button
          icon={<Plus aria-hidden className="size-4" />}
          onClick={() => setCreating(true)}
          className="fixed right-4 bottom-[calc(4rem+env(safe-area-inset-bottom)+1rem)] z-20 h-12 rounded-full px-5 shadow-lg"
        >
          {t('transactions.add')}
        </Button>
      ) : null}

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
          className="sticky bottom-4 z-20 mx-auto max-md:bottom-[calc(4rem+env(safe-area-inset-bottom)+1rem)] flex w-full max-w-3xl flex-wrap items-center gap-2 rounded-lg border border-line-strong bg-surface-raised p-2 pl-4 shadow-lg"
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

      {editing || creating ? (
        <TransactionDialog
          key={editing?.id ?? 'new'}
          row={editing ?? undefined}
          accounts={accounts}
          categories={categories}
          members={members}
          onClose={() => {
            setEditing(null);
            setCreating(false);
          }}
        />
      ) : null}
    </>
  );
}

function ExportMenu({
  csv,
  xlsx,
  compact = false,
}: {
  csv: string;
  xlsx: string;
  /** Only the icon, for the phone's search row. */
  compact?: boolean;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const item = cx(
    'flex h-9 items-center gap-2 rounded-sm px-2 text-body text-ink hover:bg-surface-sunken',
    focusRing,
  );
  return (
    <Popover.Root>
      {compact ? (
        <Popover.Trigger
          aria-label={t('transactions.exportMenu')}
          title={t('transactions.exportMenu')}
          className={cx(
            'inline-flex size-10 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-sunken hover:text-ink',
            focusRing,
          )}
        >
          <Download aria-hidden className="size-5" strokeWidth={1.75} />
        </Popover.Trigger>
      ) : (
        <Popover.Trigger className={buttonClass('secondary', 'md', 'group')}>
          <Download aria-hidden className="size-4" />
          {t('transactions.exportMenu')}
          <ChevronDown
            aria-hidden
            className="size-4 text-ink-muted transition-transform group-data-[state=open]:rotate-180"
          />
        </Popover.Trigger>
      )}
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

/**
 * One form for adding and editing a transaction, so both show the same fields. Account, date
 * and amount are locked on bank rows (the sync owns them) and on split rows (the parts must
 * keep adding up).
 */
function TransactionDialog({
  row,
  accounts,
  categories,
  members,
  onClose,
}: {
  /** Absent when adding. */
  row?: Transaction | undefined;
  accounts: Account[];
  categories: Category[];
  members: Member[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const lockedReason = !row
    ? null
    : row.source === 'PROVIDER'
      ? t('transactions.lockedFromBank')
      : row.parentId || row.isSplit
        ? t('transactions.lockedSplit')
        : null;
  const locked = lockedReason !== null;
  const manualAccounts = accounts.filter(
    (account) => account.source !== 'PROVIDER' && !account.archived,
  );
  const current = row ? accounts.find((account) => account.id === row.accountId) : undefined;
  const accountOptions =
    current && !manualAccounts.includes(current) ? [current, ...manualAccounts] : manualAccounts;

  const [accountId, setAccountId] = useState(row?.accountId ?? manualAccounts[0]?.id ?? '');
  const [date, setDate] = useState(row?.date ?? new Date().toISOString().slice(0, 10));
  const [description, setDescription] = useState(row?.description ?? '');
  const [direction, setDirection] = useState<'out' | 'in'>(
    row && row.amountCents > 0 ? 'in' : 'out',
  );
  const [magnitude, setMagnitude] = useState(row ? Math.abs(row.amountCents) : 0);
  const [categoryId, setCategoryId] = useState(row?.categoryId ?? '');
  const [spentById, setSpentById] = useState<string | undefined>(
    row ? (row.spentById ?? '') : undefined,
  );
  const [tags, setTags] = useState(row?.tags.join(', ') ?? '');
  const [notes, setNotes] = useState(row?.notes ?? '');
  const [ignored, setIgnored] = useState(row?.ignored ?? false);
  const [taxDeductible, setTaxDeductible] = useState(row?.taxDeductible ?? false);
  const [splitting, setSplitting] = useState(false);
  const [confirmCategory, setConfirmCategory] = useState(false);
  /** An automatic category, still the one picked: the member may confirm it as their choice. */
  const canConfirmCategory =
    !!row?.categoryId && row.categorySource !== 'USER' && categoryId === row.categoryId;
  /** A new row is spent by its author until someone else is picked. */
  const spentByValue = spentById ?? me.data?.user.id ?? '';
  const amountCents = direction === 'out' ? -magnitude : magnitude;

  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    onClose();
  };
  const fields = () => ({
    description,
    categoryId: categoryId || null,
    notes: notes || null,
    tags: tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean),
    ignored,
    // Saving other fields must not settle an IRPF decision nobody made (null = not reviewed).
    ...(taxDeductible !== (row?.taxDeductible ?? false) ? { taxDeductible } : {}),
    spentById: spentByValue || null,
    ...(canConfirmCategory && confirmCategory ? { confirmCategory: true } : {}),
  });
  const save = useMutation({
    mutationFn: () =>
      row
        ? apiClient.updateTransaction(row.id, {
            ...fields(),
            ...(locked ? {} : { accountId, date, amountCents }),
          })
        : apiClient.createTransaction({
            ...fields(),
            accountId,
            date,
            amountCents,
            categoryId: categoryId || undefined,
            notes: notes || undefined,
          }),
    onSuccess: done,
  });
  const unlink = useMutation({
    mutationFn: () => apiClient.unlinkTransfer(row?.id ?? ''),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteTransaction(row?.id ?? ''),
    onSuccess: done,
  });
  const unsplit = useMutation({
    mutationFn: () => apiClient.unsplitTransaction(row?.parentId ?? row?.id ?? ''),
    onSuccess: done,
  });
  const error = save.error ?? unlink.error ?? remove.error ?? unsplit.error;

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  if (row && splitting) {
    return <SplitDialog row={row} categories={categories} onClose={onClose} />;
  }

  const title = row ? t('transactions.editTitle') : t('transactions.addTitle');
  if (!row && manualAccounts.length === 0) {
    return (
      <Dialog open title={title} onClose={onClose}>
        <Notice tone="warning">{t('transactions.needsManualAccount')}</Notice>
      </Dialog>
    );
  }

  return (
    <Dialog open title={title} onClose={onClose}>
      {row && row.descriptionRaw !== row.description ? (
        <p className="text-caption text-ink-muted normal-case">{row.descriptionRaw}</p>
      ) : null}
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {lockedReason ? (
          <p className="text-caption text-ink-muted normal-case">{lockedReason}</p>
        ) : null}
        <SelectField
          label={t('transactions.fields.account')}
          value={accountId}
          disabled={locked}
          onValueChange={(value) => setAccountId(value)}
        >
          {accountOptions.map((account) => (
            <SelectItem key={account.id} value={account.id}>
              {account.name}
            </SelectItem>
          ))}
        </SelectField>
        <DateField
          label={t('transactions.fields.date')}
          value={date}
          disabled={locked}
          onValueChange={setDate}
        />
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
            disabled={locked}
            onValueChange={(value) => {
              setDirection(value);
              // The type rule: a category that does not fit the new direction is cleared.
              const kind = categories.find((category) => category.id === categoryId)?.kind;
              if (kind && !categoryFitsAmount(kind, value === 'out' ? -1 : 1)) setCategoryId('');
            }}
            options={[
              { value: 'out', label: t('transactions.filters.out') },
              { value: 'in', label: t('transactions.filters.in') },
            ]}
            className="w-full [&>button]:flex-1 [&>button]:justify-center"
          />
          <MoneyField
            label={t('transactions.fields.amount')}
            value={magnitude}
            disabled={locked}
            onValueChange={setMagnitude}
          />
        </div>
        <SelectField
          label={t('transactions.fields.category')}
          hint={t('transactions.rememberHint')}
          value={categoryId}
          onValueChange={(value) => setCategoryId(value)}
        >
          <SelectItem value="">{t('transactions.uncategorized')}</SelectItem>
          <CategoryOptions
            categories={categories}
            kind={categoryKindsFor(direction === 'out' ? -1 : 1)}
          />
        </SelectField>
        {canConfirmCategory ? (
          <CheckboxField
            label={t('transactions.fields.confirmCategory')}
            hint={t('transactions.fields.confirmCategoryHint')}
            checked={confirmCategory}
            onCheckedChange={setConfirmCategory}
          />
        ) : null}
        {members.length > 1 ? (
          <SelectField
            label={t('transactions.fields.spentBy')}
            value={spentByValue}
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
        {row ? (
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
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button
            type="submit"
            loading={save.isPending}
            disabled={!description.trim() || (!locked && (!accountId || magnitude === 0))}
          >
            {row ? t('common.save') : t('transactions.addSubmit')}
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
  const sign = row.amountCents < 0 ? -1 : 1;
  const total = Math.abs(row.amountCents);
  const half = Math.trunc(total / 2);
  const [parts, setParts] = useState([
    { magnitude: total - half, categoryId: row.categoryId ?? '' },
    { magnitude: half, categoryId: '' },
  ]);
  const sum = parts.reduce((acc, part) => acc + part.magnitude, 0);
  const remaining = sign * (total - sum);
  const split = useMutation({
    mutationFn: () =>
      apiClient.splitTransaction(row.id, {
        parts: parts.map((part) => ({
          amountCents: sign * part.magnitude,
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
          <MoneyField
            label={t('transactions.fields.amount')}
            value={part.magnitude}
            onValueChange={(magnitude) => update(index, { magnitude })}
          />
          <SelectField
            label={t('transactions.fields.category')}
            value={part.categoryId}
            onValueChange={(value) => update(index, { categoryId: value })}
          >
            <SelectItem value="">{t('transactions.uncategorized')}</SelectItem>
            <CategoryOptions categories={categories} kind={categoryKindsFor(row.amountCents)} />
          </SelectField>
        </div>
      ))}
      <Button
        variant="ghost"
        size="sm"
        icon={<Plus aria-hidden className="size-4" />}
        onClick={() => setParts((current) => [...current, { magnitude: 0, categoryId: '' }])}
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
          disabled={remaining !== 0 || parts.some((part) => part.magnitude === 0)}
          onClick={() => split.mutate()}
        >
          {t('transactions.splitSubmit')}
        </Button>
      </div>
    </Dialog>
  );
}
