import type { SyncProgress } from '@facilitu/contracts';
import { createContext, use } from 'react';

export const RealtimeStatusContext = createContext<Record<string, SyncProgress['status']>>({});

/** The live sync state of one connection, while the socket reports it. */
export function useSyncStatus(connectionId: string): SyncProgress['status'] | undefined {
  return use(RealtimeStatusContext)[connectionId];
}
