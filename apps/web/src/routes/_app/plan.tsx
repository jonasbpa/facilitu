import { createFileRoute } from '@tanstack/react-router';
import { ChartLine, FileText, Gauge, MessageCircle, Receipt, Scale, Target } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { NavList } from '../../components/nav-list';
import { PageHeader } from '../../components/ui';

export const Route = createFileRoute('/_app/plan')({
  component: PlanPage,
});

/** The phone's "Planejar" tab: planning and analysis screens, grouped like the sidebar. */
function PlanPage() {
  const { t } = useTranslation('common');
  return (
    <>
      <PageHeader title={t('mobile.plan')} />
      <NavList
        label={t('nav.groups.planning')}
        items={[
          { to: '/budgets', label: t('nav.budgets'), icon: Gauge },
          { to: '/goals', label: t('nav.goals'), icon: Target },
          { to: '/forecast', label: t('nav.forecast'), icon: ChartLine },
          { to: '/net-worth', label: t('nav.netWorth'), icon: Scale },
        ]}
      />
      <NavList
        label={t('nav.groups.insights')}
        items={[
          { to: '/report', label: t('nav.report'), icon: FileText },
          { to: '/irpf', label: t('nav.irpf'), icon: Receipt },
          { to: '/assistant', label: t('nav.assistant'), icon: MessageCircle },
        ]}
      />
    </>
  );
}
