import { createApiClient, type TokenStore } from '@facilitu/api-client';
import { API_PREFIX, type NativeTokens, nativeTokensSchema } from '@facilitu/contracts';
import Constants from 'expo-constants';
import { useSyncExternalStore } from 'react';

import { readItem, writeItem } from './storage';

const TOKENS_KEY = 'facilitu.tokens';

const extra = Constants.expoConfig?.extra as { apiUrl?: string } | undefined;
if (!extra?.apiUrl) throw new Error('Missing API origin in Expo config');

/** Origin of the API, without the `/api` prefix. Sockets connect to it too. */
export const apiOrigin = extra.apiUrl;

let current: NativeTokens | null = null;
const listeners = new Set<() => void>();

const tokenStore: TokenStore = {
  get: () => current,
  set(tokens) {
    current = tokens;
    for (const listener of listeners) listener();
    void writeItem(TOKENS_KEY, tokens ? JSON.stringify(tokens) : null);
  },
};

/** Reads the stored session. Runs once, before the first screen. */
export async function loadSession(): Promise<void> {
  try {
    const stored = await readItem(TOKENS_KEY);
    if (!stored) return;
    const parsed = nativeTokensSchema.safeParse(JSON.parse(stored));
    if (parsed.success) current = parsed.data;
  } catch {
    // An unreadable store is the same as no session: the login comes up.
    current = null;
  }
}

/** Whether this device holds a session. Changes on login, logout and a rejected refresh. */
export function useSignedIn(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current !== null,
  );
}

export function currentAccessToken(): string | null {
  return current?.accessToken ?? null;
}

export const apiClient = createApiClient({
  baseUrl: `${apiOrigin}${API_PREFIX}`,
  tokens: tokenStore,
});
