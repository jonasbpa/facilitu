import { queryKeys } from '@facilitu/api-client';
import type { AiAction } from '@facilitu/contracts';
import { actionValueText, errorKey, formatDate } from '@facilitu/i18n';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { cx } from '../lib/cx';
import { errorMessage } from '../lib/errors';
import { useHideValues } from '../lib/hide-values-context';
import { CheckboxField } from './form';
import { Amount } from './money';
import { Button, Notice } from './ui';

/** Creations list only the new values; changes and removals show what is there now. */
function showsBefore(action: AiAction, row: AiAction['fields'][number]): boolean {
  return row.before !== null || !action.kind.endsWith('_CREATE');
}

/**
 * A change the assistant proposed. Everything on it comes from the server's records, not from the
 * model's words, and nothing changes until the member clicks Confirmar.
 */
export function AssistantActionCard({ action: initial }: { action: AiAction }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { hidden } = useHideValues();
  const queryClient = useQueryClient();
  const [decided, setDecided] = useState<AiAction | null>(null);
  const action = decided?.id === initial.id ? decided : initial;
  const [rememberMerchant, setRememberMerchant] = useState(false);
  const [applyToExisting, setApplyToExisting] = useState(true);

  const done = async (next: AiAction) => {
    setDecided(next);
    await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
  };
  const confirm = useMutation({
    mutationFn: () =>
      apiClient.confirmAiAction(action.id, {
        ...(action.asks.rememberMerchant ? { rememberMerchant } : {}),
        ...(action.asks.applyToExisting ? { applyToExisting } : {}),
      }),
    onSuccess: done,
  });
  const discard = useMutation({
    mutationFn: () => apiClient.discardAiAction(action.id),
    onSuccess: done,
  });
  const undo = useMutation({
    mutationFn: () => apiClient.undoAiAction(action.id),
    onSuccess: done,
  });
  const failure = confirm.error ?? discard.error ?? undo.error;
  const busy = confirm.isPending || discard.isPending || undo.isPending;
  const open = action.status === 'PROPOSED';
  const text = (field: AiAction['fields'][number]['field'] | null, value: AiAction['subject']) =>
    actionValueText(t, field, value, { hidden });

  return (
    <section
      aria-label={t('assistant.actions.badge')}
      className="flex min-w-0 flex-col gap-3 rounded-md border border-line bg-surface-raised p-3"
    >
      <header className="flex flex-col gap-1">
        <p className="flex items-center gap-1 text-caption text-ink-muted uppercase">
          <Sparkles aria-hidden className="size-4" strokeWidth={1.75} />
          {t('assistant.actions.badge')}
        </p>
        <h3 className="font-semibold break-words">
          {t(`assistant.actions.kinds.${action.kind}`)}
          {action.subject ? `: ${text(null, action.subject)}` : null}
        </h3>
      </header>

      {action.fields.length > 0 ? (
        <dl className="flex flex-col gap-1">
          {action.fields.map((row) => (
            <div key={row.field} className="flex flex-wrap items-baseline gap-x-2">
              <dt className="text-ink-muted">{t(`assistant.actions.fields.${row.field}`)}</dt>
              <dd className="flex flex-wrap items-baseline gap-x-2 break-words">
                {showsBefore(action, row) ? (
                  <>
                    <span className={cx(row.after !== null && 'text-ink-muted line-through')}>
                      {text(row.field, row.before)}
                    </span>
                    {row.after !== null ? (
                      <ArrowRight aria-hidden className="size-4 self-center" />
                    ) : null}
                  </>
                ) : null}
                {row.after !== null ? <span>{text(row.field, row.after)}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {action.transactions.length > 0 ? (
        <div className="flex flex-col gap-1">
          <p className="text-ink-muted">
            {t('assistant.actions.transactions', { count: action.transactionCount })}
          </p>
          <ul className="flex flex-col gap-1">
            {action.transactions.map((row, index) => (
              <li key={index} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">
                  {formatDate(row.date, 'list')} · {row.description}
                </span>
                <Amount cents={row.amountCents} signed />
              </li>
            ))}
          </ul>
          {action.transactionCount > action.transactions.length ? (
            <p className="text-ink-muted">
              {t('assistant.actions.more', {
                count: action.transactionCount - action.transactions.length,
              })}
            </p>
          ) : null}
          {action.siblingCount > 0 ? (
            <p className="text-ink-muted">
              {t('assistant.actions.siblings', { count: action.siblingCount })}
            </p>
          ) : null}
        </div>
      ) : null}

      {action.matchCount !== null && action.matchCount > 0 ? (
        <p className="text-ink-muted">
          {t('assistant.actions.matches', { count: action.matchCount })}
        </p>
      ) : null}

      {open && action.asks.rememberMerchant ? (
        <CheckboxField
          label={t('assistant.actions.rememberMerchant')}
          checked={rememberMerchant}
          onCheckedChange={setRememberMerchant}
          disabled={busy}
        />
      ) : null}
      {open && action.asks.applyToExisting ? (
        <CheckboxField
          label={t('assistant.actions.applyToExisting')}
          checked={applyToExisting}
          onCheckedChange={setApplyToExisting}
          disabled={busy}
        />
      ) : null}

      <p className={cx(action.status === 'FAILED' ? 'text-danger' : 'text-ink-muted')}>
        {t(`assistant.actions.status.${action.status}`)}
        {action.status === 'FAILED' && action.errorCode
          ? ` ${t(errorKey(action.errorCode))}`
          : null}
        {action.undoUntil
          ? ` ${t('assistant.actions.undoUntil', { date: formatDate(action.undoUntil, 'sentence') })}`
          : null}
      </p>
      {failure ? <Notice tone="danger">{errorMessage(t, failure)}</Notice> : null}

      {open ? (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            loading={discard.isPending}
            onClick={() => discard.mutate()}
          >
            {t('assistant.actions.discard')}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            loading={confirm.isPending}
            onClick={() => confirm.mutate()}
          >
            {t('assistant.actions.confirm')}
          </Button>
        </div>
      ) : null}
      {action.undoUntil ? (
        <div className="flex justify-end">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            loading={undo.isPending}
            onClick={() => undo.mutate()}
          >
            {t('assistant.actions.undo')}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
