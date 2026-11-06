import type { TransactionQuery } from '@facilitu/contracts';
import { infiniteQueryOptions, queryOptions, useQuery } from '@tanstack/react-query';

import type { ApiClient } from './client.js';

/** Query keys in one place, so invalidation never guesses a key. */
export const queryKeys = {
  health: () => ['health'] as const,
  readiness: () => ['health', 'ready'] as const,
  me: () => ['me'] as const,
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
  summary: (month: string) => ['finance', 'summary', month] as const,
  report: (month: string) => ['finance', 'report', month] as const,
  irpf: (year: number) => ['finance', 'irpf', year] as const,
  notifications: () => ['finance', 'notifications'] as const,
  recurring: () => ['finance', 'recurring'] as const,
  forecast: (days: number) => ['finance', 'forecast', days] as const,
  netWorth: () => ['finance', 'net-worth'] as const,
  card: (accountId: string) => ['finance', 'cards', accountId] as const,
  transactions: (query?: Omit<TransactionQuery, 'cursor'>) =>
    query ? (['finance', 'transactions', query] as const) : (['finance', 'transactions'] as const),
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

export function summaryQueryOptions(client: ApiClient, month: string) {
  return queryOptions({
    queryKey: queryKeys.summary(month),
    queryFn: ({ signal }) => client.getSummary(month, signal),
  });
}

export function reportQueryOptions(client: ApiClient, month: string) {
  return queryOptions({
    queryKey: queryKeys.report(month),
    queryFn: ({ signal }) => client.getReport(month, signal),
  });
}

export function irpfQueryOptions(client: ApiClient, year: number) {
  return queryOptions({
    queryKey: queryKeys.irpf(year),
    queryFn: ({ signal }) => client.getIrpf(year, signal),
  });
}

export function notificationsQueryOptions(client: ApiClient) {
  return queryOptions({
    queryKey: queryKeys.notifications(),
    queryFn: ({ signal }) => client.getNotifications(signal),
    staleTime: 60_000,
  });
}
