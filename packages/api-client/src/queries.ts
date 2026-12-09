import type { AiProvider, DateRange, TransactionQuery } from '@facilitu/contracts';
import { infiniteQueryOptions, queryOptions, useQuery } from '@tanstack/react-query';

import type { ApiClient } from './client.js';

/** Query keys in one place, so invalidation never guesses a key. */
export const queryKeys = {
  health: () => ['health'] as const,
  readiness: () => ['health', 'ready'] as const,
  me: () => ['me'] as const,
  signupStatus: () => ['signup-status'] as const,
  sessions: () => ['sessions'] as const,
  workspace: () => ['workspace'] as const,
  invitePreview: (token: string) => ['invite', token] as const,
  /** Everything scoped to the active workspace; invalidate it when the workspace changes. */
  finance: () => ['finance'] as const,
  connections: () => ['finance', 'connections'] as const,
  accounts: () => ['finance', 'accounts'] as const,
  categories: () => ['finance', 'categories'] as const,
  rules: () => ['finance', 'rules'] as const,
  imports: () => ['finance', 'imports'] as const,
  cards: () => ['finance', 'cards'] as const,
  budgets: (month?: string) =>
    month ? (['finance', 'budgets', month] as const) : (['finance', 'budgets'] as const),
  goals: () => ['finance', 'goals'] as const,
  summary: (period: DateRange) => ['finance', 'summary', period.from, period.to] as const,
  report: (period: DateRange) => ['finance', 'report', period.from, period.to] as const,
  irpf: (year: number) => ['finance', 'irpf', year] as const,
  notifications: () => ['finance', 'notifications'] as const,
  aiSettings: () => ['finance', 'ai', 'settings'] as const,
  aiModels: (provider: string) => ['finance', 'ai', 'models', provider] as const,
  aiConversations: () => ['finance', 'ai', 'conversations'] as const,
  aiConversation: (id: string) => ['finance', 'ai', 'conversations', id] as const,
  recurring: () => ['finance', 'recurring'] as const,
  forecast: (days: number) => ['finance', 'forecast', days] as const,
  netWorth: () => ['finance', 'net-worth'] as const,
  card: (accountId: string) => ['finance', 'cards', accountId] as const,
  transactions: (query?: Omit<TransactionQuery, 'cursor'>) =>
    query ? (['finance', 'transactions', query] as const) : (['finance', 'transactions'] as const),
  uncategorizedCount: (period: DateRange) =>
    ['finance', 'transactions', 'uncategorized-count', period.from, period.to] as const,
};

/** How often the status indicator re-checks the API. */
export const HEALTH_REFETCH_INTERVAL_MS = 30_000;

export function healthQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.health(),
    queryFn: ({ signal }) => client.getHealth(signal),
    refetchInterval: HEALTH_REFETCH_INTERVAL_MS,
    retry: 1,
  });
}

export function readinessQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.readiness(),
    queryFn: ({ signal }) => client.getReadiness(signal),
    refetchInterval: HEALTH_REFETCH_INTERVAL_MS,
    retry: 1,
  });
}

export function useHealthQuery(client: ApiClient) {
  return useQuery(healthQueryOptions(client));
}

export function meQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.me(),
    queryFn: ({ signal }) => client.getMe(signal),
    retry: false,
    staleTime: 60_000,
  });
}

export function workspaceQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.workspace(),
    queryFn: ({ signal }) => client.getWorkspace(signal),
  });
}

export function invitePreviewQueryOptions(client: ApiClient, token: string) {
  return queryOptions({
    queryKey: queryKeys.invitePreview(token),
    queryFn: ({ signal }) => client.previewInvite(token, signal),
    retry: false,
  });
}

export function signupStatusQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.signupStatus(),
    queryFn: ({ signal }) => client.getSignupStatus(signal),
    staleTime: 0,
  });
}

export function sessionsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.sessions(),
    queryFn: ({ signal }) => client.listSessions(signal),
  });
}

export function connectionsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.connections(),
    queryFn: ({ signal }) => client.listConnections(signal),
  });
}

