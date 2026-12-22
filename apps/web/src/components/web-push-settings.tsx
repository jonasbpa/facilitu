import { meQueryOptions, queryKeys } from '@facilitu/api-client';
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useId } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { errorMessage } from '../lib/errors';
import {
  disableWebPush,
  enableWebPush,
  needsInstallForPush,
  testWebPush,
  webPushEnabled,
  webPushSupported,
} from '../lib/web-push';
import { Switch } from './form';
import { SettingRow, SettingsSection } from './settings-layout';
import { Button, Notice } from './ui';

const STATE_KEY = ['web-push-state'];

/** This browser's alerts. Hidden when the server has no VAPID keys, since nothing would arrive. */
export function WebPushSettings() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const id = useId();
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const supported = webPushSupported();
  const publicKey = useQuery({
    queryKey: ['web-push-key'],
    queryFn: ({ signal }) => apiClient.getWebPushKey(signal),
    staleTime: 60_000,
  });
  const enabled = useQuery({
    queryKey: [...STATE_KEY, publicKey.data ?? null, me.user.id],
    queryFn: () => (publicKey.data ? webPushEnabled(publicKey.data) : false),
    enabled: supported && Boolean(publicKey.data),
  });
  const save = useMutation({
    mutationFn: async ({
      permission,
    }: {
      /** Asked inside the tap: iOS refuses a request made after anything asynchronous. */
      permission: Promise<NotificationPermission> | null;
    }) => {
      if (!permission) {
        await disableWebPush();
        return;
      }
      if ((await permission) !== 'granted' || !publicKey.data) return;
      await enableWebPush(publicKey.data);
      if (!me.user.notifyByPush) {
        queryClient.setQueryData(
          queryKeys.me(),
          await apiClient.updatePreferences({ notifyByPush: true }),
        );
      }
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: STATE_KEY }),
  });
  const test = useMutation({
    mutationFn: testWebPush,
    onSettled: () => queryClient.invalidateQueries({ queryKey: STATE_KEY }),
  });

  const denied = supported && Notification.permission === 'denied';
  const androidBrowser =
    /Android/i.test(navigator.userAgent) && !matchMedia('(display-mode: standalone)').matches;
  return (
    <SettingsSection title={t('settings.webPush.title')} description={t('settings.push.body')}>
      {androidBrowser ? (
        <p className="text-sm text-ink-muted">{t('settings.webPush.androidInstall')}</p>
      ) : null}
      {supported && publicKey.data ? (
        <SettingRow label={t('settings.webPush.toggle')} htmlFor={id}>
          <Switch
            id={id}
            checked={me.user.notifyByPush && enabled.data === true}
            disabled={save.isPending || enabled.isPending || denied}
            onCheckedChange={(checked) =>
              save.mutate({ permission: checked ? Notification.requestPermission() : null })
            }
          />
        </SettingRow>
      ) : !supported ? (
        <Notice tone="warning">
          {needsInstallForPush()
            ? t('settings.webPush.install')
            : t('settings.webPush.unavailable')}
        </Notice>
      ) : publicKey.isError ? (
        <Notice tone="danger">{errorMessage(t, publicKey.error)}</Notice>
      ) : publicKey.isPending ? null : (
        <Notice tone="warning">{t('settings.webPush.notConfigured')}</Notice>
      )}
      {denied ? <Notice tone="warning">{t('settings.webPush.denied')}</Notice> : null}
      {enabled.isError ? (
        <Notice tone="warning">{t('settings.webPush.linkUnavailable')}</Notice>
      ) : null}
      {me.user.notifyByPush && enabled.data === true && !denied ? (
        <Button variant="secondary" disabled={test.isPending} onClick={() => test.mutate()}>
          {t('settings.webPush.test')}
        </Button>
      ) : null}
      {test.isSuccess ? (
        <Notice tone={test.data ? 'positive' : 'warning'}>
          {t(test.data ? 'settings.webPush.testAccepted' : 'settings.webPush.testFailed')}
        </Notice>
      ) : null}
      {test.isError ? <Notice tone="danger">{errorMessage(t, test.error)}</Notice> : null}
      {save.isError ? <Notice tone="danger">{errorMessage(t, save.error)}</Notice> : null}
    </SettingsSection>
  );
}
