import {
  categoriesQueryOptions,
  forecastQueryOptions,
  queryKeys,
  recurringQueryOptions,
} from '@facilitu/api-client';
import type { Category, RecurringEntry } from '@facilitu/contracts';
import { formatDate } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { Pencil, Plus } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { CategoryOptions } from '../../components/category-options';
import { ChartFrame, LineChart, LineTable } from '../../components/charts';
import { Amount } from '../../components/money';
import {
  Button,
  Card,
  Dialog,
  Loading,
  Notice,
  PageHeader,
  Select,
  SelectField,
  SelectItem,
  TextField,
} from '../../components/ui';
import { errorMessage, fieldErrors } from '../../lib/errors';
import { centsToInput, parseMoneyInput } from '../../lib/money-input';

const horizons = [30, 60, 90, 180] as const;

export const Route = createFileRoute('/_app/forecast')({
  validateSearch: z.object({
    days: z.coerce
      .number()
      .refine((value) => (horizons as readonly number[]).includes(value))
      .optional(),
  }),
  component: ForecastPage,
});

function ForecastPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const days = search.days ?? 90;
  const forecast = useQuery(forecastQueryOptions(apiClient, days));
  const recurring = useQuery(recurringQueryOptions(apiClient));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const [editing, setEditing] = useState<RecurringEntry | 'new' | null>(null);

  const points =
    forecast.data?.points.map((point) => ({
      key: point.date,
      label: formatDate(point.date, 'list'),
      value: point.balanceCents,
    })) ?? [];

  return (
    <>
      <PageHeader
        title={t('forecast.title')}
        actions={
          <Select
            label={t('forecast.horizon')}
            value={String(days)}
            onValueChange={(value) => void navigate({ search: { days: Number(value) } })}
          >
            {horizons.map((value) => (
              <SelectItem key={value} value={String(value)}>
                {t('forecast.days', { count: value })}
              </SelectItem>
            ))}
          </Select>
        }
      />
      <p className="text-ink-muted">{t('forecast.body')}</p>
      {forecast.isPending ? <Loading /> : null}
      {forecast.isError ? <Notice tone="danger">{errorMessage(t, forecast.error)}</Notice> : null}
      {forecast.data ? (
        <>
          {!forecast.data.hasRecurring ? (
            <Notice tone="warning">{t('forecast.noRecurring')}</Notice>
          ) : null}
          {forecast.data.lowest.balanceCents < 0 ? (
            <Notice tone="danger">
              {t('forecast.negativeWarning', {
                date: formatDate(
                  forecast.data.points.find((point) => point.balanceCents < 0)?.date ??
                    forecast.data.lowest.date,
                  'sentence',
                ),
              })}
            </Notice>
          ) : null}
          <Card className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-1">
              <span className="text-caption text-ink-muted uppercase">{t('forecast.start')}</span>
              <Amount cents={forecast.data.startBalanceCents} />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-caption text-ink-muted uppercase">{t('forecast.lowest')}</span>
              <Amount cents={forecast.data.lowest.balanceCents} />
              <span className="text-caption text-ink-muted normal-case">
                {t('forecast.lowestOn', {
                  date: formatDate(forecast.data.lowest.date, 'sentence'),
                })}
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-caption text-ink-muted uppercase">{t('forecast.end')}</span>
              <Amount cents={forecast.data.endBalanceCents} />
            </div>
          </Card>
          <Card>
            <ChartFrame
              title={t('forecast.chart')}
              table={
                <LineTable
                  points={points}
                  firstColumn={t('export.date')}
                  valueColumn={t('forecast.chart')}
                />
              }
            >
              <LineChart
                points={points}
                label={t('forecast.chart')}
                tickEvery={Math.ceil(points.length / 6)}
              />
            </ChartFrame>
          </Card>
          <Card>
            <h2 className="text-heading">{t('forecast.events')}</h2>
            {forecast.data.events.length === 0 ? (
              <p className="mt-2 text-ink-muted">{t('forecast.noEvents')}</p>
            ) : (
              <ul className="mt-2 flex flex-col divide-y divide-line">
                {forecast.data.events.slice(0, 30).map((event) => (
                  <li
                    key={`${event.date}-${event.kind}-${event.refId}`}
                    className="flex items-center gap-3 py-2"
                  >
                    <span className="w-14 shrink-0 text-caption text-ink-muted uppercase">
                      {formatDate(event.date, 'list')}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {event.kind === 'bill'
                        ? t('forecast.bill', { card: event.label })
                        : event.label}
                    </span>
                    <Amount cents={event.amountCents} signed />
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      ) : null}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-heading">{t('forecast.recurringTitle')}</h2>
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus aria-hidden className="size-4" />}
            onClick={() => setEditing('new')}
          >
            {t('forecast.addRecurring')}
          </Button>
        </div>
        {recurring.data && recurring.data.length === 0 ? (
          <p className="text-ink-muted">{t('forecast.recurringEmpty')}</p>
        ) : null}
        <ul className="flex flex-col divide-y divide-line">
          {recurring.data?.map((entry) => (
            <li key={entry.id} className="flex items-center gap-3 py-2">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-body-strong">{entry.name}</span>
                <span className="text-caption text-ink-muted normal-case">
                  {t('forecast.everyMonth', { day: entry.dayOfMonth })}
                </span>
              </span>
              <Amount cents={entry.amountCents} signed />
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${t('common.edit')} ${entry.name}`}
                icon={<Pencil aria-hidden className="size-4" />}
                onClick={() => setEditing(entry)}
              />
            </li>
          ))}
        </ul>
      </Card>
      {editing ? (
        <RecurringDialog
          entry={editing === 'new' ? null : editing}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}

function RecurringDialog({
  entry,
  categories,
  onClose,
}: {
  entry: RecurringEntry | null;
  categories: readonly Category[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [name, setName] = useState(entry?.name ?? '');
  const [direction, setDirection] = useState<'in' | 'out'>(
    entry && entry.amountCents > 0 ? 'in' : 'out',
  );
  const [amount, setAmount] = useState(entry ? centsToInput(Math.abs(entry.amountCents)) : '');
  const [day, setDay] = useState(entry ? String(entry.dayOfMonth) : '');
  const [categoryId, setCategoryId] = useState(entry?.categoryId ?? '');
  const [startMonth, setStartMonth] = useState(entry?.startMonth ?? '');
  const [endMonth, setEndMonth] = useState(entry?.endMonth ?? '');
  const magnitude = parseMoneyInput(amount);
  const amountCents =
    magnitude === null ? null : Math.abs(magnitude) * (direction === 'in' ? 1 : -1);

  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.recurring() });
    await queryClient.invalidateQueries({ queryKey: ['finance', 'forecast'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name,
        amountCents: amountCents ?? 0,
        dayOfMonth: Number(day),
      };
      if (entry) {
        return apiClient.updateRecurring(entry.id, {
          ...body,
          categoryId: categoryId || null,
          startMonth: startMonth || null,
          endMonth: endMonth || null,
        });
      }
      return apiClient.createRecurring({
        ...body,
        ...(categoryId ? { categoryId } : {}),
        ...(startMonth ? { startMonth } : {}),
        ...(endMonth ? { endMonth } : {}),
      });
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: () => apiClient.deleteRecurring(entry?.id ?? ''),
    onSuccess: done,
  });
  const fields = fieldErrors(t, save.error);

  function submit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Dialog open title={t('forecast.recurringForm')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <TextField
          label={t('forecast.fields.name')}
          value={name}
          error={fields.name}
          onChange={(event) => setName(event.target.value)}
        />
        <SelectField
          label={t('forecast.fields.direction')}
          value={direction}
          onValueChange={(value) => setDirection(value as 'in' | 'out')}
        >
          <SelectItem value="out">{t('forecast.fields.expense')}</SelectItem>
          <SelectItem value="in">{t('forecast.fields.income')}</SelectItem>
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t('forecast.fields.amount')}
            inputMode="decimal"
            value={amount}
            error={fields.amountCents}
            onChange={(event) => setAmount(event.target.value)}
          />
          <TextField
            label={t('forecast.fields.day')}
            inputMode="numeric"
            value={day}
            error={fields.dayOfMonth}
            onChange={(event) => setDay(event.target.value.replace(/\D/g, '').slice(0, 2))}
          />
        </div>
        <SelectField
          label={t('forecast.fields.category')}
          value={categoryId}
          onValueChange={(value) => setCategoryId(value)}
        >
          <SelectItem value="">—</SelectItem>
          <CategoryOptions
            categories={categories}
            kind={direction === 'in' ? 'INCOME' : 'EXPENSE'}
          />
        </SelectField>
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            label={t('forecast.fields.startMonth')}
            type="month"
            value={startMonth}
            onChange={(event) => setStartMonth(event.target.value)}
          />
          <TextField
            label={t('forecast.fields.endMonth')}
            type="month"
            value={endMonth}
            onChange={(event) => setEndMonth(event.target.value)}
          />
        </div>
        {save.isError && Object.keys(fields).length === 0 ? (
          <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
        ) : null}
        <div className="flex flex-wrap justify-between gap-2">
          {entry ? (
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {t('common.delete')}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button variant="secondary" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              loading={save.isPending}
              disabled={!name.trim() || !amountCents || !day}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
