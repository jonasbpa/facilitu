import { type ApiClient, useHealthQuery } from '@facilitoo/api-client';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';

type Status = 'checking' | 'online' | 'unavailable';

const pillStyles: Record<Status, string> = {
  checking: 'bg-surface-sunken text-ink-muted',
  online: 'bg-positive-soft text-positive',
  unavailable: 'bg-danger-soft text-danger',
};

/** Shows whether the API answers. The state is always spelled out, never only a color. */
export function ApiStatus({ client = apiClient }: { client?: ApiClient }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const health = useHealthQuery(client);
  const status: Status = health.isSuccess ? 'online' : health.isError ? 'unavailable' : 'checking';

  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-caption text-ink-muted uppercase">{t('apiStatus.label')}</span>
      <span
        role="status"
        aria-live="polite"
        className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-caption uppercase ${pillStyles[status]}`}
      >
        <span aria-hidden="true" className="size-2 rounded-full bg-current" />
        {t(`apiStatus.${status}`)}
      </span>
    </div>
  );
}
