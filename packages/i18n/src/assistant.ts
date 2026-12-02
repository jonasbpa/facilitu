import type { AiActionField, AiActionValue } from '@facilitu/contracts';
import type { TFunction } from 'i18next';

import { formatDate, formatMoney, formatMonth } from './format.js';

/**
 * One value of an assistant proposal card as text, for the web and the app: money honors
 * "Ocultar valores", categories use the household's name or the translated system one, and an
 * empty value reads as "nenhum".
 */
export function actionValueText(
  t: TFunction<['common']>,
  field: AiActionField['field'] | null,
  value: AiActionValue | null,
  { hidden = false } = {},
): string {
  // Keys are built from values; the catalog check (pnpm lint) guarantees the fixed ones exist.
  const translate = t as unknown as (key: string) => string;
  if (value === null) return translate('assistant.actions.none');
  switch (value.type) {
    case 'money':
      return formatMoney(value.cents, { hidden });
    case 'text':
      return field === 'goalKind'
        ? translate(`assistant.actions.goalKinds.${value.text}`)
        : value.text;
    case 'date':
      return formatDate(value.date, 'sentence');
    case 'month':
      return formatMonth(value.month, 'long');
    case 'number':
      return String(value.value);
    case 'boolean':
      return translate(value.value ? 'assistant.actions.yes' : 'assistant.actions.no');
    case 'mixed':
      return translate('assistant.actions.mixed');
    case 'category':
      return value.name ?? (value.key ? translate(`categories:${value.key}`) : '');
  }
}
