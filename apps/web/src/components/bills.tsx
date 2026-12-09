import type { BillStatus } from '@facilitu/contracts';
import { useTranslation } from 'react-i18next';

import { StatusPill } from './ui';

const tones = {
  OPEN: 'brand',
  CLOSED: 'warning',
  PAID: 'positive',
  UNCONFIRMED: 'warning',
  FUTURE: 'neutral',
} as const;

/** A bill's state in words on a tinted ground (never color alone). */
export function BillStatusPill({ status }: { status: BillStatus }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return <StatusPill tone={tones[status]}>{t(`cards.status.${status}`)}</StatusPill>;
}
