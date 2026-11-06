import { isApiError } from '@facilitu/api-client';
import { createI18n, errorKey, validationKey } from '@facilitu/i18n';
import type { TFunction } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';

/** React Native renders text as text, so i18next's HTML escaping is turned off here. */
export const i18n = createI18n({ plugins: [initReactI18next], escapeValue: false });

export type AppT = TFunction<['common', 'errors', 'categories']>;

export function useT(): AppT {
  return useTranslation(['common', 'errors', 'categories']).t;
}

/** The sentence to show for any error: a translated API code, or the generic fallback. */
export function errorMessage(t: AppT, error: unknown): string {
  if (isApiError(error)) return t(errorKey(error.code), error.params ?? {});
  return t(errorKey('INTERNAL_ERROR'));
}

/** Field-level messages from a VALIDATION_FAILED error, keyed by the first path segment. */
export function fieldErrors(t: AppT, error: unknown): Record<string, string> {
  if (!isApiError(error) || !error.issues) return {};
  const fields: Record<string, string> = {};
  for (const issue of error.issues) {
    const field = String(issue.path[0] ?? '');
    fields[field] ??= t(validationKey(issue.code), issue.params ?? {});
  }
  return fields;
}
