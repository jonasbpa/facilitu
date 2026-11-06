import { Tabs } from 'expo-router';
import type { ColorValue } from 'react-native';
import { ArrowLeftRight, CreditCard, LayoutDashboard, Menu, Target } from 'lucide-react-native';

import { HeaderActions } from '@/components/header-actions';
import { useT } from '@/lib/i18n';
import { faces, useTheme } from '@/lib/theme';

function tabIcon(Icon: typeof Menu) {
  return function TabIcon({ color }: { color: ColorValue }) {
    return <Icon size={22} color={color} strokeWidth={1.75} />;
  };
}

export default function TabsLayout() {
  const t = useT();
  const { colors } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: colors.surface },
        headerTintColor: colors.ink,
        headerTitleStyle: { fontFamily: faces.semibold, fontSize: 18 },
        headerShadowVisible: false,
        headerRight: () => <HeaderActions />,
        tabBarActiveTintColor: colors.brand,
        tabBarInactiveTintColor: colors.inkMuted,
        tabBarStyle: { backgroundColor: colors.surfaceRaised, borderTopColor: colors.line },
        tabBarLabelStyle: { fontFamily: faces.medium, fontSize: 11 },
        sceneStyle: { backgroundColor: colors.surface },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{ title: t('nav.overview'), tabBarIcon: tabIcon(LayoutDashboard) }}
      />
      <Tabs.Screen
        name="transactions"
        options={{ title: t('nav.transactions'), tabBarIcon: tabIcon(ArrowLeftRight) }}
      />
      <Tabs.Screen
        name="cards"
        options={{ title: t('nav.cards'), tabBarIcon: tabIcon(CreditCard) }}
      />
      <Tabs.Screen name="plan" options={{ title: t('mobile.plan'), tabBarIcon: tabIcon(Target) }} />
      <Tabs.Screen name="more" options={{ title: t('mobile.more'), tabBarIcon: tabIcon(Menu) }} />
    </Tabs>
  );
}
