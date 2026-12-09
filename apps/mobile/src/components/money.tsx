import type { BillStatus, Category } from '@facilitu/contracts';
import { addMonths } from '@facilitu/domain';
import { formatMoney, formatMonth } from '@facilitu/i18n';
import { space } from '@facilitu/tokens';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';
import { View } from 'react-native';

import { categoryColor, useCategoryName } from '../lib/category';
import { useHideValues } from '../lib/hide-values-context';
import { useT } from '../lib/i18n';
import { useTheme } from '../lib/theme';
import { IconButton, Row, StatusPill, Text } from './ui';

/**
 * A BRL value from integer cents with Facilitu's sign and color rules: incoming money is
 * positive and signed "+", expenses stay ink with a real minus sign, never red.
 */
export function Amount({
  cents,
  signed = false,
  display = false,
  muted = false,
  size = 'amount',
}: {
  cents: number;
  signed?: boolean;
  /** The one headline number of a screen. */
  display?: boolean;
  muted?: boolean;
  /** Type step for non-headline values: list amount (default), tile heading or caption. */
  size?: 'amount' | 'heading' | 'caption';
}) {
  const { hidden } = useHideValues();
  const text = formatMoney(cents, { sign: signed ? 'always' : 'auto', hidden });
  return (
    <Text
      variant={display ? 'displayBalance' : size}
      color={signed && cents > 0 && !hidden ? 'positive' : muted ? 'inkMuted' : 'ink'}
      tabular
      numberOfLines={1}
    >
      {text}
    </Text>
  );
}

/** A transaction's category as a colored dot followed by its name. */
export function CategoryChip({
  category,
  categories,
}: {
  category: Category | undefined;
  categories: readonly Category[];
}) {
  const { colors } = useTheme();
  const name = useCategoryName();
  return (
    <Row gap={6} style={{ flexShrink: 1 }}>
      <View
        style={{
          width: 8,
          height: 8,
          borderRadius: 4,
          ...(category
            ? { backgroundColor: colors[categoryColor(category, categories)] }
            : { borderWidth: 1, borderColor: colors.lineStrong }),
        }}
      />
      <Text variant="caption" color="inkMuted" numberOfLines={1} style={{ flexShrink: 1 }}>
        {name(category)}
      </Text>
    </Row>
  );
}

const billTones = {
  OPEN: 'brand',
  CLOSED: 'warning',
  PAID: 'positive',
  UNCONFIRMED: 'warning',
  FUTURE: 'neutral',
} as const;

/** A bill's state in words on a tinted ground (never color alone). */
export function BillStatusPill({ status }: { status: BillStatus }) {
  const t = useT();
  return <StatusPill tone={billTones[status]}>{t(`cards.status.${status}`)}</StatusPill>;
}

/** Replaces the web's month input: one month back or forward at a time. */
export function MonthStepper({
  month,
  onChange,
  max,
}: {
  month: string;
  onChange: (month: string) => void;
  /** Newest month allowed, when the future makes no sense. */
  max?: string;
}) {
  const t = useT();
  const label = formatMonth(month, 'long');
  const capitalized = label.charAt(0).toUpperCase() + label.slice(1);
  return (
    <Row gap={space[1]} justify="space-between">
      <IconButton
        icon={ChevronLeft}
        label={t('mobile.previousMonth')}
        onPress={() => onChange(addMonths(month, -1))}
      />
      <Text variant="bodyStrong">{capitalized}</Text>
      <IconButton
        icon={ChevronRight}
        label={t('mobile.nextMonth')}
        disabled={max !== undefined && month >= max}
        onPress={() => onChange(addMonths(month, 1))}
      />
    </Row>
  );
}