export function accountsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.accounts(),
    queryFn: ({ signal }) => client.listAccounts(signal),
  });
}

export function categoriesQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.categories(),
    queryFn: ({ signal }) => client.listCategories(signal),
    staleTime: 5 * 60_000,
  });
}

export function rulesQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.rules(),
    queryFn: ({ signal }) => client.listRules(signal),
  });
}

export function importsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.imports(),
    queryFn: ({ signal }) => client.listImports(signal),
  });
}

/** Statement pages, newest first, loaded with a cursor. */
export function transactionsInfiniteOptions(
  client: ApiClient,
  query: Omit<TransactionQuery, 'cursor'>,
) {
  return infiniteQueryOptions({
    queryKey: queryKeys.transactions(query),
    queryFn: ({ signal, pageParam }) =>
      client.listTransactions({ ...query, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

/**
 * How many entries of a span of dates have no category. It is the total of the statement filtered
 * by `categoryId=none`, so it always matches the list opened to review them.
 */
export function uncategorizedCountQueryOptions(client: ApiClient, period: DateRange) {
  return queryOptions({
    queryKey: queryKeys.uncategorizedCount(period),
    queryFn: ({ signal }) =>
      client.listTransactions(
        { from: period.from, to: period.to, categoryId: 'none', limit: 1 },
        signal,
      ),
    select: (page) => page.totals.count,
  });
}

export function cardsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.cards(),
    queryFn: ({ signal }) => client.getCards(signal),
  });
}

export function cardQueryOptions(client: ApiClient, accountId: string) {
  return queryOptions({
    queryKey: queryKeys.card(accountId),
    queryFn: ({ signal }) => client.getCard(accountId, signal),
  });
}

export function budgetsQueryOptions(client: ApiClient, month: string) {
  return queryOptions({
    queryKey: queryKeys.budgets(month),
    queryFn: ({ signal }) => client.getBudgets(month, signal),
  });
}

export function goalsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.goals(),
    queryFn: ({ signal }) => client.getGoals(signal),
  });
}

export function recurringQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.recurring(),
    queryFn: ({ signal }) => client.listRecurring(signal),
  });
}

export function forecastQueryOptions(client: ApiClient, days: number) {
  return queryOptions({
    queryKey: queryKeys.forecast(days),
    queryFn: ({ signal }) => client.getForecast(days, signal),
  });
}

export function netWorthQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.netWorth(),
    queryFn: ({ signal }) => client.getNetWorth(signal),
  });
}

/** Dashboard figures for a span of dates (a month, a year or any range). */
export function summaryQueryOptions(client: ApiClient, period: DateRange) {
  return queryOptions({
    queryKey: queryKeys.summary(period),
    queryFn: ({ signal }) => client.getSummary(period, signal),
  });
}

export function reportQueryOptions(client: ApiClient, period: DateRange) {
  return queryOptions({
    queryKey: queryKeys.report(period),
    queryFn: ({ signal }) => client.getReport(period, signal),
  });
}

export function irpfQueryOptions(client: ApiClient, year: number) {
  return queryOptions({
    queryKey: queryKeys.irpf(year),
    queryFn: ({ signal }) => client.getIrpf(year, signal),
  });
}

export function aiSettingsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.aiSettings(),
    queryFn: ({ signal }) => client.getAiSettings(signal),
  });
}

export function aiModelsQueryOptions(client: ApiClient, provider: AiProvider) {
  return queryOptions({
    queryKey: queryKeys.aiModels(provider),
    queryFn: ({ signal }) => client.getAiModels(provider, signal),
    staleTime: 3_600_000,
    retry: false,
  });
}

export function aiConversationsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.aiConversations(),
    queryFn: ({ signal }) => client.getAiConversations(signal),
  });
}

export function aiConversationQueryOptions(client: ApiClient, id: string) {
  return queryOptions({
    queryKey: queryKeys.aiConversation(id),
    queryFn: ({ signal }) => client.getAiConversation(id, signal),
  });
}

export function notificationsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.notifications(),
    queryFn: ({ signal }) => client.getNotifications(signal),
    staleTime: 60_000,
  });
}
