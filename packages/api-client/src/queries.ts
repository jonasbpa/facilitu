import { queryOptions, useQuery } from '@tanstack/react-query';

import type { ApiClient } from './client.js';

/** Query keys in one place, so invalidation never guesses a key. */
export const queryKeys = {
  health: () => ['health'] as const,
  readiness: () => ['health', 'ready'] as const,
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
