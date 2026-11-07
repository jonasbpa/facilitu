import { queryKeys } from '@facilitu/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { apiClient } from '../api';

/** Signing out and changing household, shared by the sidebar and the phone's "Mais" tab. */
export function useSessionActions() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const logout = useMutation({
    mutationFn: () => apiClient.logout(),
    onSettled: async () => {
      queryClient.clear();
      await navigate({ to: '/login' });
    },
  });
  const switchWorkspace = useMutation({
    mutationFn: (workspaceId: string) => apiClient.switchWorkspace(workspaceId),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      await queryClient.invalidateQueries({ queryKey: queryKeys.workspace() });
    },
  });
  return { logout, switchWorkspace };
}
