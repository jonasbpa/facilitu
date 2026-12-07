import {
  aiConversationQueryOptions,
  aiConversationsQueryOptions,
  queryKeys,
} from '@facilitu/api-client';
import { AI_MESSAGE_MAX_LENGTH, type AiMessage } from '@facilitu/contracts';
import { maskMoneyInText } from '@facilitu/domain';
import { errorKey, formatMoney } from '@facilitu/i18n';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { cx } from '../lib/cx';
import { errorMessage } from '../lib/errors';
import { useHideValues } from '../lib/hide-values-context';
import { AssistantActionCard } from './assistant-action';
import { Button, Card, Loading, Notice, TextArea } from './ui';

const SUGGESTIONS = ['month', 'delivery', 'bill', 'forecast'] as const;

/** The member's stored conversations, newest first; picking one opens it in the chat. */
export function AssistantConversations({
  selected,
  onSelect,
  className,
  listClassName,
}: {
  selected: string | null;
  onSelect: (id: string | null) => void;
  className?: string;
  listClassName?: string;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const conversations = useQuery(aiConversationsQueryOptions(apiClient));
  const remove = useMutation({
    mutationFn: (id: string) => apiClient.deleteAiConversation(id),
    onSuccess: async (_, id) => {
      if (id === selected) onSelect(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiConversations() });
    },
  });
  return (
    <section
      aria-label={t('assistant.conversations')}
      className={cx('flex min-w-0 flex-col gap-2', className)}
    >
      <h2 className="text-caption text-ink-muted uppercase">{t('assistant.conversations')}</h2>
      {conversations.data?.length === 0 ? (
        <p className="text-ink-muted">{t('assistant.noConversations')}</p>
      ) : null}
      {conversations.isError ? (
        <Notice tone="danger">{errorMessage(t, conversations.error)}</Notice>
      ) : null}
      <ul className={cx('flex flex-col gap-1', listClassName)}>
        {conversations.data?.map((conversation) => (
          <li key={conversation.id} className="flex items-center gap-1">
            <button
              type="button"
              aria-current={conversation.id === selected}
              className={cx(
                'min-w-0 flex-1 truncate rounded-md px-3 py-2 text-left hover:bg-surface-sunken',
                conversation.id === selected ? 'bg-brand-soft text-brand' : 'text-ink-muted',
              )}
              onClick={() => onSelect(conversation.id)}
            >
              {conversation.title}
            </button>
            <button
              type="button"
              aria-label={`${t('assistant.delete')}: ${conversation.title}`}
              className="rounded-md p-2 text-ink-muted hover:bg-surface-sunken"
              disabled={remove.isPending}
              onClick={() => remove.mutate(conversation.id)}
            >
              <Trash2 aria-hidden className="size-5" strokeWidth={1.75} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * One conversation and the question box. `page` is a card in the page flow; `panel` fills its
 * container, with the messages scrolling above a fixed question box (the floating widget);
 * `screen` is the same on the phone's full screen, where the page already has side gutters.
 */
export function AssistantChat({
  conversationId,
  provider,
  onConversation,
  onSendingChange,
  layout = 'page',
}: {
  conversationId: string | null;
  provider: string;
  onConversation: (id: string) => void;
  onSendingChange?: (sending: boolean) => void;
  layout?: 'page' | 'panel' | 'screen';
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  /** What this tab just sent or received, on top of what the server has stored. */
  const [local, setLocal] = useState<AiMessage[]>([]);
  const [preview, setPreview] = useState('');
  const [tool, setTool] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  const streamingId = useRef<string | null>(null);
  /** The same id for rendering: its stored copy is not read while the answer is still coming. */
  const [live, setLive] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);

  const stored = useQuery({
    ...aiConversationQueryOptions(apiClient, conversationId ?? ''),
    enabled: conversationId !== null && live !== conversationId,
  });
  const known = stored.data?.messages ?? [];
  const messages = [
    ...known,
    ...local.filter((message) => !known.some((row) => row.id === message.id)),
  ];

  useEffect(() => {
    // Switching conversations drops what belonged to the other one, and stops any answer.
    if (streamingId.current === conversationId) return;
    abort.current?.abort();
    setLocal([]);
    setPreview('');
    setFailure(null);
  }, [conversationId]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' });
  }, [messages.length, preview, tool]);

  useEffect(() => {
    // The keyboard shrinks the page (interactive-widget=resizes-content): keep the latest message
    // in sight. Only where the messages scroll in their own box, or this would scroll the page.
    if (layout === 'page') return;
    const follow = () => end.current?.scrollIntoView?.({ block: 'nearest' });
    window.addEventListener('resize', follow);
    return () => window.removeEventListener('resize', follow);
  }, [layout]);

  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => onSendingChange?.(sending), [onSendingChange, sending]);

  async function ask(content: string) {
    const controller = new AbortController();
    abort.current = controller;
    setSending(true);
    setFailure(null);
    setPreview('');
    setTool(null);
    setDraft('');
    const body = conversationId ? { conversationId, content } : { content };
    let answered = false;
    try {
      await apiClient.sendAiMessage(
        body,
        (event) => {
          switch (event.type) {
            case 'start':
              streamingId.current = event.conversationId;
              setLive(event.conversationId);
              setLocal((current) => [...current, event.message]);
              if (event.conversationId !== conversationId) onConversation(event.conversationId);
              break;
            case 'tool':
              setTool(event.name);
              setPreview('');
              break;
            case 'text':
              setTool(null);
              setPreview((current) => current + event.delta);
              break;
            case 'done':
              answered = true;
              setLocal((current) => [...current, event.message]);
              setPreview('');
              break;
            case 'error':
              break;
          }
        },
        controller.signal,
      );
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailure(error);
        if (!answered) setDraft(content);
      }
    } finally {
      const finished = streamingId.current;
      streamingId.current = null;
      setLive(null);
      setSending(false);
      setPreview('');
      setTool(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiConversations() });
      if (finished) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.aiConversation(finished) });
      }
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const content = draft.trim();
    if (content && !sending) void ask(content);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  const panel = layout !== 'page';
  const gutter = layout === 'panel';
  const empty = conversationId === null && messages.length === 0 && !sending;
  const conversation = (
    <>
      {empty ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-heading">{t('assistant.emptyTitle')}</h2>
          <p className="text-ink-muted">{t('assistant.emptyBody')}</p>
          <ul className="flex flex-col gap-2">
            {SUGGESTIONS.map((key) => (
              <li key={key}>
                <button
                  type="button"
                  className="w-full rounded-md border border-line px-3 py-2 text-left hover:bg-surface-sunken"
                  onClick={() => void ask(t(`assistant.suggestions.${key}`))}
                >
                  {t(`assistant.suggestions.${key}`)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {stored.isPending && conversationId && !sending ? <Loading /> : null}
      {stored.isError ? <Notice tone="danger">{errorMessage(t, stored.error)}</Notice> : null}

      <div aria-live="polite" className="flex min-w-0 flex-col gap-4">
        {messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {preview ? <Bubble role="ASSISTANT" text={preview} /> : null}
        {sending && !preview ? (
          <p className="text-ink-muted">
            {tool && tool in toolLabels
              ? t(`assistant.tools.${tool as keyof typeof toolLabels}`)
              : t('assistant.thinking')}
          </p>
        ) : null}
      </div>
      {failure ? <Notice tone="danger">{errorMessage(t, failure)}</Notice> : null}
      <div ref={end} />
    </>
  );

  const form = (
    <form
      onSubmit={submit}
      className={cx(
        'flex flex-col gap-2',
        panel && 'border-t border-line',
        gutter ? 'p-3' : panel && 'pt-3',
      )}
      noValidate
    >
      <label className="sr-only" htmlFor={`assistant-question-${layout}`}>
        {t('assistant.question')}
      </label>
      <TextArea
        id={`assistant-question-${layout}`}
        rows={panel ? 2 : 3}
        maxLength={AI_MESSAGE_MAX_LENGTH}
        placeholder={t('assistant.placeholder')}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className={cx('min-w-0 flex-1 text-ink-muted', panel && 'text-caption normal-case')}>
          {t('assistant.disclosure', { provider })}
        </p>
        {sending ? (
          <Button
            type="button"
            variant="secondary"
            size={panel ? 'sm' : 'md'}
            onClick={() => abort.current?.abort()}
          >
            {t('assistant.stop')}
          </Button>
        ) : (
          <Button type="submit" size={panel ? 'sm' : 'md'} disabled={!draft.trim()}>
            {t('assistant.send')}
          </Button>
        )}
      </div>
    </form>
  );

  if (panel) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          className={cx(
            'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto',
            gutter ? 'p-4' : 'py-2',
          )}
        >
          {conversation}
        </div>
        {form}
      </div>
    );
  }
  return (
    <Card className="flex min-w-0 flex-col gap-4">
      {conversation}
      {form}
    </Card>
  );
}

/** The tools the interface can name; anything else reads as "Pensando". */
const toolLabels = {
  get_report: true,
  search_transactions: true,
  list_accounts: true,
  list_categories: true,
  list_cards: true,
  get_card: true,
  simulate_purchase: true,
  get_forecast: true,
  get_budgets: true,
  list_goals: true,
  list_recurring: true,
  find_recurring_candidates: true,
  list_alerts: true,
  list_connections: true,
  list_category_rules: true,
  get_net_worth: true,
  get_irpf: true,
  propose_recurring: true,
  propose_goal: true,
  propose_budget: true,
  propose_category_change: true,
  propose_category_rule: true,
} as const;

function Message({ message }: { message: AiMessage }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (
    <>
      {message.content ? <Bubble role={message.role} text={message.content} /> : null}
      {message.errorCode ? (
        <Notice tone={message.errorCode === 'AI_TRUNCATED' ? 'warning' : 'danger'}>
          {t(errorKey(message.errorCode))}
        </Notice>
      ) : null}
      {message.actions.map((action) => (
        <AssistantActionCard key={action.id} action={action} />
      ))}
    </>
  );
}

/** Plain text on purpose: a model's output is never rendered as markup or links. */
function Bubble({ role, text }: { role: AiMessage['role']; text: string }) {
  const { hidden } = useHideValues();
  return (
    <p
      className={cx(
        'max-w-full break-words whitespace-pre-wrap',
        role === 'USER' && 'self-end rounded-md bg-surface-sunken px-3 py-2',
      )}
    >
      {hidden ? maskMoneyInText(text, formatMoney(0, { hidden: true })) : text}
    </p>
  );
}
