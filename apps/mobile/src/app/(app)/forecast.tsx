import {
  categoriesQueryOptions,
  forecastQueryOptions,
  queryKeys,
  recurringQueryOptions,
} from '@facilitu/api-client';
import type { Category, RecurringEntry } from '@facilitu/contracts';
import { centsToInput, parseMoneyInput } from '@facilitu/domain';
import { formatDate } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Flag, Pencil, Plus, TrendingDown, Wallet } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';

import { ChartFrame, LineChart, LineTable } from '@/components/charts';
import { Amount } from '@/components/money';
import {
  Button,
  Card,
  Col,
  Divider,
  ErrorNotice,
  IconButton,
  Loading,
  Notice,
  Row,
  Screen,
  SegmentedControl,
  SelectField,
  Sheet,
  StatRow,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useCategoryOptions } from '@/lib/category';
import { maskMonthInput, monthToInput, parseMonthInput } from '@/lib/date-input';
import { errorMessage, fieldErrors, useT } from '@/lib/i18n';

const horizons = [30, 60, 90, 180] as const;

export default function ForecastPage() {
  const t = useT();
  const [days, setDays] = useState(90);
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
    <Screen>
      <Stack.Screen options={{ title: t('forecast.title') }} />
      <SegmentedControl
        label={t('forecast.horizon')}
        value={String(days)}
        options={horizons.map((value) => ({
          value: String(value),
          label: t('forecast.days', { count: value }),
        }))}
        onChange={(value) => setDays(Number(value))}
      />
      <Text color="inkMuted">{t('forecast.body')}</Text>
      {forecast.isPending ? <Loading /> : null}
      {forecast.isError ? (
        <ErrorNotice
          message={errorMessage(t, forecast.error)}
          onRetry={() => void forecast.refetch()}
        />
      ) : null}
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
          <Card gap={space[3]}>
            <StatRow
              icon={Wallet}
              tone="brand"
              label={t('forecast.start')}
              value={<Amount cents={forecast.data.startBalanceCents} />}
            />
            <StatRow
              icon={TrendingDown}
              tone="neutral"
              label={t('forecast.lowest')}
              value={<Amount cents={forecast.data.lowest.balanceCents} />}
            />
            <Text variant="caption" color="inkMuted" style={{ textAlign: 'right' }}>
              {t('forecast.lowestOn', {
                date: formatDate(forecast.data.lowest.date, 'sentence'),
              })}
            </Text>
            <StatRow
              icon={Flag}
              tone="neutral"
              label={t('forecast.end')}
              value={<Amount cents={forecast.data.endBalanceCents} />}
            />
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
                tickEvery={Math.ceil(points.length / 4)}
              />
            </ChartFrame>
          </Card>
          <Card gap={0}>
            <Text variant="heading" style={{ paddingBottom: space[2] }}>
              {t('forecast.events')}
            </Text>
            {forecast.data.events.length === 0 ? (
              <Text color="inkMuted">{t('forecast.noEvents')}</Text>
            ) : (
              forecast.data.events.slice(0, 30).map((event, index) => (
                <View key={`${event.date}-${event.kind}-${event.refId}`}>
                  {index > 0 ? <Divider /> : null}
                  <Row gap={space[3]} style={{ paddingVertical: space[2] }}>
                    <Text variant="caption" color="inkMuted" upper style={{ width: 52 }}>
                      {formatDate(event.date, 'list')}
                    </Text>
                    <Text numberOfLines={1} style={{ flex: 1 }}>
                      {event.kind === 'bill'
                        ? t('forecast.bill', { card: event.label })
                        : event.label}
                    </Text>
                    <Amount cents={event.amountCents} signed />
                  </Row>
                </View>
              ))
            )}
          </Card>
        </>
      ) : null}
      <Card>
        <Text variant="heading">{t('forecast.recurringTitle')}</Text>
        <Button variant="secondary" size="sm" icon={Plus} onPress={() => setEditing('new')}>
          {t('forecast.addRecurring')}
        </Button>
        {recurring.data?.length === 0 ? (
          <Text color="inkMuted">{t('forecast.recurringEmpty')}</Text>
        ) : null}
        {recurring.data?.map((entry) => (
          <Row key={entry.id} gap={space[2]}>
            <Col style={{ flex: 1 }}>
              <Text variant="bodyStrong" numberOfLines={1}>
                {entry.name}
              </Text>
              <Text variant="caption" color="inkMuted">
                {t('forecast.everyMonth', { day: entry.dayOfMonth })}
              </Text>
            </Col>
            <Amount cents={entry.amountCents} signed />
            <IconButton
              icon={Pencil}
              label={`${t('common.edit')} ${entry.name}`}
              onPress={() => setEditing(entry)}
            />
          </Row>
        ))}
      </Card>
      {editing ? (
        <RecurringSheet
          entry={editing === 'new' ? null : editing}
          categories={categories.data ?? []}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </Screen>
  );
}

