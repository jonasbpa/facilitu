import { queryKeys } from '@facilitu/api-client';
import {
  type ClientToServerEvents,
  SOCKET_PATH,
  type ServerToClientEvents,
  type SyncProgress,
} from '@facilitu/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

/**
 * Live updates for the active workspace: sync progress per connection, and a refetch of the
 * finance queries whenever transactions change (sync, import or another member's edit).
 * Reconnects on workspace change so the socket joins the right room.
 */
export function useRealtime(
  workspaceId: string | null,
  userId: string,
): Record<string, SyncProgress['status']> {
  const queryClient = useQueryClient();
  const [syncing, setSyncing] = useState<Record<string, SyncProgress['status']>>({});

  useEffect(() => {
    if (!workspaceId) return undefined;
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io({
      path: SOCKET_PATH,
      transports: ['websocket'],
      withCredentials: true,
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
      // The room is the whole household: only the member the alert is for refetches.
      if (payload.userId === userId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications() });
      }
    });
    socket.on('bill:updated', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.cards() });
    });
    // The server drops sockets whose access token expired: refresh it through any API call.
    socket.on('disconnect', (reason) => {
      if (reason === 'io server disconnect') {
        void queryClient
          .invalidateQueries({ queryKey: queryKeys.me() })
          .then(() => socket.connect());
      }
    });
    socket.io.on('reconnect', () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
    });
    return () => {
      socket.removeAllListeners();
      socket.close();
    };
  }, [workspaceId, userId, queryClient]);

  return syncing;
}
