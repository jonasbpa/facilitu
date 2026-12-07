import {
  aiConversationQueryOptions,
  aiConversationsQueryOptions,
  aiSettingsQueryOptions,
  meQueryOptions,
  queryKeys,
} from '@facilitu/api-client';
import { AI_MESSAGE_MAX_LENGTH, type AiMessage, hasRole } from '@facilitu/contracts';
import { maskMoneyInText } from '@facilitu/domain';
import { errorKey, formatMoney } from '@facilitu/i18n';
import { radius, space } from '@facilitu/tokens';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { Plus, Send, Sparkles, Square, Trash2 } from 'lucide-react-native';
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AssistantActionCard } from '@/components/assistant-action';
import {
  Button,
  Col,
  EmptyState,
  ErrorNotice,
  IconButton,
  Loading,
  Notice,
  Row,
  Screen,
  Sheet,
  Text,
} from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useHideValues } from '@/lib/hide-values-context';
import { errorMessage, useT } from '@/lib/i18n';
import { useKeyboardShown, useWindowTop } from '@/lib/keyboard';
import { faces, useTheme } from '@/lib/theme';

const SUGGESTIONS = ['month', 'delivery', 'bill', 'forecast'] as const;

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

export default function AssistantPage() {
  const t = useT();
  const me = useQuery(meQueryOptions(apiClient));
  const settings = useQuery(aiSettingsQueryOptions(apiClient));
  const role = me.data?.workspace?.role ?? null;
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const provider = settings.data?.provider;
  const { top: chatTop, onLayout: measureChat } = useWindowTop();
  const title = <Stack.Screen options={{ title: t('assistant.title') }} />;

  if (settings.isPending) {
    return (
      <Screen>
        {title}
        <Loading />
      </Screen>
    );
  }
  if (settings.isError) {
    return (
      <Screen>
        {title}
        <ErrorNotice
          message={errorMessage(t, settings.error)}
          onRetry={() => void settings.refetch()}
        />
      </Screen>
    );
  }
  if (!hasRole(role, 'MEMBER')) {
    return (
      <Screen>
        {title}
        <Notice tone="warning">{t('assistant.viewer')}</Notice>
      </Screen>
    );
  }
  if (!provider) {
    return (
      <Screen>
        {title}
        <EmptyState
          icon={Sparkles}
          title={t('assistant.off')}
          body={hasRole(role, 'ADMIN') ? t('assistant.offBody') : t('assistant.askAdmin')}
          actions={
            hasRole(role, 'ADMIN') ? (
              <Button onPress={() => router.push('/settings')}>{t('assistant.turnOn')}</Button>
            ) : undefined
          }
        />
      </Screen>
    );
  }

  return (
    <View onLayout={measureChat} style={{ flex: 1 }}>
      {title}
      <Row gap={space[2]} style={{ padding: space[3] }}>
        <Button grow variant="secondary" size="sm" onPress={() => setBrowsing(true)}>
          {t('assistant.conversations')}
        </Button>
        <Button
          grow
          variant="secondary"
          size="sm"
          icon={Plus}
          disabled={conversationId === null}
          onPress={() => setConversationId(null)}
        >
          {t('assistant.new')}
        </Button>
      </Row>
      {/* A new conversation gets its id mid-stream, and that must not reset the chat. */}
      <Chat
        conversationId={conversationId}
        provider={t(`settings.ai.providers.${provider}`)}
        keyboardOffset={chatTop}
        onConversation={setConversationId}
      />
      <Sheet
        open={browsing}
        title={t('assistant.conversations')}
        onClose={() => setBrowsing(false)}
      >
        <Conversations
          selected={conversationId}
          onSelect={(id) => {
            setConversationId(id);
            if (id) setBrowsing(false);
          }}
        />
      </Sheet>
    </View>
  );
}

function Conversations({
  selected,
  onSelect,
}: {
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const t = useT();
  const { colors } = useTheme();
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
    <Col gap={space[1]}>
      {conversations.data?.length === 0 ? (
        <Text color="inkMuted">{t('assistant.noConversations')}</Text>
      ) : null}
      {conversations.isError ? (
        <Notice tone="danger">{errorMessage(t, conversations.error)}</Notice>
      ) : null}
      {conversations.data?.map((conversation) => {
        const active = conversation.id === selected;
        return (
          <Row key={conversation.id} gap={space[1]}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onSelect(conversation.id)}
              style={{
                flex: 1,
                minHeight: 44,
                justifyContent: 'center',
                paddingHorizontal: space[3],
                borderRadius: radius.md,
                backgroundColor: active ? colors.brandSoft : 'transparent',
              }}
            >
              <Text color={active ? 'brand' : 'inkMuted'} numberOfLines={1}>
                {conversation.title}
              </Text>
            </Pressable>
            <IconButton
              icon={Trash2}
              label={`${t('assistant.delete')}: ${conversation.title}`}
              disabled={remove.isPending}
              onPress={() => remove.mutate(conversation.id)}
            />
          </Row>
        );
      })}
    </Col>
  );
}

