import { aiSettingsQueryOptions, meQueryOptions } from '@facilitu/api-client';
import { hasRole } from '@facilitu/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { MessagesSquare, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { AssistantChat, AssistantConversations } from '../../components/assistant-chat';
import { Button, EmptyState, Loading, Notice, PageHeader } from '../../components/ui';
import { useAssistantState } from '../../lib/assistant-state';
import { buttonClass } from '../../lib/controls';
import { errorMessage } from '../../lib/errors';
import { useIsPhone } from '../../lib/use-phone';

export const Route = createFileRoute('/_app/assistant')({
  component: AssistantPage,
});

/** The full-page view of the assistant; the floating widget opens the same conversation. */
function AssistantPage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { data: me } = useSuspenseQuery(meQueryOptions(apiClient));
  const settings = useQuery(aiSettingsQueryOptions(apiClient));
  const role = me.workspace?.role ?? null;
  const { conversationId, setConversationId } = useAssistantState();
  const phone = useIsPhone();
  const [listOpen, setListOpen] = useState(false);

  if (settings.isPending) return <Loading />;
  if (settings.isError) return <Notice tone="danger">{errorMessage(t, settings.error)}</Notice>;

  const provider = settings.data.provider;
  return (
    <>
      <PageHeader
        title={t('assistant.title')}
        actions={
          provider && conversationId && !phone ? (
            <Button type="button" variant="secondary" onClick={() => setConversationId(null)}>
              <Plus aria-hidden className="size-5" strokeWidth={1.75} />
              {t('assistant.new')}
            </Button>
          ) : undefined
        }
      />
      {!hasRole(role, 'MEMBER') ? (
        <Notice tone="warning">{t('assistant.viewer')}</Notice>
      ) : !provider ? (
        <EmptyState
          icon={<Sparkles className="size-5" strokeWidth={1.75} />}
          title={t('assistant.off')}
          body={hasRole(role, 'ADMIN') ? t('assistant.offBody') : t('assistant.askAdmin')}
          actions={
            hasRole(role, 'ADMIN') ? (
              <Link
                to="/settings"
                search={{ section: 'assistant' }}
                className={buttonClass('primary')}
              >
                {t('assistant.turnOn')}
              </Link>
            ) : undefined
          }
        />
      ) : phone ? (
        // As the Android app: the conversation fills the screen, the question box at the bottom.
        <div className="flex h-[calc(var(--app-height)-5.5rem)] min-h-0 flex-col gap-3">
          <div className="flex gap-2">
            <Button
              variant="secondary"
              aria-pressed={listOpen}
              icon={<MessagesSquare aria-hidden className="size-4" />}
              onClick={() => setListOpen((open) => !open)}
              className="flex-1"
            >
              {t('assistant.conversations')}
            </Button>
            <Button
              variant="secondary"
              disabled={!conversationId && !listOpen}
              icon={<Plus aria-hidden className="size-4" />}
              onClick={() => {
                setConversationId(null);
                setListOpen(false);
              }}
              className="flex-1"
            >
              {t('assistant.new')}
            </Button>
          </div>
          {listOpen ? (
            <AssistantConversations
              selected={conversationId}
              onSelect={(id) => {
                setConversationId(id);
                setListOpen(false);
              }}
              className="min-h-0 flex-1 overflow-y-auto"
            />
          ) : null}
          <div hidden={listOpen} className="flex min-h-0 flex-1 flex-col">
            <AssistantChat
              layout="screen"
              conversationId={conversationId}
              provider={t(`settings.ai.providers.${provider}`)}
              onConversation={setConversationId}
            />
          </div>
        </div>
      ) : (
        <div className="grid min-w-0 gap-6 lg:grid-cols-[14rem_minmax(0,1fr)]">
          <AssistantConversations
            selected={conversationId}
            onSelect={setConversationId}
            listClassName="max-h-48 overflow-y-auto lg:max-h-none"
          />
          {/* A new conversation gets its id mid-stream, and that must not reset the chat. */}
          <AssistantChat
            conversationId={conversationId}
            provider={t(`settings.ai.providers.${provider}`)}
            onConversation={setConversationId}
          />
        </div>
      )}
    </>
  );
}
