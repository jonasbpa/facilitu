import {
  accountsQueryOptions,
  categoriesQueryOptions,
  meQueryOptions,
  queryKeys,
  transactionsInfiniteOptions,
  workspaceQueryOptions,
} from '@facilitu/api-client';
import type { Account, Category, Member, Transaction, TransactionQuery } from '@facilitu/contracts';
import {
  categoryFitsAmount,
  categoryKindsFor,
  periodFromSearch,
  periodRange,
  thisMonth,
} from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import {
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Check,
  Download,
  EyeOff,
  FilterX,
  Lock,
  Plus,
  Scale,
  Search,
  SlidersHorizontal,
  Split,
  X,
} from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { Pressable, RefreshControl, SectionList, TextInput, View } from 'react-native';

import { Amount, CategoryChip } from '@/components/money';
import { PeriodStepper } from '@/components/period-picker';
import {
  Button,
  Card,
  CheckRow,
  Col,
  EmptyState,
  ErrorNotice,
  IconButton,
  Loading,
  MoneyField,
  MultiSelectField,
  Notice,
  Row,
  SegmentedControl,
  SelectField,
  type SelectOption,
  Sheet,
  StatRow,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { periodParams } from '@/lib/period';
import { useCategoryOptions } from '@/lib/category';
import { dateToInput, maskDateInput, parseDateInput } from '@/lib/date-input';
import { downloadAndShare } from '@/lib/download';
import { errorMessage, useT } from '@/lib/i18n';
import { faces, useTheme } from '@/lib/theme';

interface Search {
  /** A month (the default), a year, or any span of days such as a card bill's cycle. */
  month?: string;
  year?: string;
  from?: string;
  to?: string;
  accountId?: string;
  categoryId?: string;
  spentById?: string;
  q?: string;
  direction?: 'in' | 'out';
  tag?: string;
}

const splitList = (value: string | undefined) => value?.split(',').filter(Boolean) ?? [];
const joinList = (values: readonly string[]) => (values.length > 0 ? values.join(',') : undefined);

/** "Sexta, 6 de novembro": the day heading of the statement. */
function dayHeading(date: string): string {
  const weekday = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' })
    .format(new Date(`${date}T00:00:00Z`))
    .replace(/-feira$/, '');
  return `${weekday.charAt(0).toUpperCase()}${weekday.slice(1)}, ${formatDate(date, 'sentence')}`;
}

interface DaySection {
  date: string;
  /** Net of the day, ignored rows left out like in the totals. */
  netCents: number;
  data: Transaction[];
}

function groupByDay(rows: Transaction[]): DaySection[] {
  const sections: DaySection[] = [];
  for (const row of rows) {
    let section = sections.at(-1);
    if (!section || section.date !== row.date) {
      section = { date: row.date, netCents: 0, data: [] };
      sections.push(section);
    }
    section.data.push(row);
    if (!row.ignored) section.netCents += row.amountCents;
  }
  return sections;
}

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

export default function TransactionsPage() {
  const t = useT();
  const { colors } = useTheme();
  const search = useLocalSearchParams() as Search;
  const queryClient = useQueryClient();
  const { accounts, categories, members } = useReferenceData();
  const categoryOptions = useCategoryOptions(categories);
  const period = periodFromSearch(search, thisMonth());
  const range = periodRange(period);
  const query: Omit<TransactionQuery, 'cursor'> = {
    ...range,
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
  const sections = useMemo(() => groupByDay(rows), [rows]);
  const totals = list.data?.pages[0]?.totals;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Transaction | null>(null);
  const [creating, setCreating] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [text, setText] = useState(search.q ?? '');
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  const setFilter = (patch: Partial<Search>) => {
    setSelected(new Set());
    router.setParams(patch);
  };
  const bulk = useMutation({
    mutationFn: (patch: Parameters<typeof apiClient.bulkUpdateTransactions>[0]['patch']) =>
      apiClient.bulkUpdateTransactions({ ids: [...selected], patch }),
    onSuccess: async () => {
      setSelected(new Set());
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    },
  });
  const exportFile = useMutation({
    mutationFn: (format: 'csv' | 'xlsx') =>
      downloadAndShare(
        apiClient.exportTransactionsUrl(exportQuery, format),
        `lancamentos-${period.kind === 'month' ? period.month : `${range.from}_${range.to}`}.${format}`,
      ),
    onSuccess: () => setExporting(false),
  });
  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selecting = selected.size > 0;
  const activeFilters = [search.accountId, search.categoryId, search.spentById].filter(
    Boolean,
  ).length;
  const filtered = activeFilters > 0 || Boolean(search.q || search.direction || search.tag);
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

  const header = (
    <Col gap={space[3]} style={{ paddingBottom: space[3] }}>
      <PeriodStepper value={period} onChange={(next) => setFilter(periodParams(next))} />
      <SegmentedControl
        label={t('transactions.filters.direction')}
        value={search.direction ?? 'all'}
        onChange={(value) => setFilter({ direction: value === 'all' ? undefined : value })}
        options={[
          { value: 'all', label: t('transactions.filters.allDirections') },
          { value: 'out', label: t('transactions.filters.out') },
          { value: 'in', label: t('transactions.filters.in') },
        ]}
      />
      <Row gap={space[2]}>
        <TextInput
          accessibilityLabel={t('transactions.filters.search')}
          placeholder={t('transactions.filters.search')}
          placeholderTextColor={colors.inkMuted}
          value={text}
          onChangeText={setText}
          returnKeyType="search"
          onSubmitEditing={() => setFilter({ q: text.trim() || undefined })}
          style={{
            flex: 1,
            height: 40,
            paddingHorizontal: space[3],
            borderRadius: 6,
            borderWidth: 1,
            borderColor: colors.lineStrong,
            backgroundColor: colors.surfaceRaised,
            color: colors.ink,
            fontFamily: faces.regular,
            fontSize: 15,
          }}
        />
        <IconButton
          icon={Search}
          label={t('transactions.filters.searchSubmit')}
          onPress={() => setFilter({ q: text.trim() || undefined })}
        />
        <IconButton
          icon={SlidersHorizontal}
          label={t('mobile.filters')}
          color={activeFilters > 0 ? 'brand' : 'inkMuted'}
          onPress={() => setFiltering(true)}
        />
        <IconButton
          icon={Download}
          label={t('transactions.export')}
          onPress={() => setExporting(true)}
        />
      </Row>
      {filtered ? (
        <Button variant="ghost" size="sm" icon={FilterX} onPress={clearFilters}>
          {t('transactions.filters.clear')}
        </Button>
      ) : null}
      {totals ? (
        <Card gap={space[3]}>
          <StatRow
            icon={ArrowDownLeft}
            tone="positive"
            label={t('transactions.totals.in')}
            value={<Amount cents={totals.inCents} signed />}
          />
          <StatRow
            icon={ArrowUpRight}
            tone="neutral"
            label={t('transactions.totals.out')}
            value={<Amount cents={totals.outCents} signed />}
          />
          <StatRow
            icon={Scale}
            tone="brand"
            label={t('transactions.totals.net')}
            value={<Amount cents={totals.inCents + totals.outCents} signed />}
          />
          <Text variant="caption" color="inkMuted" style={{ textAlign: 'right' }}>
            {t('transactions.totals.entries', { count: totals.count })}
          </Text>
        </Card>
      ) : null}
      {list.isPending ? <Loading /> : null}
      {list.isError ? (
        <ErrorNotice message={errorMessage(t, list.error)} onRetry={() => void list.refetch()} />
      ) : null}
      {!list.isPending && !list.isError && rows.length === 0 ? (
        <EmptyState title={t('transactions.emptyTitle')} body={t('transactions.emptyBody')} />
      ) : null}
    </Col>
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface }}>
      <SectionList
        sections={sections}
        keyExtractor={(row) => row.id}
        ListHeaderComponent={header}
        stickySectionHeadersEnabled
        renderSectionHeader={({ section }) => (
          <Row
            justify="space-between"
            style={{
              paddingHorizontal: space[2],
              paddingVertical: space[2],
              backgroundColor: colors.surface,
              borderBottomWidth: 1,
              borderBottomColor: colors.line,
            }}
          >
            <Text variant="caption" color="inkMuted" upper>
              {dayHeading(section.date)}
            </Text>
            <Amount cents={section.netCents} signed size="caption" />
          </Row>
        )}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: space[4], paddingBottom: selecting ? 200 : 96 }}
        refreshControl={
          <RefreshControl
            refreshing={list.isRefetching && !list.isFetchingNextPage}
            onRefresh={() => void list.refetch()}
            tintColor={colors.brand}
            colors={[colors.brand]}
          />
        }
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
        }}
        ListFooterComponent={list.isFetchingNextPage ? <Loading /> : undefined}
        renderItem={({ item }) => (
          <TransactionRow
            row={item}
            account={accountById.get(item.accountId)}
            categories={categories}
            members={members}
            selected={selected.has(item.id)}
            selecting={selecting}
            onPress={() => (selecting ? toggle(item.id) : setEditing(item))}
            onLongPress={() => toggle(item.id)}
          />
        )}
      />
      {selecting ? (
        <View
          style={{
            position: 'absolute',
            left: space[3],
            right: space[3],
            bottom: space[3],
            gap: space[2],
            padding: space[3],
            borderRadius: radius.lg,
            borderWidth: 1,
            borderColor: colors.lineStrong,
            backgroundColor: colors.surfaceRaised,
            boxShadow: '0 12px 32px rgba(0, 0, 0, 0.35)',
          }}
        >
          <Row gap={space[2]}>
            <Text variant="bodyStrong" style={{ flex: 1 }}>
              {t('transactions.bulk.selected', { count: selected.size })}
            </Text>
            <Button
              variant="secondary"
              size="sm"
              icon={EyeOff}
              loading={bulk.isPending}
              onPress={() => bulk.mutate({ ignored: true })}
            >
              {t('transactions.bulk.ignore')}
            </Button>
            <IconButton
              icon={X}
              label={t('transactions.bulk.clear')}
              onPress={() => setSelected(new Set())}
            />
          </Row>
          <SelectField
            compact
            label={t('transactions.bulk.setCategory')}
            value=""
            placeholder={t('transactions.bulk.setCategory')}
            options={categoryOptions}
            onChange={(categoryId) => bulk.mutate({ categoryId })}
          />
          {bulk.isError ? <Notice tone="danger">{errorMessage(t, bulk.error)}</Notice> : null}
        </View>
      ) : (
        <View style={{ position: 'absolute', right: space[4], bottom: space[4] }}>
          <Button icon={Plus} onPress={() => setCreating(true)}>
            {t('transactions.add')}
          </Button>
        </View>
      )}

      {filtering ? (
        <FiltersSheet
          search={search}
          accounts={accounts}
          members={members}
          categoryOptions={categoryOptions}
          onChange={setFilter}
          onClear={activeFilters > 0 ? clearFilters : undefined}
          onClose={() => setFiltering(false)}
        />
      ) : null}
      <Sheet
        open={exporting}
        title={t('transactions.export')}
        onClose={() => {
          setExporting(false);
          exportFile.reset();
        }}
      >
        <Button
          variant="secondary"
          loading={exportFile.isPending && exportFile.variables === 'csv'}
          onPress={() => exportFile.mutate('csv')}
        >
          {t('transactions.export')}
        </Button>
        <Button
          variant="secondary"
          loading={exportFile.isPending && exportFile.variables === 'xlsx'}
          onPress={() => exportFile.mutate('xlsx')}
        >
          {t('transactions.exportXlsx')}
        </Button>
        {exportFile.isError ? (
          <Notice tone="danger">{errorMessage(t, exportFile.error)}</Notice>
        ) : null}
      </Sheet>
      {editing || creating ? (
        <TransactionSheet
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
    </View>
  );
}

