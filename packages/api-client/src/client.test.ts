import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { ApiError, createApiClient, healthQueryOptions, isApiError, queryKeys } from './index.js';

const timestamp = '2026-11-05T12:00:00.000Z';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function clientReturning(response: Response | Error) {
  const fetch = vi.fn<typeof globalThis.fetch>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  return { fetch, client: createApiClient({ fetch }) };
}

async function captureError(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (isApiError(error)) return error;
    throw error;
  }
  throw new Error('expected the call to fail');
}

describe('createApiClient', () => {
  it('calls the same-origin /api prefix and parses the body', async () => {
    const { client, fetch } = clientReturning(jsonResponse(200, { status: 'ok', timestamp }));
    await expect(client.getHealth()).resolves.toEqual({ status: 'ok', timestamp });
    expect(fetch).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({ method: 'GET', credentials: 'same-origin' }),
    );
  });

  it('accepts an absolute base URL for mobile', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(jsonResponse(200, { status: 'ok', timestamp })),
    );
    const client = createApiClient({ baseUrl: 'https://facilitoo.example/api/', fetch });
    await client.getHealth();
    expect(fetch.mock.calls[0]?.[0]).toBe('https://facilitoo.example/api/health');
  });

  it('sends JSON bodies', async () => {
    const { client, fetch } = clientReturning(jsonResponse(200, { status: 'ok', timestamp }));
    const { healthResponseSchema } = await import('@facilitoo/contracts');
    await client.request('/echo', { method: 'POST', body: { a: 1 }, schema: healthResponseSchema });
    const init = fetch.mock.calls[0]?.[1];
    expect(init?.body).toBe('{"a":1}');
    expect(init?.headers).toMatchObject({ 'content-type': 'application/json' });
  });

  it('turns the contract error body into an ApiError with code and params', async () => {
    const { client } = clientReturning(
      jsonResponse(400, {
        statusCode: 400,
        code: 'VALIDATION_FAILED',
        params: { field: 'email' },
        issues: [{ path: ['email'], code: 'REQUIRED' }],
      }),
    );
    const error = await captureError(client.getHealth());
    expect(error).toBeInstanceOf(ApiError);
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.status).toBe(400);
    expect(error.params).toEqual({ field: 'email' });
    expect(error.issues).toEqual([{ path: ['email'], code: 'REQUIRED' }]);
  });

  it('maps unreachable servers to NETWORK_ERROR', async () => {
    const { client } = clientReturning(new TypeError('Failed to fetch'));
    const error = await captureError(client.getHealth());
    expect(error.code).toBe('NETWORK_ERROR');
    expect(error.status).toBe(0);
  });

  it('maps proxy errors without a contract body to SERVICE_UNAVAILABLE', async () => {
    const { client } = clientReturning(new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await captureError(client.getHealth());
    expect(error.code).toBe('SERVICE_UNAVAILABLE');
    expect(error.status).toBe(502);
  });

  it('rejects 2xx bodies that do not match the schema', async () => {
    const { client } = clientReturning(jsonResponse(200, { status: 'maybe' }));
    const error = await captureError(client.getHealth());
    expect(error.code).toBe('INVALID_RESPONSE');
  });

  it('reads a 503 readiness body as a response, not an error', async () => {
    const body = {
      status: 'unavailable',
      timestamp,
      checks: {
        database: { status: 'down', latencyMs: 1000 },
        redis: { status: 'up', latencyMs: 2 },
      },
    };
    const { client } = clientReturning(jsonResponse(503, body));
    await expect(client.getReadiness()).resolves.toEqual(body);
  });
});

describe('query factories', () => {
  it('uses stable keys and the client', async () => {
    const { client } = clientReturning(jsonResponse(200, { status: 'ok', timestamp }));
    const options = healthQueryOptions(client);
    expect(options.queryKey).toEqual(queryKeys.health());

    const queryClient = new QueryClient();
    await expect(queryClient.fetchQuery(options)).resolves.toEqual({ status: 'ok', timestamp });
    expect(queryClient.getQueryData(queryKeys.health())).toEqual({ status: 'ok', timestamp });
  });
});
