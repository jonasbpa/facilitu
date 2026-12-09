import { describe, expect, it } from 'vitest';

import {
  type BankConnector,
  type ConnectionReader,
  type ConnectionRef,
  type ConnectorCapabilities,
  ProviderError,
} from './connector.js';
import { ConnectorRegistry } from './connector-registry.js';
import { PluggyConnector } from './pluggy.connector.js';
import { describeConnectorContract } from './testing/connector-contract.js';
import { memoryRedis, PLUGGY_BASE_URL, pluggyFixtureFetch } from './testing/pluggy-fixtures.js';

/**
 * A second, in-memory bank connector: checking only, no balance on its single account, no
 * bills, polling. Exists only to prove the registry routes by provider and that the contract is
 * not Pluggy-shaped.
 */
class FakeBankConnector implements BankConnector {
  readonly provider = 'fake-bank';
  readonly capabilities: ConnectorCapabilities = {
    balances: false,
    transactions: { bank: true, card: false },
    bills: null,
    positions: false,
    investmentMovements: false,
    maxHistoryDays: 90,
    events: ['polling'],
  };
  readonly bound: string[] = [];

  reader(connection: ConnectionRef): ConnectionReader {
    this.bound.push(connection.externalId);
    const rows = [
      {
        externalId: `${connection.externalId}:1`,
        date: '2026-11-02',
        amountCents: -1_000,
        status: 'POSTED' as const,
        descriptionRaw: 'TARIFA',
        descriptionClean: null,
        descriptionIsFallback: false,
        merchantName: null,
        providerCategory: null,
        operationType: null,
        providerId: null,
        installmentNumber: null,
        totalInstallments: null,
        providerBillId: null,
      },
      {
        externalId: `${connection.externalId}:2`,
        date: '2026-11-03',
        amountCents: 25_000,
        status: 'PENDING' as const,
        descriptionRaw: 'PIX RECEBIDO',
        descriptionClean: null,
        descriptionIsFallback: false,
        merchantName: null,
        providerCategory: null,
        operationType: null,
        providerId: null,
        installmentNumber: null,
        totalInstallments: null,
        providerBillId: null,
      },
    ];
    return {
      getItem: () =>
        Promise.resolve({
          externalId: connection.externalId,
          status: 'UPDATED',
          statusDetail: null,
          institutionName: 'Fake Bank',
          institutionImageUrl: null,
          consentExpiresAt: null,
        }),
      listAccounts: () =>
        Promise.resolve([
          {
            externalId: `${connection.externalId}-checking`,
            type: 'CHECKING' as const,
            name: 'Conta',
            number: null,
            balance: null,
            creditLimitCents: null,
            availableCreditCents: null,
            closingDay: null,
            dueDay: null,
          },
        ]),
      listTransactions: (_account, request) => {
        const index = Number(request.pageToken ?? 0);
        const page = rows.slice(index, index + 1);
        return Promise.resolve(
          index + 1 < rows.length
            ? { items: page, nextPageToken: String(index + 1) }
            : { items: page },
        );
      },
    };
  }
}

function pluggy() {
  return new PluggyConnector({
    clientId: 'id',
    clientSecret: 'secret',
    baseUrl: PLUGGY_BASE_URL,
    redis: memoryRedis(),
    fetch: pluggyFixtureFetch(),
  });
}

describeConnectorContract('fake-bank', () => ({
  connector: new FakeBankConnector(),
  connection: { id: 'c', provider: 'fake-bank', externalId: 'login-1' },
  window: { from: '2026-11-01', to: '2026-11-06' },
  expected: {
    accounts: { 'login-1-checking': { type: 'CHECKING', balanceCents: null } },
    transactions: {
      'login-1-checking': {
        'login-1:1': { amountCents: -1_000, date: '2026-11-02', status: 'POSTED' },
        'login-1:2': { amountCents: 25_000, date: '2026-11-03', status: 'PENDING' },
      },
    },
  },
}));

describe('ConnectorRegistry', () => {
  it('routes each connection to the connector of its provider', async () => {
    const fake = new FakeBankConnector();
    const registry = new ConnectorRegistry([pluggy(), fake]);
    expect(registry.providers).toEqual(['pluggy', 'fake-bank']);

    const fakeBound = registry.reader({ id: 'a', provider: 'fake-bank', externalId: 'login-9' });
    expect(fakeBound.capabilities).toBe(fake.capabilities);
    expect((await fakeBound.reader.getItem()).institutionName).toBe('Fake Bank');
    expect(fake.bound).toEqual(['login-9']);

    const pluggyBound = registry.reader({
      id: 'b',
      provider: 'pluggy',
      externalId: 'item-pluggy-1',
    });
    expect((await pluggyBound.reader.getItem()).institutionName).toBe('Banco Inter');
    expect(typeof pluggyBound.reader.listBills).toBe('function');
    expect(fake.bound).toEqual(['login-9']);
  });

  it('rejects an unknown provider with a non-retryable error', () => {
    const registry = new ConnectorRegistry([pluggy()]);
    let caught: unknown;
    try {
      registry.reader({ id: 'a', provider: 'fake-bank', externalId: 'x' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ProviderError);
    expect(caught).toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', retryable: false });
  });

  it('refuses two connectors for one provider', () => {
    expect(() => new ConnectorRegistry([pluggy(), pluggy()])).toThrow(/already registered/);
  });
});