function FiltersSheet({
  search,
  accounts,
  members,
  categoryOptions,
  onChange,
  onClear,
  onClose,
}: {
  search: Search;
  accounts: Account[];
  members: Member[];
  categoryOptions: SelectOption[];
  onChange: (patch: Partial<Search>) => void;
  onClear: (() => void) | undefined;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Sheet
      open
      title={t('mobile.filters')}
      onClose={onClose}
      footer={
        onClear ? (
          <Button variant="secondary" icon={FilterX} onPress={onClear}>
            {t('transactions.filters.clear')}
          </Button>
        ) : undefined
      }
    >
      <MultiSelectField
        label={t('transactions.filters.account')}
        allLabel={t('transactions.filters.allAccounts')}
        values={splitList(search.accountId)}
        options={accounts.map((account) => ({ value: account.id, label: account.name }))}
        onChange={(values) => onChange({ accountId: joinList(values) })}
      />
      <MultiSelectField
        label={t('transactions.filters.category')}
        allLabel={t('transactions.filters.allCategories')}
        values={splitList(search.categoryId)}
        options={[
          { value: 'none', label: t('transactions.uncategorized'), color: 'lineStrong' },
          ...categoryOptions,
        ]}
        onChange={(values) => onChange({ categoryId: joinList(values) })}
      />
      {members.length > 1 ? (
        <SelectField
          label={t('transactions.filters.person')}
          value={search.spentById ?? ''}
          options={[
            { value: '', label: t('transactions.filters.everyone') },
            ...members.map((member) => ({ value: member.userId, label: member.name })),
          ]}
          onChange={(value) => onChange({ spentById: value || undefined })}
        />
      ) : null}
    </Sheet>
  );
}

