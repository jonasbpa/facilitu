import { isApiError } from '@facilitoo/api-client';
import { errorKey, validationKey } from '@facilitoo/i18n';
import type { TFunction } from 'i18next';

/** The sentence to show for any error: a translated API code, or the generic fallback. */
export type AppT = TFunction<['common', 'errors', 'categories']>;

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
