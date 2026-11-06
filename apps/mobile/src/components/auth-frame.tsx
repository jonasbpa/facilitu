import { space } from '@facilitu/tokens';
import type { ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { Card, Col, Text } from './ui';

/** The signed-out pages: wordmark, tagline and one card. */
export function AuthFrame({ title, children }: { title: string; children: ReactNode }) {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.surface }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: 'center',
          padding: space[4],
          paddingTop: insets.top + space[6],
          paddingBottom: insets.bottom + space[6],
          gap: space[6],
        }}
      >
        <Col gap={space[2]}>
          {/* Wordmark until a logo exists: Bricolage Grotesque 700 in brand. */}
          <Text variant="displayBalance" color="brand" style={{ fontSize: 34 }}>
            {t('app.name')}
          </Text>
          <Text color="inkMuted">{t('app.tagline')}</Text>
        </Col>
        <Card gap={space[4]}>
          <Text variant="heading">{title}</Text>
          {children}
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
