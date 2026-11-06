import { notificationsQueryOptions } from '@facilitu/api-client';
import { radius, space } from '@facilitu/tokens';
import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Bell, Eye, EyeOff } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { apiClient } from '../lib/api';
import { useHideValues } from '../lib/hide-values-context';
import { useT } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { IconButton, Row, Text } from './ui';

/** "Ocultar valores" and the alerts bell, reachable from every main screen. */
export function HeaderActions() {
  const t = useT();
  const { colors } = useTheme();
  const { hidden, toggle } = useHideValues();
  const notifications = useQuery(notificationsQueryOptions(apiClient));
  const unread = notifications.data?.unreadCount ?? 0;
  return (
    <Row gap={space[1]} style={{ paddingRight: space[2] }}>
      <IconButton
        icon={hidden ? EyeOff : Eye}
        label={hidden ? t('nav.showValues') : t('nav.hideValues')}
        onPress={toggle}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          unread > 0 ? t('notifications.unread', { count: unread }) : t('nav.notifications')
        }
        hitSlop={8}
        onPress={() => router.push('/notifications')}
        style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}
      >
        <Bell size={20} color={colors.inkMuted} strokeWidth={1.75} />
        {unread > 0 ? (
          <View
            style={{
              position: 'absolute',
              top: 0,
              right: 0,
              minWidth: 16,
              paddingHorizontal: 4,
              borderRadius: radius.full,
              backgroundColor: colors.danger,
              alignItems: 'center',
            }}
          >
            <Text
              variant="caption"
              color="onDanger"
              tabular
              style={{ fontSize: 10, lineHeight: 15 }}
            >
              {unread > 99 ? '99+' : unread}
            </Text>
          </View>
        ) : null}
      </Pressable>
    </Row>
  );
}
