import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { FileUp, Landmark, LogOut, MessageCircle, Settings, Tags } from 'lucide-react-native';
import { View } from 'react-native';

import { Button, Card, Col, Divider, NavRow, Screen, SelectField, Text } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useT } from '@/lib/i18n';

export default function More() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const logout = useMutation({
    mutationFn: () => apiClient.logout(),
    onSettled: () => queryClient.clear(),
  });
  const switchWorkspace = useMutation({
    mutationFn: (workspaceId: string) => apiClient.switchWorkspace(workspaceId),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    },
  });
  const items = [
    { href: '/accounts', label: t('nav.accounts'), icon: Landmark },
    { href: '/assistant', label: t('nav.assistant'), icon: MessageCircle },
    { href: '/categories', label: t('nav.categories'), icon: Tags },
    { href: '/import', label: t('nav.import'), icon: FileUp },
    { href: '/settings', label: t('nav.settings'), icon: Settings },
  ] as const;
  const workspaces = me.data?.workspaces ?? [];
  return (
    <Screen>
      {workspaces.length > 1 ? (
        <SelectField
          label={t('nav.household')}
          value={me.data?.workspace?.id ?? ''}
          options={workspaces.map((workspace) => ({ value: workspace.id, label: workspace.name }))}
          onChange={(value) => switchWorkspace.mutate(value)}
        />
      ) : (
        <Text variant="caption" color="inkMuted" upper>
          {me.data?.workspace?.name}
        </Text>
      )}
      <Card gap={0}>
        {items.map((item, index) => (
          <View key={item.href}>
            {index > 0 ? <Divider /> : null}
            <NavRow icon={item.icon} label={item.label} onPress={() => router.push(item.href)} />
          </View>
        ))}
      </Card>
      <Col gap={space[2]}>
        <Text variant="caption" color="inkMuted" numberOfLines={1}>
          {me.data?.user.email}
        </Text>
        <Button
          variant="secondary"
          icon={LogOut}
          loading={logout.isPending}
          onPress={() => logout.mutate()}
        >
          {t('nav.logout')}
        </Button>
      </Col>
    </Screen>
  );
}
