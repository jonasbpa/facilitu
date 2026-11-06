import { netWorthQueryOptions } from '@facilitu/api-client';
import { formatMonth } from '@facilitu/i18n';
import { useQuery } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { ArrowDownLeft, ArrowUpRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { ChartFrame, LineChart, LineTable } from '../../components/charts';
import { StatTile } from '../../components/stat-tile';
import { Amount } from '../../components/money';
import { Card, Loading, Notice, PageHeader } from '../../components/ui';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_app/net-worth')({
  component: NetWorthPage,
});

function NetWorthPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const netWorth = useQuery(netWorthQueryOptions(apiClient));

  if (netWorth.isPending) return <Loading />;
  if (netWorth.isError) return <Notice tone="danger">{errorMessage(t, netWorth.error)}</Notice>;
  const data = netWorth.data;
  const points = data.history.map((point) => ({
    key: point.month,
    label: formatMonth(point.month, 'short'),
    value: point.netCents,
  }));

  return (
    <>
      <PageHeader title={t('netWorth.title')} />
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <Card className="flex flex-col justify-center gap-1">
          <span className="text-body-strong text-ink-muted">{t('netWorth.net')}</span>
          <Amount cents={data.netCents} display />
          <p className="text-caption text-ink-muted normal-case">{t('netWorth.privateNote')}</p>
        </Card>
        <dl className="contents">
          <StatTile
            icon={ArrowDownLeft}
            tone="positive"
            label={t('netWorth.assets')}
            value={<Amount cents={data.assetsCents} size="heading" />}
          />
          <StatTile
            icon={ArrowUpRight}
            tone="neutral"
            label={t('netWorth.liabilities')}
            value={<Amount cents={data.liabilitiesCents} size="heading" />}
          />
        </dl>
      </div>
      <Card>
        <ChartFrame
          title={t('netWorth.history')}
          table={
            <LineTable
              points={points}
              firstColumn={t('charts.month')}
              valueColumn={t('netWorth.net')}
            />
          }
        >
          {points.length > 1 ? (
            <LineChart points={points} label={t('netWorth.history')} />
          ) : (
            <p className="text-ink-muted">{t('netWorth.historyEmpty')}</p>
          )}
        </ChartFrame>
      </Card>
      <Card>
        <h2 className="text-heading">{t('netWorth.byType')}</h2>
        <table className="mt-2 w-full text-left">
          <thead className="text-caption text-ink-muted uppercase">
            <tr>
              <th className="py-2 font-medium">{t('accounts.fields.type')}</th>
              <th className="py-2 text-right font-medium">{t('netWorth.assets')}</th>
              <th className="py-2 text-right font-medium">{t('netWorth.liabilities')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {data.byType.map((row) => (
              <tr key={row.type}>
                <td className="py-2">{t(`accounts.types.${row.type}`)}</td>
                <td className="py-2 text-right">
                  <Amount cents={row.assetsCents} />
                </td>
                <td className="py-2 text-right">
                  <Amount cents={row.liabilitiesCents} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
