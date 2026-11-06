import type { TFunction } from 'i18next';

import { formatDate, formatMoney, formatMonth } from './format.js';

type NotificationText =
  | 'BUDGET_WARNING'
  | 'BUDGET_EXCEEDED'
  | 'DUPLICATE_CHARGE'
  | 'PRICE_INCREASE'
  | 'FEE_CHARGED'
  | 'BILL_DUE'
  | 'CONSENT_EXPIRING';

/**
 * The sentence of a notification, for the web and for emails. Params follow a naming rule:
 * `*Cents` are amounts and lose the suffix (`amountCents` → `amount`), `*Date` and `date` are
 * calendar dates, `month` is `YYYY-MM`, `feeKind` is translated.
 */
export function notificationMessage(
  t: TFunction<['common']>,
  kind: NotificationText,
  params: Record<string, string | number | null>,
  { hidden = false } = {},
): string {
  // Keys are built from the kind; the catalog check (pnpm lint) guarantees they exist.
  const translate = t as unknown as (key: string, options?: Record<string, string>) => string;
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === null) continue;
    if (key.endsWith('Cents') && typeof value === 'number') {
      values[key.slice(0, -5)] = formatMoney(value, { hidden });
    } else if ((key === 'date' || key.endsWith('Date')) && typeof value === 'string') {
      values[key] = formatDate(value, 'sentence');
    } else if (key === 'month' && typeof value === 'string') {
      values[key] = formatMonth(value, 'long');
    } else if (key === 'feeKind' && typeof value === 'string') {
      values[key] = translate(`notifications.feeKinds.${value}`);
    } else {
      values[key] = String(value);
    }
  }
  return translate(`notifications.text.${kind}`, values);
}
