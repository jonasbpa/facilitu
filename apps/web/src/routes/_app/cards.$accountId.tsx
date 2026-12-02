import { cardQueryOptions, categoriesQueryOptions } from '@facilitu/api-client';
import type { CreditCardBill } from '@facilitu/contracts';
import { addDays, todayIn } from '@facilitu/domain';
import { formatDate, formatMoney, formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';

import { apiClient } from '../../api';
import { BillStatusPill } from '../../components/bills';
import { BarList, Meter } from '../../components/charts';
import { Amount } from '../../components/money';
import { Card, Loading, Notice, PageHeader } from '../../components/ui';
import { useCategoryName } from '../../lib/category-name';
import { cx, focusRing } from '../../lib/cx';
import { useHideValues } from '../../lib/hide-values-context';

export const Route = createFileRoute('/_app/cards/$accountId')({
  validateSearch: z.object({ bill: z.string().optional() }),
  component: CardPage,
});

const textLink = cx('rounded-sm text-link underline underline-offset-4', focusRing);

function CardPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { accountId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const detail = useQuery(cardQueryOptions(apiClient, accountId));
  const categories = useQuery(categoriesQueryOptions(apiClient));
  const categoryName = useCategoryName();
  const { hidden } = useHideValues();

  if (detail.isPending) return <Loading />;
  if (detail.isError) return <Notice tone="danger">{t('errors:NOT_FOUND')}</Notice>;
  const { summary, bills, installments } = detail.data;
  const openMonth = summary.openBill?.month;
  const selected =
    bills.find((bill) => bill.month === search.bill) ??
    bills.find((bill) => bill.month === openMonth) ??
    bills.at(-1);

  const back = (
    <Link to="/cards" className={cx(textLink, 'inline-flex items-center gap-1')}>
      <ArrowLeft aria-hidden className="size-4" />
      {t('cards.back')}
    </Link>
  );

  return (
    <>
      {back}
      <PageHeader title={summary.account.name} />
      {!summary.configured ? <Notice tone="warning">{t('cards.notConfigured')}</Notice> : null}

      {bills.length > 0 ? (
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('cards.billsTitle')}</h2>
          <ol className="flex gap-2 overflow-x-auto pb-1">
            {bills.map((bill) => (
              <li key={bill.month}>
                <button
                  type="button"
                  aria-pressed={bill.month === selected?.month}
                  onClick={() => void navigate({ search: { bill: bill.month }, replace: true })}
                  className={cx(
                    'flex min-w-28 flex-col items-start gap-1 rounded-md border border-line px-3 py-2 text-left',
                    'aria-pressed:border-brand aria-pressed:bg-brand-soft',
                    focusRing,
                  )}
                >
                  <span className="text-caption text-ink-muted uppercase">
                    {formatMonth(bill.month, 'short')}
                  </span>
                  <Amount cents={bill.totalCents} />
                  <BillStatusPill status={bill.status} />
                </button>
              </li>
            ))}
          </ol>
        </Card>
      ) : null}

      {selected ? <BillDetail bill={selected} accountId={accountId} /> : null}

      {selected && selected.byCategory.length > 0 ? (
        <Card className="flex flex-col gap-3">
          <h2 className="text-heading">{t('cards.byCategory')}</h2>
          <BarList
            items={selected.byCategory
              .filter((entry) => entry.totalCents > 0)
              .map((entry) => {
                const category = categories.data?.find((c) => c.id === entry.categoryId);
                return {
                  key: entry.categoryId ?? 'none',
                  label: categoryName(category),
                  value: entry.totalCents,
                  markClass: 'bg-brand',
                };
              })}
          />
        </Card>
      ) : null}

      <Card className="flex flex-col gap-3">
        <h2 className="text-heading">{t('cards.installmentsTitle')}</h2>
        {installments.length === 0 ? (
          <p className="text-ink-muted">{t('cards.noInstallments')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line">
            {installments.map((plan) => (
              <li key={plan.key} className="flex flex-col gap-2 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-body-strong">{plan.description}</span>
                  <span className="shrink-0 text-caption text-ink-muted normal-case">
                    {t('cards.installmentProgress', {
                      paid: plan.paidInstallments,
                      total: plan.totalInstallments,
                    })}
                  </span>
                </div>
                <Meter
                  value={plan.paidInstallments}
                  max={plan.totalInstallments}
                  tone="brand"
                  label={t('cards.installmentProgress', {
                    paid: plan.paidInstallments,
                    total: plan.totalInstallments,
                  })}
                />
                <div className="flex flex-wrap justify-between gap-2 text-caption text-ink-muted normal-case">
                  <span>
                    {t('cards.installmentEach', {
                      amount: formatMoney(plan.installmentCents, { hidden }),
                    })}
                  </span>
                  <span>
                    {t('cards.remaining', { amount: formatMoney(plan.remainingCents, { hidden }) })}{' '}
                    · {t('cards.endsIn', { month: formatMonth(plan.lastBillMonth, 'long') })}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function BillDetail({ bill, accountId }: { bill: CreditCardBill; accountId: string }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const rows: { label: string; cents: number | null }[] = [
    { label: t('cards.paid'), cents: bill.status === 'FUTURE' ? null : bill.paidCents },
    { label: t('cards.minimum'), cents: bill.minimumPaymentCents },
    { label: t('cards.installmentsInBill'), cents: bill.installmentsCents },
    { label: t('cards.charges'), cents: bill.financeChargesCents || null },
  ];
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-heading">
            {t('cards.bill', { month: formatMonth(bill.month, 'long') })}
          </h2>
          <p className="text-ink-muted">
            {t('cards.period', {
              from: formatDate(bill.startDate, 'list'),
              to: formatDate(addDays(bill.closingDate, -1), 'list'),
            })}{' '}
            ·{' '}
            {t(bill.dueDate < todayIn() ? 'cards.duePast' : 'cards.dueOn', {
              date: formatDate(bill.dueDate, 'sentence'),
            })}
          </p>
        </div>
        <BillStatusPill status={bill.status} />
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-caption text-ink-muted uppercase">{t('cards.total')}</span>
        <Amount cents={bill.totalCents} display />
        <span className="text-caption text-ink-muted normal-case">
          {bill.source === 'PROVIDER'
            ? t('cards.fromBank')
            : bill.source === 'PROJECTED'
              ? t('cards.projected')
              : bill.pendingInstallmentsCents > 0
                ? t('cards.estimatedHint')
                : t('cards.derived')}
        </span>
      </div>
      <dl className="grid gap-3 sm:grid-cols-2">
        {rows
          .filter((row) => row.cents !== null)
          .map((row) => (
            <div key={row.label} className="flex items-baseline justify-between gap-3">
              <dt className="text-ink-muted">{row.label}</dt>
              <dd>
                <Amount cents={row.cents ?? 0} />
              </dd>
            </div>
          ))}
      </dl>
      {bill.status !== 'FUTURE' ? (
        <Link
          to="/transactions"
          search={{ accountId, from: bill.startDate, to: addDays(bill.closingDate, -1) }}
          className={textLink}
        >
          {t('cards.seeTransactions')}
        </Link>
      ) : null}
    </Card>
  );
}
