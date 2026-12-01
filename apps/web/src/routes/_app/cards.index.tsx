import { cardsQueryOptions } from '@facilitu/api-client';
import type { CardSummary, CreditCardBill } from '@facilitu/contracts';
import { addDays, todayIn } from '@facilitu/domain';
import { formatDate, formatMoney, formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { CalendarCheck, CreditCard } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { BillStatusPill } from '../../components/bills';
import { ChartFrame, ColumnChart, ColumnTable, Meter } from '../../components/charts';
import { Amount } from '../../components/money';
import { Card, EmptyState, Loading, Notice, PageHeader } from '../../components/ui';
import { buttonClass } from '../../lib/controls';
import { cx, focusRing } from '../../lib/cx';
import { useHideValues } from '../../lib/hide-values-context';

export const Route = createFileRoute('/_app/cards/')({
  component: CardsPage,
});

const linkButton = buttonClass('primary');

function CardsPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const overview = useQuery(cardsQueryOptions(apiClient));

  if (overview.isPending) return <Loading />;
  if (overview.isError) return <Notice tone="danger">{t('errors:INTERNAL_ERROR')}</Notice>;
  const { cards, commitments } = overview.data;

  if (cards.length === 0) {
    return (
      <>
        <PageHeader title={t('cards.title')} />
        <EmptyState
          title={t('cards.emptyTitle')}
          body={t('cards.emptyBody')}
          actions={
            <Link to="/accounts" className={linkButton}>
              {t('cards.goToAccounts')}
            </Link>
          }
        />
      </>
    );
  }

  const series = [{ key: 'total', label: t('cards.committed'), markClass: 'bg-brand' }];
  const data = commitments.map((commitment) => ({
    key: commitment.month,
    label: formatMonth(commitment.month, 'short'),
    values: { total: commitment.totalCents },
  }));

  return (
    <>
      <PageHeader title={t('cards.title')} />
      <div className="grid gap-6 lg:grid-cols-2">
        {cards.map((card) => (
          <CardTile key={card.account.id} card={card} />
        ))}
      </div>
      <Card>
        <ChartFrame
          title={t('cards.commitmentsTitle')}
          description={t('cards.commitmentsBody')}
          table={<ColumnTable data={data} series={series} firstColumn={t('charts.month')} />}
        >
          {commitments.some((commitment) => commitment.totalCents > 0) ? (
            <ColumnChart data={data} series={series} label={t('cards.commitmentsTitle')} />
          ) : (
            <p className="text-ink-muted">{t('cards.noCommitments')}</p>
          )}
        </ChartFrame>
      </Card>
    </>
  );
}

/** A closed bill still waiting for installments the bank has not posted. */
function isEstimate(bill: CreditCardBill): boolean {
  return bill.status !== 'OPEN' && bill.source === 'DERIVED' && bill.pendingInstallmentsCents > 0;
}

function BillLine({ title, bill }: { title: string; bill: CreditCardBill }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex flex-col gap-1">
        <span className="text-caption text-ink-muted uppercase">{title}</span>
        <span className="text-caption text-ink-muted normal-case">
          {bill.status === 'OPEN'
            ? t('cards.closesOn', { date: formatDate(addDays(bill.closingDate, -1), 'sentence') })
            : t(bill.dueDate < todayIn() ? 'cards.duePast' : 'cards.dueOn', {
                date: formatDate(bill.dueDate, 'sentence'),
              })}
        </span>
        {isEstimate(bill) ? (
          <span className="text-caption text-ink-muted normal-case">{t('cards.estimated')}</span>
        ) : null}
      </div>
      <div className="flex flex-col items-end gap-1">
        <Amount cents={bill.totalCents} />
        <BillStatusPill status={bill.status} />
      </div>
    </div>
  );
}

function CardTile({ card }: { card: CardSummary }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const limit = card.account.creditLimitCents;
  return (
    <Card className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="flex min-w-0 items-center gap-2 text-heading">
          <CreditCard aria-hidden className="size-5 shrink-0 text-ink-muted" strokeWidth={1.75} />
          <span className="truncate">{card.account.name}</span>
        </h2>
        <Link
          to="/cards/$accountId"
          params={{ accountId: card.account.id }}
          className={cx('rounded-sm text-link underline underline-offset-4', focusRing)}
        >
          {t(card.configured ? 'cards.details' : 'cards.detailsInstallments')}
        </Link>
      </div>
      {!card.configured ? <Notice tone="warning">{t('cards.notConfigured')}</Notice> : null}
      {card.openBill ? <BillLine title={t('cards.openBill')} bill={card.openBill} /> : null}
      {card.lastBill ? <BillLine title={t('cards.lastBill')} bill={card.lastBill} /> : null}
      {card.bestPurchaseDay !== null ? (
        <p className="flex items-start gap-2 rounded-sm bg-brand-soft px-3 py-2 text-brand">
          <CalendarCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span>
            {t('cards.bestDay', { day: card.bestPurchaseDay })}{' '}
            {card.daysToPayToday !== null
              ? t('cards.bestDayHint', { count: card.daysToPayToday })
              : null}
          </span>
        </p>
      ) : null}
      <dl className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1">
          <dt className="text-caption text-ink-muted uppercase">{t('cards.committed')}</dt>
          <dd>
            <Amount cents={card.committedCents} />
          </dd>
        </div>
        {card.limitUsedCents !== null ? (
          <div className="flex flex-col gap-1">
            <dt className="text-caption text-ink-muted uppercase">{t('cards.limitUsed')}</dt>
            <dd className="flex flex-col gap-1">
              <span>
                <Amount cents={card.limitUsedCents} />{' '}
                {limit ? (
                  <span className="text-caption text-ink-muted normal-case">
                    {t('cards.limitOf', { limit: formatMoney(limit, { hidden }) })}
                  </span>
                ) : null}
              </span>
              {limit ? (
                <Meter value={card.limitUsedCents} max={limit} label={t('cards.limitUsed')} />
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
    </Card>
  );
}
