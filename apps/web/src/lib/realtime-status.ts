import type { SyncProgress } from '@facilitoo/contracts';
import { createContext, use } from 'react';

/** Live sync state per connection id, as the socket reported it. */
export const RealtimeStatusContext = createContext<Record<string, SyncProgress['status']>>({});

export function useSyncStatus(connectionId: string): SyncProgress['status'] | undefined {
  return use(RealtimeStatusContext)[connectionId];
}
