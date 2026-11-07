import { categoriesQueryOptions, irpfQueryOptions, queryKeys } from '@facilitu/api-client';
import type { Transaction } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { BarList } from '../../components/charts';
import { Amount, CategoryChip } from '../../components/money';
import {
  Button,
  Card,
  Checkbox,
  Loading,
  Notice,
  PageHeader,
  Select,
  SelectItem,
} from '../../components/ui';
import { useCategoryName } from '../../lib/category-name';
import { buttonClass } from '../../lib/controls';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_app/irpf')({
  validateSearch: z.object({ year: z.coerce.number().int().min(2000).max(2100).optional() }),
  component: IrpfPage,
});

function IrpfPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const thisYear = new Date().getFullYear();
  // The declaration filed this year covers last year.
  const year = search.year ?? thisYear - 1;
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

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const years = Array.from({ length: 6 }, (_, index) => thisYear - index);

  return (
    <>
      <PageHeader
        title={t('irpf.title')}
        actions={
          <>
            <Select
              label={t('irpf.year')}
              value={String(year)}
              onValueChange={(value) => void navigate({ search: { year: Number(value) } })}
            >
              {years.map((value) => (
                <SelectItem key={value} value={String(value)}>
                  {value}
                </SelectItem>
              ))}
            </Select>
            <a href={apiClient.irpfExportUrl(year)} className={buttonClass('secondary')}>
              <Download aria-hidden className="size-4" />
              {t('irpf.export')}
            </a>
          </>
        }
      />
      <p className="text-ink-muted">{t('irpf.body')}</p>
      {irpf.isPending ? <Loading /> : null}
      {irpf.isError ? <Notice tone="danger">{errorMessage(t, irpf.error)}</Notice> : null}
      {mark.isError ? <Notice tone="danger">{errorMessage(t, mark.error)}</Notice> : null}
      {irpf.data ? (
        <>
          <Card className="flex flex-col gap-4">
            <div className="flex flex-col gap-1">
              <span className="text-body-strong text-ink-muted">{t('irpf.total')}</span>
              <Amount cents={irpf.data.totalCents} display />
            </div>
            {irpf.data.byCategory.length > 0 ? (
              <BarList
                items={irpf.data.byCategory.map((entry) => {
                  const category = categories.data?.find((c) => c.id === entry.categoryId);
                  return {
                    key: entry.categoryId ?? 'none',
                    label: categoryName(category),
                    value: entry.totalCents,
                    markClass: 'bg-brand',
                  };
                })}
              />
            ) : null}
          </Card>

          <Card className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-col gap-1">
                <h2 className="text-heading">{t('irpf.candidates')}</h2>
                <p className="text-ink-muted">{t('irpf.candidatesBody')}</p>
              </div>
              {irpf.data.candidates.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={selected.size === 0}
                    loading={mark.isPending}
                    onClick={() => mark.mutate({ ids: [...selected], value: false })}
                  >
                    {t('irpf.markNotDeductible')}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={selected.size === 0}
                    loading={mark.isPending}
                    onClick={() => mark.mutate({ ids: [...selected], value: true })}
                  >
                    {t('irpf.markSelected')}
                  </Button>
                  <Button
                    size="sm"
                    loading={mark.isPending}
                    onClick={() =>
                      mark.mutate({
                        ids: irpf.data.candidates.map((row) => row.id),
                        value: true,
                      })
                    }
                  >
                    {t('irpf.markAll')}
                  </Button>
                </div>
              ) : null}
            </div>
            {irpf.data.candidates.length === 0 ? (
              <p className="text-ink-muted">{t('irpf.noCandidates')}</p>
            ) : (
              <TransactionRows
                rows={irpf.data.candidates}
                selected={selected}
                onToggle={toggle}
                categories={categories.data ?? []}
                action={(row) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => mark.mutate({ ids: [row.id], value: false })}
                  >
                    {t('irpf.notDeductible')}
                  </Button>
                )}
              />
            )}
          </Card>

          <Card className="flex flex-col gap-3">
            <h2 className="text-heading">{t('irpf.items')}</h2>
            {irpf.data.items.length === 0 ? (
              <p className="text-ink-muted">{t('irpf.noItems')}</p>
            ) : (
              <TransactionRows
                rows={irpf.data.items}
                categories={categories.data ?? []}
                action={(row) => (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => mark.mutate({ ids: [row.id], value: null })}
                  >
                    {t('irpf.unmark')}
                  </Button>
                )}
              />
            )}
          </Card>
        </>
      ) : null}
    </>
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
  categories: Parameters<typeof CategoryChip>[0]['categories'];
  selected?: Set<string>;
  onToggle?: (id: string) => void;
  action?: (row: Transaction) => React.ReactNode;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <ul className="flex flex-col divide-y divide-line">
      {rows.map((row) => (
        <li key={row.id} className="flex items-center gap-3 py-2">
          {selected && onToggle ? (
            <Checkbox
              label={t('irpf.select', { description: row.description })}
              checked={selected.has(row.id)}
              onCheckedChange={() => onToggle(row.id)}
            />
          ) : null}
          <span className="w-14 shrink-0 text-caption text-ink-muted uppercase">
            {formatDate(row.date, 'list')}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-body-strong">{row.description}</span>
            <CategoryChip
              category={categories.find((category) => category.id === row.categoryId)}
              categories={categories}
            />
          </span>
          <Amount cents={row.amountCents} signed />
          {action ? action(row) : null}
        </li>
      ))}
    </ul>
  );
}
