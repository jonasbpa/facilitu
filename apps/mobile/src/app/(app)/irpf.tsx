import { categoriesQueryOptions, irpfQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Category, Transaction } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Download } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';

import { BarList } from '@/components/charts';
import { Amount, CategoryChip } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  ErrorNotice,
  Loading,
  Notice,
  Row,
  Screen,
  SelectField,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useCategoryName } from '@/lib/category';
import { downloadAndShare } from '@/lib/download';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

export default function IrpfPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const thisYear = new Date().getFullYear();
  // The declaration filed this year covers last year.
  const [year, setYear] = useState(thisYear - 1);
  const irpf = useQuery(irpfQueryOptions(apiClient, year));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const mark = useMutation({
    mutationFn: ({ ids, value }: { ids: string[]; value: boolean | null }) =>
      apiClient.bulkUpdateTransactions({ ids, patch: { taxDeductible: value } }),
    onSuccess: async () => {
      setSelected(new Set());
      await queryClient.invalidateQueries({ queryKey: queryKeys.irpf(year) });
    },
  });
  const exportFile = useMutation({
    mutationFn: () => downloadAndShare(apiClient.irpfExportUrl(year), `irpf-${String(year)}.csv`),
  });

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const years = Array.from({ length: 6 }, (_, index) => String(thisYear - index));

  return (
    <Screen>
      <Stack.Screen options={{ title: t('irpf.title') }} />
      <SelectField
        label={t('irpf.year')}
        value={String(year)}
        options={years.map((value) => ({ value, label: value }))}
        onChange={(value) => setYear(Number(value))}
      />
      <Button
        variant="secondary"
        icon={Download}
        loading={exportFile.isPending}
        onPress={() => exportFile.mutate()}
      >
        {t('irpf.export')}
      </Button>
      {exportFile.isError ? (
        <Notice tone="danger">{errorMessage(t, exportFile.error)}</Notice>
      ) : null}
      <Text color="inkMuted">{t('irpf.body')}</Text>
      {irpf.isPending ? <Loading /> : null}
      {irpf.isError ? (
        <ErrorNotice message={errorMessage(t, irpf.error)} onRetry={() => void irpf.refetch()} />
      ) : null}
      {mark.isError ? <Notice tone="danger">{errorMessage(t, mark.error)}</Notice> : null}
      {irpf.data ? (
        <>
          <Card gap={space[4]}>
            <Col gap={space[1]}>
              <Text variant="bodyStrong" color="inkMuted">
                {t('irpf.total')}
              </Text>
              <Amount cents={irpf.data.totalCents} display />
            </Col>
            {irpf.data.byCategory.length > 0 ? (
              <BarList
                items={irpf.data.byCategory.map((entry) => ({
                  key: entry.categoryId ?? 'none',
                  label: categoryName(categories.data?.find((c) => c.id === entry.categoryId)),
                  value: entry.totalCents,
                  color: 'brand' as const,
                }))}
              />
            ) : null}
          </Card>

          <Card>
            <Text variant="heading">{t('irpf.candidates')}</Text>
            <Text color="inkMuted">{t('irpf.candidatesBody')}</Text>
            {irpf.data.candidates.length === 0 ? (
              <Text color="inkMuted">{t('irpf.noCandidates')}</Text>
            ) : (
              <>
                <Row gap={space[2]}>
                  <Button
                    grow
                    variant="secondary"
                    size="sm"
                    disabled={selected.size === 0}
                    loading={mark.isPending}
                    onPress={() => mark.mutate({ ids: [...selected], value: true })}
                  >
                    {t('irpf.markSelected')}
                  </Button>
                  <Button
                    grow
                    size="sm"
                    loading={mark.isPending}
                    onPress={() =>
                      mark.mutate({
                        ids: irpf.data.candidates.map((row) => row.id),
                        value: true,
                      })
                    }
                  >
                    {t('irpf.markAll')}
                  </Button>
                </Row>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={selected.size === 0}
                  loading={mark.isPending}
                  onPress={() => mark.mutate({ ids: [...selected], value: false })}
                >
                  {t('irpf.markNotDeductible')}
                </Button>
                <TransactionRows
                  rows={irpf.data.candidates}
                  selected={selected}
                  onToggle={toggle}
                  categories={categories.data ?? []}
                  action={(row) => (
                    <Button
                      variant="ghost"
                      size="sm"
                      onPress={() => mark.mutate({ ids: [row.id], value: false })}
                    >
                      {t('irpf.notDeductible')}
                    </Button>
                  )}
                />
              </>
            )}
          </Card>

          <Card>
            <Text variant="heading">{t('irpf.items')}</Text>
            {irpf.data.items.length === 0 ? (
              <Text color="inkMuted">{t('irpf.noItems')}</Text>
            ) : (
              <TransactionRows
                rows={irpf.data.items}
                categories={categories.data ?? []}
                action={(row) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() => mark.mutate({ ids: [row.id], value: null })}
                  >
                    {t('irpf.unmark')}
                  </Button>
                )}
              />
            )}
          </Card>
        </>
      ) : null}
    </Screen>
  );
}

function TransactionRows({
  rows,
  categories,
  selected,
  onToggle,
  action,
}: {
  rows: readonly Transaction[];
  categories: readonly Category[];
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  action?: (row: Transaction) => ReactNode;
}) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <Col>
      {rows.map((row, index) => {
        const active = selected?.has(row.id) ?? false;
        const body = (
          <Row gap={space[3]} style={{ paddingVertical: space[2] }}>
            <Text variant="caption" color="inkMuted" upper style={{ width: 52 }}>
              {formatDate(row.date, 'list')}
            </Text>
            <Col style={{ flex: 1 }}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {row.description}
              </Text>
              <CategoryChip
                category={categories.find((category) => category.id === row.categoryId)}
                categories={categories}
              />
              <Amount cents={row.amountCents} signed />
            </Col>
            {action ? action(row) : null}
          </Row>
        );
        return (
          <View key={row.id}>
            {index > 0 ? <Divider /> : null}
            {onToggle ? (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: active }}
                accessibilityLabel={t('irpf.select', { description: row.description })}
                onPress={() => onToggle(row.id)}
                style={{ backgroundColor: active ? colors.brandSoft : 'transparent' }}
              >
                {body}
              </Pressable>
            ) : (
              body
            )}
          </View>
        );
      })}
    </Col>
  );
}
