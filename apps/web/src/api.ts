import { createApiClient } from '@facilitoo/api-client';

/** Same-origin client: `/api` is proxied by Vite in development and by Caddy in production. */
export const apiClient = createApiClient();
