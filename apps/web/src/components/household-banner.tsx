import { meQueryOptions } from '@facilitu/api-client';
import { useQuery } from '@tanstack/react-query';

import { apiClient } from '../api';
import { Avatar, Cover } from './photo';

/**
 * The household's banner on top of the home page, with its photo and name. Only once the
 * household has a banner or a photo: an empty plate would just push the numbers down.
 */
export function HouseholdBanner() {
  const me = useQuery(meQueryOptions(apiClient));
  const workspace = me.data?.workspace;
  if (!workspace || (!workspace.coverId && !workspace.avatarId)) return null;
  return (
    <header className="overflow-hidden rounded-lg border border-line bg-surface-raised">
      <Cover imageId={workspace.coverId} className="h-28 w-full sm:h-40" />
      <div className="flex items-end gap-3 px-4 pb-3 sm:px-5">
        <Avatar
          name={workspace.name}
          imageId={workspace.avatarId}
          size="xl"
          className="relative -mt-10 ring-4 ring-surface-raised"
        />
        <p className="min-w-0 truncate pb-1 font-display text-heading text-ink">{workspace.name}</p>
      </div>
    </header>
  );
}
