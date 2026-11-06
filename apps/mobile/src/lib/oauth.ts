import { ApiError } from '@facilitu/api-client';
import {
  errorCodeSchema,
  NATIVE_OAUTH_CALLBACK,
  type OAuthProviderName,
} from '@facilitu/contracts';
import { useQuery } from '@tanstack/react-query';
import * as WebBrowser from 'expo-web-browser';

import { apiClient } from '@/lib/api';

export function useOAuthProviders() {
  return useQuery({
    queryKey: ['auth', 'oauth-providers'],
    queryFn: ({ signal }) => apiClient.getOAuthProviders(signal),
    staleTime: Infinity,
  });
}

/**
 * Runs the provider's page in the system browser and returns what the API sent back to
 * facilitu://oauth-callback, or null when the person closed the browser.
 */
export async function runOAuth(
  provider: OAuthProviderName,
  intent: 'login' | 'link',
): Promise<URLSearchParams | null> {
  const url = await apiClient.oauthUrl(provider, { client: 'native', intent });
  const result = await WebBrowser.openAuthSessionAsync(url, NATIVE_OAUTH_CALLBACK);
  if (result.type !== 'success') return null;
  return new URL(result.url).searchParams;
}

/** The callback's `error` as an ApiError, so `errorMessage` translates it. */
export function throwIfCallbackError(params: URLSearchParams): void {
  const code = errorCodeSchema.safeParse(params.get('error'));
  if (params.has('error')) throw new ApiError(code.success ? code.data : 'OAUTH_FAILED', 0);
}
