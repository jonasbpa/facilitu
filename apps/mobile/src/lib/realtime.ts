import { queryKeys } from '@facilitu/api-client';
import {
  type ClientToServerEvents,
  type ServerToClientEvents,
  SOCKET_PATH,
  type SyncProgress,
} from '@facilitu/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { io, type Socket } from 'socket.io-client';

import { apiClient, apiOrigin, currentAccessToken } from './api';

/**
 * Live updates while the app is open, like the web: sync progress per connection and refetches
 * when data changes. The socket closes in the background and comes back (refreshing what it may
 * have missed) when the app returns.
 */
export function useRealtime(
  workspaceId: string | null,
  userId: string,
): Record<string, SyncProgress['status']> {
  const queryClient = useQueryClient();
  const [syncing, setSyncing] = useState<Record<string, SyncProgress['status']>>({});

  useEffect(() => {
    if (!workspaceId) return undefined;
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(apiOrigin, {
      path: SOCKET_PATH,
      transports: ['websocket'],
      // A function: each reconnect must send the access token of that moment.
      auth: (send) => send({ token: currentAccessToken() }),
    });
    socket.on('sync:progress', (progress) => {
      setSyncing((current) => ({ ...current, [progress.connectionId]: progress.status }));
      if (progress.status !== 'started') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.connections() });
        void queryClient.invalidateQueries({ queryKey: queryKeys.accounts() });
      }
    });
    socket.on('transactions:changed', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    });
    socket.on('notification:new', (payload) => {
      if (payload.userId === userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications() });
      }
    });
    socket.on('bill:updated', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.cards() });
    });
    // The server drops sockets whose access token expired: any API call refreshes it.
    socket.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') {
        void apiClient
          .getMe()
          .then(() => socket.connect())
          .catch(() => undefined);
      }
    });
    socket.io.on('reconnect', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    });

    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        socket.connect();
        void queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      } else if (state === 'background') {
        socket.disconnect();
      }
    });
    return () => {
      appState.remove();
      socket.removeAllListeners();
      socket.close();
    };
  }, [workspaceId, userId, queryClient]);

  return syncing;
}
