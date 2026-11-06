import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Check, FileUp, Landmark, LogOut, Plus, Settings, Tags } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { Cover, PhotoAvatar } from '@/components/photo';

import {
  Button,
  Card,
  Col,
  Divider,
  NavRow,
  Notice,
  Row,
  Screen,
  SectionLabel,
  Sheet,
  Text,
  TextField,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

type Item = { href: string; label: string; icon: typeof Landmark };

function Group({ label, items }: { label: string; items: readonly Item[] }) {
  return (
    <Col gap={space[2]}>
      <SectionLabel>{label}</SectionLabel>
      <Card gap={0} style={{ paddingVertical: space[1] }}>
        {items.map((item, index) => (
          <View key={item.href}>
            {index > 0 ? <Divider /> : null}
            <NavRow icon={item.icon} label={item.label} onPress={() => router.push(item.href)} />
          </View>
        ))}
      </Card>
    </Col>
  );
}

/** Creates another household, then opens it. */
function NewHouseholdSheet({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (workspaceId: string) => void;
}) {
  const t = useT();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => apiClient.createWorkspace(name),
    onSuccess: (workspace) => {
      onCreated(workspace.id);
      onClose();
    },
  });
  return (
    <Sheet open title={t('settings.newHousehold')} onClose={onClose}>
      <Text color="inkMuted">{t('settings.newHouseholdBody')}</Text>
      <TextField
        label={t('auth.fields.workspaceName')}
        value={name}
        autoFocus
        onChangeText={setName}
      />
      {create.isError ? <Notice tone="danger">{errorMessage(t, create.error)}</Notice> : null}
      <Button loading={create.isPending} disabled={!name.trim()} onPress={() => create.mutate()}>
        {t('settings.createHousehold')}
      </Button>
    </Sheet>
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
  const [creatingHousehold, setCreatingHousehold] = useState(false);
  const { colors } = useTheme();
  const workspaces = me.data?.workspaces ?? [];
  const user = me.data?.user;
  return (
    <Screen>
      <Card>
        <Row gap={space[3]}>
          <PhotoAvatar
            name={user?.name || user?.email || ''}
            imageId={user?.avatarId ?? null}
            size={44}
          />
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
        <SectionLabel>{t('nav.households')}</SectionLabel>
        {workspaces.map((workspace) => {
          const active = workspace.id === me.data?.workspace?.id;
          return (
            <Pressable
              key={workspace.id}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              disabled={active || switchWorkspace.isPending}
              onPress={() => switchWorkspace.mutate(workspace.id)}
            >
              <Row gap={space[3]}>
                {/* The banner as a thumbnail, the household photo on top of it. */}
                <Cover
                  imageId={workspace.coverId}
                  style={{
                    width: 72,
                    height: 44,
                    borderRadius: radius.sm,
                    justifyContent: 'flex-end',
                    padding: 4,
                  }}
                >
                  <PhotoAvatar name={workspace.name} imageId={workspace.avatarId} size={26} ring />
                </Cover>
                <Text style={{ flex: 1 }} numberOfLines={1}>
                  {workspace.name}
                </Text>
                {active ? <Check size={18} color={colors.brand} /> : null}
              </Row>
            </Pressable>
          );
        })}
        <Row>
          <Button variant="ghost" size="sm" icon={Plus} onPress={() => setCreatingHousehold(true)}>
            {t('nav.createHousehold')}
          </Button>
        </Row>
      </Card>
      {creatingHousehold ? (
        <NewHouseholdSheet
          onClose={() => setCreatingHousehold(false)}
          onCreated={(workspaceId) => switchWorkspace.mutate(workspaceId)}
        />
      ) : null}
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