function RecurringSheet({
  entry,
  categories,
  onClose,
}: {
  entry: RecurringEntry | null;
  categories: readonly Category[];
  onClose: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [name, setName] = useState(entry?.name ?? '');
  const [direction, setDirection] = useState<'in' | 'out'>(
    entry && entry.amountCents > 0 ? 'in' : 'out',
  );
  const [amount, setAmount] = useState(entry ? centsToInput(Math.abs(entry.amountCents)) : '');
  const [day, setDay] = useState(entry ? String(entry.dayOfMonth) : '');
  const [categoryId, setCategoryId] = useState(entry?.categoryId ?? '');
  const [startText, setStartText] = useState(
    entry?.startMonth ? monthToInput(entry.startMonth) : '',
  );
  const [endText, setEndText] = useState(entry?.endMonth ? monthToInput(entry.endMonth) : '');
  const options = useCategoryOptions(categories, direction === 'in' ? 'INCOME' : 'EXPENSE');
  const magnitude = parseMoneyInput(amount);
  const amountCents =
    magnitude === null ? null : Math.abs(magnitude) * (direction === 'in' ? 1 : -1);
  const startMonth = parseMonthInput(startText);
  const endMonth = parseMonthInput(endText);
  const monthsInvalid = (startText !== '' && !startMonth) || (endText !== '' && !endMonth);

  const done = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.recurring() });
    await queryClient.invalidateQueries({ queryKey: ['finance', 'forecast'] });
    onClose();
  };
  const save = useMutation({
    mutationFn: () => {
      const body = { name, amountCents: amountCents ?? 0, dayOfMonth: Number(day) };
      if (entry) {
        return apiClient.updateRecurring(entry.id, {
          ...body,
          categoryId: categoryId || null,
          startMonth,
          endMonth,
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

  return (
    <Sheet open title={t('forecast.recurringForm')} onClose={onClose}>
      <TextField
        label={t('forecast.fields.name')}
        value={name}
        onChangeText={setName}
        error={fields.name}
      />
      <SelectField
        label={t('forecast.fields.direction')}
        value={direction}
        options={[
          { value: 'out', label: t('forecast.fields.expense') },
          { value: 'in', label: t('forecast.fields.income') },
        ]}
        onChange={(value) => setDirection(value as 'in' | 'out')}
      />
      <TextField
        label={t('forecast.fields.amount')}
        keyboardType="decimal-pad"
        value={amount}
        onChangeText={setAmount}
        error={fields.amountCents}
      />
      <TextField
        label={t('forecast.fields.day')}
        keyboardType="number-pad"
        value={day}
        onChangeText={(value) => setDay(value.replace(/\D/g, '').slice(0, 2))}
        error={fields.dayOfMonth}
      />
      <SelectField
        label={t('forecast.fields.category')}
        value={categoryId}
        options={[{ value: '', label: '—' }, ...options]}
        onChange={setCategoryId}
      />
      <TextField
        label={t('forecast.fields.startMonth')}
        keyboardType="number-pad"
        placeholder="MM/AAAA"
        value={startText}
        onChangeText={(value) => setStartText(maskMonthInput(value))}
      />
      <TextField
        label={t('forecast.fields.endMonth')}
        keyboardType="number-pad"
        placeholder="MM/AAAA"
        value={endText}
        onChangeText={(value) => setEndText(maskMonthInput(value))}
      />
      {save.isError && Object.keys(fields).length === 0 ? (
        <Notice tone="danger">{errorMessage(t, save.error)}</Notice>
      ) : null}
      <Button
        loading={save.isPending}
        disabled={!name.trim() || !amountCents || !day || monthsInvalid}
        onPress={() => save.mutate()}
      >
        {t('common.save')}
      </Button>
      {entry ? (
        <Button variant="danger" loading={remove.isPending} onPress={() => remove.mutate()}>
          {t('common.delete')}
        </Button>
      ) : null}
    </Sheet>
  );
}
