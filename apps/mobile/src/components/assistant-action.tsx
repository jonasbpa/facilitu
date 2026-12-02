import { queryKeys } from '@facilitu/api-client';
import type { AiAction } from '@facilitu/contracts';
import { actionValueText, errorKey, formatDate } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';

import { Amount } from '@/components/money';
import { Button, Col, Notice, Row, Switch, Text } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

type Field = AiAction['fields'][number];

/** Creations list only the new values; changes and removals show what is there now. */
function showsBefore(action: AiAction, row: Field): boolean {
  return row.before !== null || !action.kind.endsWith('_CREATE');
}

/**
 * A change the assistant proposed. Everything on it comes from the server's records, not from the
 * model's words, and nothing changes until the member taps Confirmar.
 */
export function AssistantActionCard({ action: initial }: { action: AiAction }) {
  const t = useT();
  const { colors } = useTheme();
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
  const text = (field: Field['field'] | null, value: AiAction['subject']) =>
    actionValueText(t, field, value, { hidden });

  let status = t(`assistant.actions.status.${action.status}`);
  if (action.status === 'FAILED' && action.errorCode) status += ` ${t(errorKey(action.errorCode))}`;
  if (action.undoUntil) {
    status += ` ${t('assistant.actions.undoUntil', { date: formatDate(action.undoUntil, 'sentence') })}`;
  }

  return (
    <View
      accessibilityLabel={t('assistant.actions.badge')}
      style={{
        gap: space[3],
        padding: space[3],
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.surfaceRaised,
      }}
    >
      <Col gap={space[1]}>
        <Row gap={space[1]}>
          <Sparkles size={16} color={colors.inkMuted} strokeWidth={1.75} />
          <Text variant="caption" color="inkMuted" upper>
            {t('assistant.actions.badge')}
          </Text>
        </Row>
        <Text variant="bodyStrong">
          {t(`assistant.actions.kinds.${action.kind}`)}
          {action.subject ? `: ${text(null, action.subject)}` : ''}
        </Text>
      </Col>

      {action.fields.map((row) => (
        <Col key={row.field} gap={0}>
          <Text variant="caption" color="inkMuted">
            {t(`assistant.actions.fields.${row.field}`)}
          </Text>
          <Text>
            {showsBefore(action, row) ? text(row.field, row.before) : ''}
            {showsBefore(action, row) && row.after !== null ? ' → ' : ''}
            {row.after !== null ? text(row.field, row.after) : ''}
          </Text>
        </Col>
      ))}

      {action.transactions.length > 0 ? (
        <Col gap={space[1]}>
          <Text color="inkMuted">
            {t('assistant.actions.transactions', { count: action.transactionCount })}
          </Text>
          {action.transactions.map((row, index) => (
            <Row key={index} justify="space-between" gap={space[3]}>
              <Text numberOfLines={1} style={{ flexShrink: 1 }}>
                {formatDate(row.date, 'list')} · {row.description}
              </Text>
              <Amount cents={row.amountCents} signed />
            </Row>
          ))}
          {action.transactionCount > action.transactions.length ? (
            <Text color="inkMuted">
              {t('assistant.actions.more', {
                count: action.transactionCount - action.transactions.length,
              })}
            </Text>
          ) : null}
          {action.siblingCount > 0 ? (
            <Text color="inkMuted">
              {t('assistant.actions.siblings', { count: action.siblingCount })}
            </Text>
          ) : null}
        </Col>
      ) : null}

      {action.matchCount !== null && action.matchCount > 0 ? (
        <Text color="inkMuted">{t('assistant.actions.matches', { count: action.matchCount })}</Text>
      ) : null}

      {open && action.asks.rememberMerchant ? (
        <Row justify="space-between" gap={space[3]}>
          <Text style={{ flexShrink: 1 }}>{t('assistant.actions.rememberMerchant')}</Text>
          <Switch
            label={t('assistant.actions.rememberMerchant')}
            value={rememberMerchant}
            onChange={setRememberMerchant}
            disabled={busy}
          />
        </Row>
      ) : null}
      {open && action.asks.applyToExisting ? (
        <Row justify="space-between" gap={space[3]}>
          <Text style={{ flexShrink: 1 }}>{t('assistant.actions.applyToExisting')}</Text>
          <Switch
            label={t('assistant.actions.applyToExisting')}
            value={applyToExisting}
            onChange={setApplyToExisting}
            disabled={busy}
          />
        </Row>
      ) : null}

      <Text color={action.status === 'FAILED' ? 'danger' : 'inkMuted'}>{status}</Text>
      {failure ? <Notice tone="danger">{errorMessage(t, failure)}</Notice> : null}

      {open ? (
        <Row justify="flex-end" gap={space[2]}>
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            loading={discard.isPending}
            onPress={() => discard.mutate()}
          >
            {t('assistant.actions.discard')}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            loading={confirm.isPending}
            onPress={() => confirm.mutate()}
          >
            {t('assistant.actions.confirm')}
          </Button>
        </Row>
      ) : null}
      {action.undoUntil ? (
        <Row justify="flex-end">
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            loading={undo.isPending}
            onPress={() => undo.mutate()}
          >
            {t('assistant.actions.undo')}
          </Button>
        </Row>
      ) : null}
    </View>
  );
}
