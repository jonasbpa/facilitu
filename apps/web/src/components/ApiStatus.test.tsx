import { createApiClient } from '@facilitoo/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { i18n } from '../i18n';
import { ApiStatus } from './ApiStatus';

afterEach(cleanup);

function renderWith(fetch: typeof globalThis.fetch) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const client = createApiClient({ fetch });
  render(
    <QueryClientProvider client={queryClient}>
      <ApiStatus client={client} />
    </QueryClientProvider>,
  );
}

describe('ApiStatus', () => {
  it('reads the copy from the pt-BR catalog', () => {
    expect(i18n.language).toBe('pt-BR');
  });

  it('says Online when the health check answers', async () => {
    renderWith(() =>
      Promise.resolve(
        new Response(JSON.stringify({ status: 'ok', timestamp: new Date().toISOString() }), {
          status: 200,
        }),
      ),
    );
    expect(screen.getByRole('status').textContent).toBe('Verificando');
    expect((await screen.findByText('Online')).getAttribute('class')).toContain('text-positive');
  });

  it('says Indisponível when the API cannot be reached', async () => {
    renderWith(() => Promise.reject(new TypeError('Failed to fetch')));
    // The health query retries once (about 1 s) before reporting the API as unavailable.
    const pill = await screen.findByText('Indisponível', {}, { timeout: 5000 });
    expect(pill.getAttribute('class')).toContain('text-danger');
  });
});