function TransactionRow({
  row,
  account,
  categories,
  members,
  selected,
  selecting,
  onPress,
  onLongPress,
}: {
  row: Transaction;
  account: Account | undefined;
  categories: Category[];
  members: Member[];
  selected: boolean;
  /** Selection mode shows a marker on every row. */
  selecting: boolean;
  onPress: () => void;
  onLongPress: () => void;
}) {
  const t = useT();
  const { colors } = useTheme();
  const spentBy = members.find((member) => member.userId === row.spentById);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityHint={t('mobile.selectHint')}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        gap: space[3],
        paddingVertical: space[3],
        paddingHorizontal: space[2],
        borderBottomWidth: 1,
        borderBottomColor: colors.line,
        backgroundColor: selected
          ? colors.brandSoft
          : pressed
            ? colors.surfaceSunken
            : 'transparent',
        opacity: row.ignored ? 0.6 : 1,
      })}
    >
      {selecting ? (
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: radius.full,
            borderWidth: 1.5,
            borderColor: selected ? colors.brand : colors.lineStrong,
            backgroundColor: selected ? colors.brand : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {selected ? <Check size={14} color={colors.onBrand} strokeWidth={3} /> : null}
        </View>
      ) : null}
      <Col gap={2} style={{ flex: 1 }}>
        <Text variant="bodyStrong" numberOfLines={1}>
          {row.description}
          {row.totalInstallments
            ? ` ${String(row.installmentNumber)}/${String(row.totalInstallments)}`
            : ''}
        </Text>
        <CategoryChip
          category={categories.find((category) => category.id === row.categoryId)}
          categories={categories}
        />
        <Row gap={space[1]} wrap>
          {account?.visibility === 'PRIVATE' ? (
            <Lock size={12} color={colors.inkMuted} strokeWidth={1.75} />
          ) : null}
          <Text variant="caption" color="inkMuted" numberOfLines={1} style={{ flexShrink: 1 }}>
            {account?.name}
            {spentBy && members.length > 1 ? ` · ${spentBy.name}` : ''}
          </Text>
          {row.transferPairId ? (
            <Row gap={2}>
              <ArrowLeftRight size={12} color={colors.inkMuted} strokeWidth={1.75} />
              <Text variant="caption" color="inkMuted">
                {t('transactions.transfer')}
              </Text>
            </Row>
          ) : null}
          {row.status === 'PENDING' ? (
            <Text variant="caption" color="warning" upper>
              {t('transactions.pending')}
            </Text>
          ) : null}
        </Row>
      </Col>
      <Amount cents={row.amountCents} signed />
    </Pressable>
  );
}

