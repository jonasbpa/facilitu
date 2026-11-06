import { router } from 'expo-router';
import { ChartLine, FileText, Gauge, Receipt, Scale, Target } from 'lucide-react-native';
import { View } from 'react-native';

import { Card, Divider, NavRow, Screen } from '@/components/ui';
import { useT } from '@/lib/i18n';

export default function Plan() {
  const t = useT();
  const items = [
    { href: '/budgets', label: t('nav.budgets'), icon: Gauge },
    { href: '/goals', label: t('nav.goals'), icon: Target },
    { href: '/forecast', label: t('nav.forecast'), icon: ChartLine },
    { href: '/net-worth', label: t('nav.netWorth'), icon: Scale },
    { href: '/report', label: t('nav.report'), icon: FileText },
    { href: '/irpf', label: t('nav.irpf'), icon: Receipt },
  ] as const;
  return (
    <Screen>
      <Card gap={0}>
        {items.map((item, index) => (
          <View key={item.href}>
            {index > 0 ? <Divider /> : null}
            <NavRow icon={item.icon} label={item.label} onPress={() => router.push(item.href)} />
          </View>
        ))}
      </Card>
    </Screen>
  );
}
