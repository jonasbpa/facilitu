import { meQueryOptions } from '@facilitu/api-client';
import type { Role } from '@facilitu/contracts';
import { space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Platform, View } from 'react-native';

import { AssistantBubble } from '@/components/assistant-bubble';
import { Button, Col, ErrorNotice, Loading, Notice } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';
import { usePushNotifications } from '@/lib/push';
import { useRealtime } from '@/lib/realtime';
import { RealtimeStatusContext } from '@/lib/realtime-status';
import { faces, useTheme } from '@/lib/theme';

/** Apart from the shell because the browser preview has no notifications module to call. */
function PushBridge() {
  usePushNotifications();
  return null;
}

function Shell({
  workspaceId,
  userId,
  role,
}: {
  workspaceId: string | null;
  userId: string;
  role: Role | null;
}) {
  const { colors } = useTheme();
  const syncing = useRealtime(workspaceId, userId);
  return (
    <RealtimeStatusContext value={syncing}>
      {Platform.OS === 'web' ? null : <PushBridge />}
      <View style={{ flex: 1 }}>
        <Stack
          screenOptions={{
            headerStyle: { backgroundColor: colors.surface },
            headerTintColor: colors.ink,
            headerTitleStyle: { fontFamily: faces.semibold, fontSize: 18 },
            headerShadowVisible: false,
            contentStyle: { backgroundColor: colors.surface },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        </Stack>
        <AssistantBubble key={workspaceId} role={role} />
      </View>
    </RealtimeStatusContext>
  );
}

/** Everything behind the login. A failed load keeps the session: phones are often offline. */
export default function AppLayout() {
  const t = useT();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const logout = useMutation({
    mutationFn: () => apiClient.logout(),
    onSettled: () => queryClient.clear(),
  });

  if (me.data?.workspace) {
    return (
      <Shell
        workspaceId={me.data.workspace.id}
        userId={me.data.user.id}
        role={me.data.workspace.role}
      />
    );
  }
  return (
    <View
      style={{
        flex: 1,
        justifyContent: 'center',
        padding: space[4],
        backgroundColor: colors.surface,
      }}
    >
      {me.isPending ? <Loading /> : null}
      {me.isError ? (
        <ErrorNotice message={errorMessage(t, me.error)} onRetry={() => void me.refetch()} />
      ) : null}
      {me.data ? (
        <Col gap={space[3]}>
          <Notice tone="warning">{t('errors:NO_WORKSPACE')}</Notice>
          <Button variant="secondary" loading={logout.isPending} onPress={() => logout.mutate()}>
            {t('nav.logout')}
          </Button>
        </Col>
      ) : null}
    </View>
  );
}