/**
 * One sheet for adding and editing a transaction, so both show the same fields. Account, date
 * and amount are locked on bank rows (the sync owns them) and on split rows (the parts must
 * keep adding up).
 */
function TransactionSheet({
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
  const t = useT();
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
  const [date, setDate] = useState(() =>
    dateToInput(row?.date ?? new Date().toISOString().slice(0, 10)),
  );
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
  const isoDate = parseDateInput(date);
  const amountCents = direction === 'out' ? -magnitude : magnitude;
  // The type rule: money out offers no income categories.
  const outOptions = useCategoryOptions(categories, categoryKindsFor(-1));
  const inOptions = useCategoryOptions(categories, categoryKindsFor(1));
  const categoryOptions = direction === 'out' ? outOptions : inOptions;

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
            ...(locked ? {} : { accountId, date: isoDate ?? row.date, amountCents }),
          })
        : apiClient.createTransaction({
            ...fields(),
            accountId,
            date: isoDate ?? '',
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

  if (row && splitting) {
    return <SplitSheet row={row} categoryOptions={categoryOptions} onClose={onClose} />;
  }

  const title = row ? t('transactions.editTitle') : t('transactions.addTitle');
  if (!row && manualAccounts.length === 0) {
    return (
      <Sheet open title={title} onClose={onClose}>
        <Notice tone="warning">{t('transactions.needsManualAccount')}</Notice>
      </Sheet>
    );
  }

  return (
    <Sheet open title={title} onClose={onClose}>
      {row && row.descriptionRaw !== row.description ? (
        <Text variant="caption" color="inkMuted">
          {row.descriptionRaw}
        </Text>
      ) : null}
      {lockedReason ? (
        <Text variant="caption" color="inkMuted">
          {lockedReason}
        </Text>
      ) : null}
      <SelectField
        label={t('transactions.fields.account')}
        value={accountId}
        disabled={locked}
        options={accountOptions.map((account) => ({ value: account.id, label: account.name }))}
        onChange={setAccountId}
      />
      <TextField
        label={t('transactions.fields.date')}
        keyboardType="number-pad"
        value={date}
        editable={!locked}
        style={locked ? { opacity: 0.6 } : undefined}
        onChangeText={(value) => setDate(maskDateInput(value))}
        error={date.length === 10 && !isoDate ? t('errors:validation.INVALID') : undefined}
      />
      <TextField
        label={t('transactions.fields.description')}
        value={description}
        onChangeText={setDescription}
      />
      <SelectField
        label={t('transactions.filters.direction')}
        value={direction}
        disabled={locked}
        options={[
          { value: 'out', label: t('transactions.filters.out') },
          { value: 'in', label: t('transactions.filters.in') },
        ]}
        onChange={(value) => {
          const next = value as 'out' | 'in';
          setDirection(next);
          // A category that does not fit the new direction is cleared.
          const kind = categories.find((category) => category.id === categoryId)?.kind;
          if (kind && !categoryFitsAmount(kind, next === 'out' ? -1 : 1)) setCategoryId('');
        }}
      />
      <MoneyField
        label={t('transactions.fields.amount')}
        value={magnitude}
        editable={!locked}
        onValueChange={setMagnitude}
      />
      <Col gap={space[1]}>
        <SelectField
          label={t('transactions.fields.category')}
          value={categoryId}
          options={[{ value: '', label: t('transactions.uncategorized') }, ...categoryOptions]}
          onChange={setCategoryId}
        />
        <Text variant="caption" color="inkMuted">
          {t('transactions.rememberHint')}
        </Text>
      </Col>
      {canConfirmCategory ? (
        <CheckRow
          label={t('transactions.fields.confirmCategory')}
          hint={t('transactions.fields.confirmCategoryHint')}
          value={confirmCategory}
          onChange={setConfirmCategory}
        />
      ) : null}
      {members.length > 1 ? (
        <SelectField
          label={t('transactions.fields.spentBy')}
          value={spentByValue}
          options={[
            { value: '', label: t('transactions.accountOwner') },
            ...members.map((member) => ({ value: member.userId, label: member.name })),
          ]}
          onChange={setSpentById}
        />
      ) : null}
      <TextField
        label={t('transactions.fields.tags')}
        hint={t('transactions.tagsHint')}
        value={tags}
        onChangeText={setTags}
      />
      <TextField label={t('transactions.fields.notes')} value={notes} onChangeText={setNotes} />
      <CheckRow label={t('transactions.fields.ignored')} value={ignored} onChange={setIgnored} />
      <CheckRow
        label={t('transactions.fields.taxDeductible')}
        value={taxDeductible}
        onChange={setTaxDeductible}
      />
      {error ? <Notice tone="danger">{errorMessage(t, error)}</Notice> : null}
      <Button
        loading={save.isPending}
        disabled={!description.trim() || (!locked && (!accountId || magnitude === 0 || !isoDate))}
        onPress={() => save.mutate()}
      >
        {row ? t('common.save') : t('transactions.addSubmit')}
      </Button>
      {row ? (
        <Row gap={space[2]} wrap>
          {!row.parentId && !row.isSplit ? (
            <Button variant="ghost" size="sm" icon={Split} onPress={() => setSplitting(true)}>
              {t('transactions.split')}
            </Button>
          ) : null}
          {row.parentId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={unsplit.isPending}
              onPress={() => unsplit.mutate()}
            >
              {t('transactions.unsplit')}
            </Button>
          ) : null}
          {row.transferPairId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={unlink.isPending}
              onPress={() => unlink.mutate()}
            >
              {t('transactions.unlinkTransfer')}
            </Button>
          ) : null}
          {row.source !== 'PROVIDER' && !row.parentId ? (
            <Button
              variant="ghost"
              size="sm"
              loading={remove.isPending}
              onPress={() => remove.mutate()}
            >
              {t('common.delete')}
            </Button>
          ) : null}
        </Row>
      ) : null}
    </Sheet>
  );
}

