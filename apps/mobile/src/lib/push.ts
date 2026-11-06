import { meQueryOptions } from '@facilitu/api-client';
import { useQuery } from '@tanstack/react-query';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { apiClient } from './api';
import { i18n } from './i18n';

const CHANNEL_ID = 'alerts';

/** Push needs a real device with a build tied to an EAS project (ADR 0014). */
export function pushAvailable(): boolean {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  return Platform.OS !== 'web' && Device.isDevice && Boolean(extra?.eas?.projectId);
}

async function expoToken(): Promise<string> {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined;
  const { data } = await Notifications.getExpoPushTokenAsync({
    ...(extra?.eas?.projectId ? { projectId: extra.eas.projectId } : {}),
  });
  return data;
}

/** Android delivers through a named channel; the worker sends to this one. */
async function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync(CHANNEL_ID, {
    name: i18n.t('mobile.alertsChannel'),
    importance: Notifications.AndroidImportance.HIGH,
  });
}

/** Sends this phone's token to the API. Asks for permission only when `ask` is true. */
export async function registerThisDevice({ ask }: { ask: boolean }): Promise<boolean> {
  if (!pushAvailable()) return false;
  await ensureChannel();
  let { status } = await Notifications.getPermissionsAsync();
  if (status !== Notifications.PermissionStatus.GRANTED && ask) {
    ({ status } = await Notifications.requestPermissionsAsync());
  }
  if (status !== Notifications.PermissionStatus.GRANTED) return false;
  await apiClient.registerPushDevice({
    token: await expoToken(),
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
  });
  return true;
}

export async function unregisterThisDevice(): Promise<void> {
  if (!pushAvailable()) return;
  await apiClient.removePushDevice(await expoToken());
}

/**
 * While signed in: keeps the token current (it can change, and each session must claim it, since
 * signing out stops its messages) and opens the screen a tapped message points to.
 */
export function usePushNotifications(): void {
  const me = useQuery(meQueryOptions(apiClient));
  const wanted = me.data?.user.notifyByPush ?? false;
  const response = Notifications.useLastNotificationResponse();

  useEffect(() => {
    // Asks once the person is inside the app; afterwards the system remembers the answer.
    if (wanted) void registerThisDevice({ ask: true }).catch(() => undefined);
  }, [wanted]);

  const url = response?.notification.request.content.data?.url;
  useEffect(() => {
    if (typeof url === 'string' && url.startsWith('/')) router.push(url);
  }, [url]);
}
