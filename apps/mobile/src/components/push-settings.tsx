import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { Linking } from 'react-native';

import { apiClient } from '../lib/api';
import { errorMessage, useT } from '../lib/i18n';
import { pushAvailable, registerThisDevice, unregisterThisDevice } from '../lib/push';
import { Button, Card, CheckRow, Notice, Text } from './ui';

/** The person's choice about alerts on their phones, and this phone's permission state. */
export function PushSettings() {
  const t = useT();
  const queryClient = useQueryClient();
  const me = useQuery(meQueryOptions(apiClient));
  const available = pushAvailable();
  const permission = useQuery({
    queryKey: ['push-permission'],
    queryFn: () => Notifications.getPermissionsAsync(),
    enabled: available,
  });
  const save = useMutation({
    mutationFn: async (notifyByPush: boolean) => {
      if (notifyByPush) await registerThisDevice({ ask: true });
      else await unregisterThisDevice();
      return apiClient.updatePreferences({ notifyByPush });
    },
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await permission.refetch();
    },
  });
  if (!me.data) return null;
  const denied = permission.data?.status === Notifications.PermissionStatus.DENIED;
  return (
    <Card>
      <Text variant="heading">{t('settings.push.title')}</Text>
      <Text color="inkMuted">{t('settings.push.body')}</Text>
      {available ? (
        <CheckRow
          label={t('settings.push.toggle')}
          value={me.data.user.notifyByPush}
          onChange={(value) => save.mutate(value)}
        />
      ) : (
        <Notice tone="warning">{t('settings.push.unavailable')}</Notice>
      )}
      {denied && me.data.user.notifyByPush ? (
        <Notice
          tone="warning"
          action={
            <Button variant="secondary" size="sm" onPress={() => void Linking.openSettings()}>
              {t('settings.push.openSettings')}
            </Button>
          }
        >
          {t('settings.push.denied')}
        </Notice>
      ) : null}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </Card>
  );
}