function SplitSheet({
  row,
  categoryOptions,
  onClose,
}: {
  row: Transaction;
  categoryOptions: SelectOption[];
  onClose: () => void;
}) {
  const t = useT();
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
    <Sheet open title={t('transactions.splitTitle')} onClose={onClose}>
      <Row justify="space-between" gap={space[3]}>
        <Text color="inkMuted" style={{ flexShrink: 1 }}>
          {t('transactions.splitBody')}
        </Text>
        <Amount cents={row.amountCents} signed />
      </Row>
      {parts.map((part, index) => (
        // Parts have no identity of their own and are only ever appended.
        <Col key={index} gap={space[2]}>
          <MoneyField
            label={t('transactions.fields.amount')}
            value={part.magnitude}
            onValueChange={(magnitude) => update(index, { magnitude })}
          />
          <SelectField
            label={t('transactions.fields.category')}
            value={part.categoryId}
            options={[{ value: '', label: t('transactions.uncategorized') }, ...categoryOptions]}
            onChange={(categoryId) => update(index, { categoryId })}
          />
        </Col>
      ))}
      <Button
        variant="ghost"
        size="sm"
        icon={Plus}
        onPress={() => setParts((current) => [...current, { magnitude: 0, categoryId: '' }])}
      >
        {t('transactions.addPart')}
      </Button>
      <Row justify="space-between">
        <Text color={remaining === 0 ? 'inkMuted' : 'warning'}>{t('transactions.remaining')}</Text>
        <Amount cents={remaining} />
      </Row>
      {split.isError ? <Notice tone="danger">{errorMessage(t, split.error)}</Notice> : null}
      <Button
        loading={split.isPending}
        disabled={remaining !== 0 || parts.some((part) => part.magnitude === 0)}
        onPress={() => split.mutate()}
      >
        {t('transactions.splitSubmit')}
      </Button>
    </Sheet>
  );
}
