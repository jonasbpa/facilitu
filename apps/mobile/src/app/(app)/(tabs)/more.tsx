import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { FileUp, Landmark, LogOut, Settings, Tags } from 'lucide-react-native';
import { View } from 'react-native';

import {
  Avatar,
  Button,
  Card,
  Col,
  Divider,
  NavRow,
  Row,
  Screen,
  SectionLabel,
  SelectField,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useT } from '@/lib/i18n';

type Item = { href: string; label: string; icon: typeof Landmark };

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

/** Who is signed in, the household, and the remaining screens grouped like the web's sidebar. */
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
  const workspaces = me.data?.workspaces ?? [];
  const user = me.data?.user;
  return (
    <Screen>
      <Card>
        <Row gap={space[3]}>
          <Avatar name={user?.name || user?.email || ''} size={44} />
          <Col gap={2} style={{ flex: 1 }}>
            <Text variant="bodyStrong" numberOfLines={1}>
              {user?.name}
            </Text>
            <Text variant="caption" color="inkMuted" numberOfLines={1}>
              {user?.email}
            </Text>
          </Col>
        </Row>
        <Divider />
        {workspaces.length > 1 ? (
          <SelectField
            label={t('nav.household')}
            value={me.data?.workspace?.id ?? ''}
            options={workspaces.map((workspace) => ({
              value: workspace.id,
              label: workspace.name,
            }))}
            onChange={(value) => switchWorkspace.mutate(value)}
          />
        ) : (
          <Row gap={space[3]}>
            <Avatar name={me.data?.workspace?.name ?? ''} size={28} />
            <Text style={{ flex: 1 }} numberOfLines={1}>
              {me.data?.workspace?.name}
            </Text>
          </Row>
        )}
      </Card>
      <Group
        label={t('nav.groups.money')}
        items={[{ href: '/accounts', label: t('nav.accounts'), icon: Landmark }]}
      />
      <Group
        label={t('nav.groups.setup')}
        items={[
          { href: '/categories', label: t('nav.categories'), icon: Tags },
          { href: '/import', label: t('nav.import'), icon: FileUp },
          { href: '/settings', label: t('nav.settings'), icon: Settings },
        ]}
      />
      <Button
        variant="dangerGhost"
        icon={LogOut}
        loading={logout.isPending}
        onPress={() => logout.mutate()}
      >
        {t('nav.logout')}
      </Button>
    </Screen>
  );
}
