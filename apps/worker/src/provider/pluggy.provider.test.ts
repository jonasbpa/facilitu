import type { Redis } from 'ioredis';
import { describe, expect, it, vi } from 'vitest';

import { ProviderError } from './financial-data-provider.js';
import { pluggyMappers, PluggyProvider } from './pluggy.provider.js';

function memoryRedis() {
  const store = new Map<string, string>();
  return {
    get: vi.fn((key: string) => Promise.resolve(store.get(key) ?? null)),
    set: vi.fn((key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve('OK');
    }),
    del: vi.fn((key: string) => Promise.resolve(store.delete(key) ? 1 : 0)),
  } as unknown as Redis;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('pluggyMappers', () => {
  it('maps bills with positive totals and finance charges', () => {
    expect(
      pluggyMappers.bill({
        id: 'b',
        dueDate: '2026-11-10T03:00:00.000Z',
        totalAmount: 1500.5,
        minimumPaymentAmount: 225,
        financeCharges: [
          { type: 'IOF', amount: 3.8 },
          { type: 'LATE_PAYMENT_INTEREST', amount: 0 },
        ],
      }),
    ).toEqual({
      externalId: 'b',
      dueDate: '2026-11-10',
      totalCents: 150_050,
      minimumPaymentCents: 22_500,
      financeCharges: [{ type: 'IOF', amountCents: 380 }],
    });
  });

  it('keeps plain dates sent as UTC midnight on their own day', () => {
    expect(pluggyMappers.bill({ id: 'b', dueDate: '2026-10-20T00:00:00.000Z' }).dueDate).toBe(
      '2026-10-20',
    );
    expect(
      pluggyMappers.account({
        id: 'a',
        type: 'CREDIT',
        subtype: 'CREDIT_CARD',
        creditData: { balanceDueDate: '2026-10-20' },
      }).dueDay,
    ).toBe(20);
  });

  it('maps items, keeping only codes', () => {
    expect(
      pluggyMappers.item({
        id: 'i',
        status: 'LOGIN_ERROR',
        error: { code: 'USER_AUTHORIZATION_EXPIRED' },
        consentExpiresAt: '2027-01-01T00:00:00.000Z',
        connector: { name: 'Inter', imageUrl: 'https://x/inter.svg' },
      }),
    ).toMatchObject({
      status: 'LOGIN_ERROR',
      statusDetail: 'USER_AUTHORIZATION_EXPIRED',
      institutionName: 'Inter',
    });
    expect(pluggyMappers.item({ id: 'i', status: 'SOMETHING_NEW' }).status).toBe('ERROR');
  });

  it('maps a card: negative balance, last digits, closing and due days', () => {
    expect(
      pluggyMappers.account({
        id: 'a',
        type: 'CREDIT',
        subtype: 'CREDIT_CARD',
        name: 'Mastercard Black',
        number: '5162-xxxx-xxxx-9876',
        balance: 1500.5,
        creditData: {
          creditLimit: 10000,
          availableCreditLimit: 8499.5,
          balanceCloseDate: '2026-11-03T03:00:00.000Z',
          balanceDueDate: '2026-11-10T03:00:00.000Z',
        },
      }),
    ).toEqual({
      externalId: 'a',
      type: 'CREDIT_CARD',
      name: 'Mastercard Black',
      number: '9876',
      balanceCents: -150050,
      creditLimitCents: 1000000,
      availableCreditCents: 849950,
      closingDay: 3,
      dueDay: 10,
    });
  });

  it('reads the calendar day in São Paulo and applies the sign convention', () => {
    const mapped = pluggyMappers.transaction(
      {
        id: 't',
        date: '2026-11-04T02:30:00.000Z',
        description: 'Uber',
        amount: 23.9,
        type: 'DEBIT',
        category: 'Taxi and ride-hailing',
        creditCardMetadata: { installmentNumber: 2, totalInstallments: 10, billId: 'b' },
      },
      'CHECKING',
    );
    expect(mapped).toMatchObject({
      date: '2026-11-03',
      amountCents: -2390,
      descriptionRaw: 'Uber',
      installmentNumber: 2,
      totalInstallments: 10,
    });
  });
});

describe('PluggyProvider', () => {
  it('authenticates once, caches the API key and follows transaction cursors', async () => {
    const redis = memoryRedis();
    const calls: string[] = [];
    const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`);
      if (url.pathname === '/auth') return Promise.resolve(json({ apiKey: 'key-1' }));
      expect((init?.headers as Record<string, string>)['X-API-KEY']).toBe('key-1');
      if (url.searchParams.get('after') === 'c2') {
        return Promise.resolve(
          json({
            results: [{ id: 't2', date: '2026-11-02T03:00:00Z', amount: -1, type: 'DEBIT' }],
            next: null,
          }),
        );
      }
      return Promise.resolve(
        json({
          results: [{ id: 't1', date: '2026-11-01T03:00:00Z', amount: -1, type: 'DEBIT' }],
          next: '?accountId=a&after=c2',
        }),
      );
    });
    const provider = new PluggyProvider({
      clientId: 'id',
      clientSecret: 'secret',
      baseUrl: 'https://api.pluggy.test',
      redis,
      fetch: fetch,
    });
    const rows = await provider.listTransactions(
      { externalId: 'a', type: 'CHECKING' },
      { from: '2026-10-01', to: '2026-11-05' },
    );
    expect(rows.map((row) => row.externalId)).toEqual(['t1', 't2']);
    expect(calls.filter((call) => call.startsWith('POST /auth'))).toHaveLength(1);
    expect(calls[1]).toBe('GET /v2/transactions?accountId=a&dateFrom=2026-10-01&dateTo=2026-11-05');
  });

  it('fails without credentials, before any request', async () => {
    const fetch = vi.fn();
    const provider = new PluggyProvider({
      clientId: undefined,
      clientSecret: undefined,
      baseUrl: 'https://api.pluggy.test',
      redis: memoryRedis(),
      fetch: fetch,
    });
    await expect(provider.getItem('x')).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      retryable: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('marks rate limits as retryable', async () => {
    const redis = memoryRedis();
    await redis.set('facilitu:pluggy:api-key', 'cached');
    const provider = new PluggyProvider({
      clientId: 'id',
      clientSecret: 'secret',
      baseUrl: 'https://api.pluggy.test',
      redis,
      fetch: () => Promise.resolve(json({}, 429)),
    });
    const error = await provider.getItem('x').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'PROVIDER_RATE_LIMITED', retryable: true });
  });
});
