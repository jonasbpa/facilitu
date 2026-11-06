import { space } from '@facilitu/tokens';
import { router } from 'expo-router';
import {
  ChartLine,
  FileText,
  Gauge,
  MessageCircle,
  Receipt,
  Scale,
  Target,
} from 'lucide-react-native';
import { View } from 'react-native';

import { Card, Col, Divider, NavRow, Screen, SectionLabel } from '@/components/ui';
import { useT } from '@/lib/i18n';

type Item = { href: string; label: string; icon: typeof Gauge };

function Group({ label, items }: { label: string; items: readonly Item[] }) {
  return (
    <Col gap={space[2]}>
      <SectionLabel>{label}</SectionLabel>
      <Card gap={0} style={{ paddingVertical: space[1] }}>
        {items.map((item, index) => (
          <View key={item.href}>
            {index > 0 ? <Divider /> : null}
            <NavRow
              icon={item.icon}
              label={item.label}
              onPress={() => router.push(item.href)}
            />
          </View>
        ))}
      </Card>
    </Col>
  );
}

/** Planning and analysis screens, grouped like the web's sidebar. */
export default function Plan() {
  const t = useT();
  return (
    <Screen>
      <Group
        label={t('nav.groups.planning')}
        items={[
          { href: '/budgets', label: t('nav.budgets'), icon: Gauge },
          { href: '/goals', label: t('nav.goals'), icon: Target },
          { href: '/forecast', label: t('nav.forecast'), icon: ChartLine },
          { href: '/net-worth', label: t('nav.netWorth'), icon: Scale },
        ]}
      />
      <Group
        label={t('nav.groups.insights')}
        items={[
          { href: '/report', label: t('nav.report'), icon: FileText },
          { href: '/irpf', label: t('nav.irpf'), icon: Receipt },
          { href: '/assistant', label: t('nav.assistant'), icon: MessageCircle },
        ]}
      />
    </Screen>
  );
}
