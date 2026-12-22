import { createApiClient } from '@facilitu/api-client';

import { withSessionLock } from './lib/session-lock';

type Listener = () => void;
const expiredListeners = new Set<Listener>();

/** Subscribes to "the session is over" (a refresh failed); returns the unsubscribe function. */
export function onSessionExpired(listener: Listener): () => void {
  expiredListeners.add(listener);
  return () => expiredListeners.delete(listener);
}

/** Same-origin client: `/api` is proxied by Vite in development and by the host nginx in production. */
export const apiClient = createApiClient({
  refreshLock: withSessionLock,
  onSessionExpired: () => {
    for (const listener of expiredListeners) listener();
  },
});
