import { BILL_STATUS_HEADER, BILL_STATUS_VERSION, type NativeTokens } from '@facilitu/contracts';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import {
  ApiError,
  createApiClient,
  healthQueryOptions,
  isApiError,
  queryKeys,
  uncategorizedCountQueryOptions,
} from './index.js';

const timestamp = '2026-11-05T12:00:00.000Z';
const AUTH_RESPONSE = {
  user: {
    id: '01890a5d-ac96-774b-bcce-b302099a8057',
    name: 'Ana',
    email: 'ana@example.com',
    emailVerified: true,
    pendingEmail: null,
    avatarId: null,
    signIn: { password: true, oauth: [], passkeys: 0 },
    mfa: { totp: false, recoveryCodesLeft: 0 },
    notifyByEmail: true,
    monthlyReportEmail: true,
    notifyByPush: true,
  },
  workspace: null,
  workspaces: [],
};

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
  describe('native session', () => {
    const issued = {
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
      accessTokenExpiresAt: timestamp,
    };
    const unauthorized = () => jsonResponse(401, { statusCode: 401, code: 'UNAUTHORIZED' });

    function nativeClient(responses: (Response | Error)[]) {
      let stored: NativeTokens | null = {
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
        accessTokenExpiresAt: timestamp,
      };
      const fetch = vi.fn<typeof globalThis.fetch>(() => {
        const next = responses.shift();
        if (!next) throw new Error('unexpected request');
        return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
      });
      const onSessionExpired = vi.fn();
      const client = createApiClient({
        baseUrl: 'https://facilitu.example/api',
        fetch,
        onSessionExpired,
        tokens: {
          get: () => stored,
          set: (tokens) => {
            stored = tokens;
          },
        },
      });
      return { client, fetch, onSessionExpired, stored: () => stored };
    }
    const headersOf = (fetch: ReturnType<typeof nativeClient>['fetch'], call: number) =>
      fetch.mock.calls[call]?.[1]?.headers as Record<string, string>;

    it('sends the bearer token and the native header', async () => {
      const { client, fetch } = nativeClient([jsonResponse(200, { status: 'ok', timestamp })]);
      await client.getHealth();
      expect(headersOf(fetch, 0)).toMatchObject({
        authorization: 'Bearer access-1',
        'x-facilitu-client': 'native',
      });
    });

    it('refreshes with the body token and retries with the new access token', async () => {
      const { client, fetch, stored } = nativeClient([
        unauthorized(),
        jsonResponse(200, { ...AUTH_RESPONSE, tokens: issued }),
        jsonResponse(200, { status: 'ok', timestamp }),
      ]);
      await client.getHealth();
      expect(fetch.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ refreshToken: 'refresh-1' }));
      expect(headersOf(fetch, 2).authorization).toBe('Bearer access-2');
      expect(stored()).toEqual(issued);
    });

    it('stays signed in when the refresh cannot reach the API', async () => {
      const { client, onSessionExpired, stored } = nativeClient([
        unauthorized(),
        new TypeError('offline'),
      ]);
      const error = await captureError(client.getHealth());
      expect(error.code).toBe('NETWORK_ERROR');
      expect(onSessionExpired).not.toHaveBeenCalled();
      expect(stored()).not.toBeNull();
    });

    it('ends the session when the API rejects the refresh', async () => {
      const { client, onSessionExpired, stored } = nativeClient([unauthorized(), unauthorized()]);
      await captureError(client.getHealth());
      expect(onSessionExpired).toHaveBeenCalledOnce();
      expect(stored()).toBeNull();
    });

    it('sends the refresh token on logout and forgets the session', async () => {
      const { client, fetch, stored } = nativeClient([new Response(null, { status: 204 })]);
      await client.logout();
      expect(fetch.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ refreshToken: 'refresh-1' }));
      expect(stored()).toBeNull();
    });
  });

  it('tells the API it knows the UNCONFIRMED bill status', async () => {
    const { client, fetch } = clientReturning(jsonResponse(200, { cards: [], commitments: [] }));
    await client.getCards();
    expect(fetch.mock.calls[0]?.[1]?.headers).toMatchObject({
      [BILL_STATUS_HEADER]: BILL_STATUS_VERSION,
    });
  });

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
    const client = createApiClient({ baseUrl: 'https://facilitu.example/api/', fetch });
    await client.getHealth();
    expect(fetch.mock.calls[0]?.[0]).toBe('https://facilitu.example/api/health');
  });

  it('strips trailing slashes of the base URL in linear time', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(jsonResponse(200, { status: 'ok', timestamp })),
    );
    const started = performance.now();
    createApiClient({ baseUrl: `${'/'.repeat(100_000)}x`, fetch });
    expect(performance.now() - started).toBeLessThan(500);
    const client = createApiClient({ baseUrl: 'https://facilitu.example/api///', fetch });
    await client.getHealth();
    expect(fetch.mock.calls[0]?.[0]).toBe('https://facilitu.example/api/health');
  });

  it('sends JSON bodies', async () => {
    const { client, fetch } = clientReturning(jsonResponse(200, { status: 'ok', timestamp }));
    const { healthResponseSchema } = await import('@facilitu/contracts');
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

describe('session refresh', () => {
  const me = {
    user: {
      id: '01890a5d-ac96-774b-bcce-b302099a8057',
      name: 'Ana',
      email: 'a@x.com',
      emailVerified: true,
      pendingEmail: null,
      avatarId: null,
      signIn: { password: true, oauth: [], passkeys: 0 },
      mfa: { totp: false, recoveryCodesLeft: 0 },
      notifyByEmail: true,
      monthlyReportEmail: true,
      notifyByPush: true,
    },
    workspace: null,
    workspaces: [],
  };
  const unauthorized = () => jsonResponse(401, { statusCode: 401, code: 'UNAUTHORIZED' });

  it('refreshes once on a 401 and retries, sharing the refresh between requests', async () => {
    let refreshed = false;
    const fetch = vi.fn<typeof globalThis.fetch>((input) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url.endsWith('/auth/refresh')) {
        refreshed = true;
        return Promise.resolve(jsonResponse(200, me));
      }
      return Promise.resolve(refreshed ? jsonResponse(200, me) : unauthorized());
    });
    const client = createApiClient({ fetch });
    await Promise.all([client.getMe(), client.getMe()]);
    const refreshCalls = fetch.mock.calls.filter(([input]) =>
      (input instanceof Request ? input.url : input.toString()).endsWith('/auth/refresh'),
    );
    expect(refreshCalls).toHaveLength(1);
  });

  it('reports an expired session when the refresh fails', async () => {
    const onSessionExpired = vi.fn();
    const client = createApiClient({
      fetch: () => Promise.resolve(unauthorized()),
      onSessionExpired,
    });
    const error = await captureError(client.getMe());
    expect(error.code).toBe('UNAUTHORIZED');
    expect(onSessionExpired).toHaveBeenCalledOnce();
  });

  it('never refreshes on login: a 401 there is a wrong password', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(jsonResponse(401, { statusCode: 401, code: 'INVALID_CREDENTIALS' })),
    );
    const error = await captureError(
      createApiClient({ fetch }).login({ email: 'a@x.com', password: 'x' }),
    );
    expect(error.code).toBe('INVALID_CREDENTIALS');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('builds export links and query strings from defined values only', () => {
    const client = createApiClient();
    expect(
      client.exportTransactionsUrl({ from: '2026-11-01', q: undefined, includeIgnored: true }),
    ).toBe('/api/transactions/export.csv?from=2026-11-01&includeIgnored=true');
    expect(client.exportTransactionsUrl({ accountId: 'a' }, 'xlsx')).toBe(
      '/api/transactions/export.xlsx?accountId=a',
    );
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

describe('uncategorizedCountQueryOptions', () => {
  it('asks for the uncategorized entries of the given span and caches each span apart', async () => {
    const { client, fetch } = clientReturning(
      jsonResponse(200, {
        items: [],
        nextCursor: null,
        totals: { inCents: 0, outCents: 0, count: 2 },
      }),
    );
    const october = { from: '2026-10-01', to: '2026-10-31' };
    const options = uncategorizedCountQueryOptions(client, october);
    const page = await new QueryClient().fetchQuery(options);
    expect(options.select?.(page)).toBe(2);
    const url = new URL(fetch.mock.calls[0]?.[0] as string, 'http://localhost');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ...october,
      categoryId: 'none',
      limit: '1',
    });

    const november = { from: '2026-11-01', to: '2026-11-30' };
    expect(uncategorizedCountQueryOptions(client, november).queryKey).not.toEqual(options.queryKey);
    // Invalidated with the rest of the statement when an entry gets its category.
    expect(options.queryKey.slice(0, 2)).toEqual(queryKeys.transactions());
  });
});
