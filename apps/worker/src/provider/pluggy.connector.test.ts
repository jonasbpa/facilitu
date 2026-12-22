import { describe, expect, it, vi } from 'vitest';

import { ProviderError, type SyncPage, type ProviderTransaction } from './connector.js';
import { pluggyAmountCents, pluggyMappers, PluggyConnector } from './pluggy.connector.js';
import { describeConnectorContract } from './testing/connector-contract.js';
import {
  memoryRedis,
  PLUGGY_BASE_URL,
  PLUGGY_ITEM_ID,
  pluggyExpected,
  pluggyFixtureFetch,
} from './testing/pluggy-fixtures.js';

const connection = { id: 'conn-1', provider: 'pluggy', externalId: PLUGGY_ITEM_ID };

describeConnectorContract('pluggy', () => ({
  connector: new PluggyConnector({
    clientId: 'id',
    clientSecret: 'secret',
    baseUrl: PLUGGY_BASE_URL,
    redis: memoryRedis(),
    fetch: pluggyFixtureFetch(),
  }),
  connection,
  window: { from: '2026-10-01', to: '2026-11-06' },
  expected: pluggyExpected,
}));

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
        payments: [
          { id: 'p1', paymentDate: '2026-10-09T00:00:00.000Z', amount: 980.1 },
          { id: 'p2', paymentDate: null, amount: 10 },
        ],
      }),
    ).toEqual({
      externalId: 'b',
      dueDate: '2026-11-10',
      totalCents: 150_050,
      minimumPaymentCents: 22_500,
      financeCharges: [{ type: 'IOF', amountCents: 380 }],
      payments: [{ externalId: 'p1', date: '2026-10-09', amountCents: 98_010 }],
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
    const observedAt = new Date('2026-11-05T12:00:00Z');
    expect(
      pluggyMappers.account(
        {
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
        },
        observedAt,
      ),
    ).toEqual({
      externalId: 'a',
      type: 'CREDIT_CARD',
      name: 'Mastercard Black',
      number: '9876',
      balance: { cents: -150050, currency: 'BRL', observedAt },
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

  it('takes the fallback description when the raw one is blank or the placeholder', () => {
    const map = (descriptionRaw: string | undefined, description: string | undefined) =>
      pluggyMappers.transaction(
        {
          id: 't',
          date: '2026-11-04T12:00:00.000Z',
          amount: 100,
          type: 'CREDIT',
          ...(descriptionRaw === undefined ? {} : { descriptionRaw }),
          ...(description === undefined ? {} : { description }),
        },
        'CREDIT_CARD',
      ).descriptionRaw;
    expect(map('   ', 'Pagamento recebido')).toBe('Pagamento recebido');
    expect(map('-', ' Pagamento recebido ')).toBe('Pagamento recebido');
    expect(map(' Estorno tarifa ', 'Pagamento recebido')).toBe('Estorno tarifa');
    expect(map('  ', ' ')).toBe('-');
    expect(map(undefined, undefined)).toBe('-');
  });

  it('keeps the raw and the cleaned description apart', () => {
    const map = (texts: { descriptionRaw?: string; description?: string }) =>
      pluggyMappers.transaction(
        { id: 't', date: '2026-11-04T12:00:00.000Z', amount: 100, type: 'CREDIT', ...texts },
        'CREDIT_CARD',
      );
    expect(map({ descriptionRaw: 'Estorno tarifa', description: ' Ajuste ' })).toMatchObject({
      descriptionRaw: 'Estorno tarifa',
      descriptionClean: 'Ajuste',
      descriptionIsFallback: false,
    });
    expect(map({ descriptionRaw: '-', description: 'Ajuste' })).toMatchObject({
      descriptionRaw: 'Ajuste',
      descriptionClean: 'Ajuste',
      descriptionIsFallback: true,
    });
    expect(map({ descriptionRaw: ' ', description: '-' })).toMatchObject({
      descriptionRaw: '-',
      descriptionClean: null,
      descriptionIsFallback: true,
    });
  });

  it('reads a blank category or operation as none, so it never replaces a stored one', () => {
    const map = (fields: { category?: string; operationType?: string }) =>
      pluggyMappers.transaction(
        { id: 't', date: '2026-11-04T12:00:00.000Z', amount: 100, type: 'CREDIT', ...fields },
        'CREDIT_CARD',
      );
    expect(map({ category: '', operationType: '   ' })).toMatchObject({
      providerCategory: null,
      operationType: null,
    });
    expect(map({ category: '  ', operationType: '' })).toMatchObject({
      providerCategory: null,
      operationType: null,
    });
    expect(map({ category: ' Credit card fees ', operationType: ' ESTORNO ' })).toMatchObject({
      providerCategory: 'Credit card fees',
      operationType: 'ESTORNO',
    });
  });

  it('reports a missing balance as null, never zero', () => {
    expect(pluggyMappers.account({ id: 'a', type: 'BANK', balance: null }).balance).toBeNull();
    expect(pluggyMappers.account({ id: 'a', type: 'BANK' }).balance).toBeNull();
    expect(pluggyMappers.account({ id: 'a', type: 'BANK', balance: 0 }).balance?.cents).toBe(0);
  });
});

describe('pluggyAmountCents', () => {
  it('uses the transaction type on bank accounts', () => {
    expect(pluggyAmountCents(-212.45, 'DEBIT', 'CHECKING')).toBe(-21245);
    expect(pluggyAmountCents(212.45, 'DEBIT', 'CHECKING')).toBe(-21245);
    expect(pluggyAmountCents(2482.26, 'CREDIT', 'SAVINGS')).toBe(248226);
  });

  it('flips card amounts: purchases are positive at the provider', () => {
    expect(pluggyAmountCents(159.2, 'CREDIT', 'CREDIT_CARD')).toBe(-15920);
    expect(pluggyAmountCents(-500, undefined, 'CREDIT_CARD')).toBe(50000);
  });
});

describe('PluggyConnector', () => {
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
    const provider = new PluggyConnector({
      clientId: 'id',
      clientSecret: 'secret',
      baseUrl: 'https://api.pluggy.test',
      redis,
      fetch: fetch,
    });
    const reader = provider.reader({ id: 'c', provider: 'pluggy', externalId: 'i' });
    const account = { externalId: 'a', type: 'CHECKING' as const };
    const window = { from: '2026-10-01', to: '2026-11-05' };
    const first: SyncPage<ProviderTransaction> = await reader.listTransactions(account, window);
    expect(first.nextPageToken).toBeDefined();
    const second = await reader.listTransactions(account, {
      ...window,
      pageToken: first.nextPageToken,
    });
    expect(second.nextPageToken).toBeUndefined();
    expect([...first.items, ...second.items].map((row) => row.externalId)).toEqual(['t1', 't2']);
    expect(calls.filter((call) => call.startsWith('POST /auth'))).toHaveLength(1);
    expect(calls[1]).toBe('GET /v2/transactions?accountId=a&dateFrom=2026-10-01&dateTo=2026-11-05');
  });

  it('fails without credentials, before any request', async () => {
    const fetch = vi.fn();
    const provider = new PluggyConnector({
      clientId: undefined,
      clientSecret: undefined,
      baseUrl: 'https://api.pluggy.test',
      redis: memoryRedis(),
      fetch: fetch,
    });
    await expect(
      provider.reader({ id: 'c', provider: 'pluggy', externalId: 'x' }).getItem(),
    ).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      retryable: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tries again later when the saved credentials cannot be read, without quoting why', async () => {
    const provider = new PluggyConnector({
      clientId: undefined,
      clientSecret: undefined,
      credentials: () => Promise.reject(new Error('database: private detail')),
      baseUrl: 'https://api.pluggy.test',
      redis: memoryRedis(),
      fetch: vi.fn(),
    });
    const error: unknown = await provider
      .reader({ id: 'c', provider: 'pluggy', externalId: 'x' })
      .getItem()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'PROVIDER_UNAVAILABLE', retryable: true });
    expect(String(error)).not.toContain('private detail');
  });

  it('marks rate limits as retryable', async () => {
    const redis = memoryRedis();
    await redis.set('facilitu:pluggy:api-key', 'cached');
    const provider = new PluggyConnector({
      clientId: 'id',
      clientSecret: 'secret',
      baseUrl: 'https://api.pluggy.test',
      redis,
      fetch: () => Promise.resolve(json({}, 429)),
    });
    const error = await provider
      .reader({ id: 'c', provider: 'pluggy', externalId: 'x' })
      .getItem()
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ code: 'PROVIDER_RATE_LIMITED', retryable: true });
  });
});