function Chat({
  conversationId,
  provider,
  keyboardOffset,
  onConversation,
}: {
  conversationId: string | null;
  provider: string;
  /** How far the chat's parent starts from the top of the window. */
  keyboardOffset: number;
  onConversation: (id: string) => void;
}) {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const keyboardShown = useKeyboardShown();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  /** What this screen just sent or received, on top of what the server has stored. */
  const [local, setLocal] = useState<AiMessage[]>([]);
  const [preview, setPreview] = useState('');
  const [tool, setTool] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  const streamingId = useRef<string | null>(null);
  /** The same id for rendering: its stored copy is not read while the answer is still coming. */
  const [live, setLive] = useState<string | null>(null);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);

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

  useEffect(() => () => abort.current?.abort(), []);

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

  function submit() {
    const content = draft.trim();
    if (content && !sending) void ask(content);
  }

  const empty = conversationId === null && messages.length === 0 && !sending;
  return (
    // Android draws edge to edge, so the window no longer shrinks for the keyboard: the chat pads
    // itself on both platforms.
    <KeyboardAvoidingView
      style={{ flex: 1 }}
      behavior="padding"
      keyboardVerticalOffset={keyboardOffset}
    >
      <ScrollView
        ref={scroller}
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => scroller.current?.scrollToEnd({ animated: false })}
        // The keyboard shrinks the list: keep the latest message in sight.
        onLayout={() => scroller.current?.scrollToEnd({ animated: false })}
        contentContainerStyle={{ padding: space[4], gap: space[4] }}
      >
        {empty ? (
          <Col gap={space[3]}>
            <Text variant="heading">{t('assistant.emptyTitle')}</Text>
            <Text color="inkMuted">{t('assistant.emptyBody')}</Text>
            {SUGGESTIONS.map((key) => (
              <Pressable
                key={key}
                accessibilityRole="button"
                onPress={() => void ask(t(`assistant.suggestions.${key}`))}
                style={{
                  padding: space[3],
                  borderRadius: radius.md,
                  borderWidth: 1,
                  borderColor: colors.line,
                }}
              >
                <Text>{t(`assistant.suggestions.${key}`)}</Text>
              </Pressable>
            ))}
          </Col>
        ) : null}
        {stored.isPending && conversationId && !sending ? <Loading /> : null}
        {stored.isError ? <Notice tone="danger">{errorMessage(t, stored.error)}</Notice> : null}
        {messages.map((message) => (
          <Message key={message.id} message={message} />
        ))}
        {preview ? <Bubble role="ASSISTANT" text={preview} /> : null}
        {sending && !preview ? (
          <View accessibilityLiveRegion="polite">
            <Text color="inkMuted">
              {tool && tool in toolLabels
                ? t(`assistant.tools.${tool as keyof typeof toolLabels}`)
                : t('assistant.thinking')}
            </Text>
          </View>
        ) : null}
        {failure ? <Notice tone="danger">{errorMessage(t, failure)}</Notice> : null}
      </ScrollView>
      <View
        style={{
          padding: space[3],
          // The keyboard covers the navigation bar, so its inset would only leave a gap.
          paddingBottom: keyboardShown ? space[3] : Math.max(space[3], insets.bottom),
          gap: space[2],
          borderTopWidth: 1,
          borderTopColor: colors.line,
          backgroundColor: colors.surfaceRaised,
        }}
      >
        <Row gap={space[2]} align="flex-end">
          <TextInput
            accessibilityLabel={t('assistant.question')}
            multiline
            maxLength={AI_MESSAGE_MAX_LENGTH}
            placeholder={t('assistant.placeholder')}
            placeholderTextColor={colors.inkMuted}
            value={draft}
            onChangeText={setDraft}
            style={{
              flex: 1,
              minHeight: 44,
              maxHeight: 120,
              paddingHorizontal: space[3],
              paddingVertical: space[2],
              borderRadius: radius.sm,
              borderWidth: 1,
              borderColor: colors.lineStrong,
              color: colors.ink,
              backgroundColor: colors.surfaceRaised,
              fontFamily: faces.regular,
              fontSize: 15,
            }}
          />
          {sending ? (
            <IconButton
              icon={Square}
              label={t('assistant.stop')}
              onPress={() => abort.current?.abort()}
            />
          ) : (
            <IconButton
              icon={Send}
              color="brand"
              label={t('assistant.send')}
              disabled={!draft.trim()}
              onPress={submit}
            />
          )}
        </Row>
        <Text variant="caption" color="inkMuted">
          {t('assistant.disclosure', { provider })}
        </Text>
      </View>
    </KeyboardAvoidingView>
  );
}

function Message({ message }: { message: AiMessage }) {
  const t = useT();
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
  const { colors } = useTheme();
  const { hidden } = useHideValues();
  const shown = hidden ? maskMoneyInText(text, formatMoney(0, { hidden: true })) : text;
  if (role !== 'USER') return <Text selectable>{shown}</Text>;
  return (
    <View
      style={{
        alignSelf: 'flex-end',
        maxWidth: '85%',
        padding: space[3],
        borderRadius: radius.md,
        backgroundColor: colors.surfaceSunken,
      }}
    >
      <Text selectable>{shown}</Text>
    </View>
  );
}
