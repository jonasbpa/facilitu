import { createDbClient, type PrismaClient, withTenant } from '@facilitu/db';
import { addDays, todayIn } from '@facilitu/domain';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from '@facilitu/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseEnv } from '../config/env.js';
import {
  type FinancialDataProvider,
  type ProviderBill,
  ProviderError,
  type ProviderItem,
  type ProviderTransaction,
} from '../provider/financial-data-provider.js';
import type { RealtimePublisher } from '../realtime/realtime.publisher.js';
import { SyncService } from './sync.service.js';

/** A day within the incremental sync's overlap, so the second sync reads it again. */
const recent = (daysAgo: number) => addDays(todayIn(), -daysAgo);

const base = process.env.TEST_DATABASE_URL;
const url = base ? testDatabaseUrl(base, 'worker') : undefined;

const item: ProviderItem = {
  externalId: 'item-1',
  status: 'UPDATED',
  statusDetail: 'SUCCESS',
  institutionName: 'Nubank',
  institutionImageUrl: null,
  consentExpiresAt: new Date('2027-11-01T00:00:00Z'),
};

const tx = (
  overrides: Partial<ProviderTransaction> & { externalId: string },
): ProviderTransaction => ({
  date: '2026-11-03',
  amountCents: -8990,
  status: 'POSTED',
  descriptionRaw: 'SUPERMERCADO DIA',
  merchantName: null,
  providerCategory: 'Groceries',
  operationType: null,
  installmentNumber: null,
  totalInstallments: null,
  providerBillId: null,
  ...overrides,
});

/** A provider whose data the test changes between syncs. */
class FakeProvider implements FinancialDataProvider {
  readonly name = 'fake';
  failure: ProviderError | null = null;
  transactions: Record<string, ProviderTransaction[]> = {};
  ranges: { from: string; to: string }[] = [];
  billCalls = 0;
  bills: ProviderBill[] = [];

  getItem(): Promise<ProviderItem> {
    return this.failure ? Promise.reject(this.failure) : Promise.resolve(item);
  }

  listAccounts() {
    return Promise.resolve([
      {
        externalId: 'acc-checking',
        type: 'CHECKING' as const,
        name: 'Conta',
        number: '1234',
        balanceCents: 500_000,
        creditLimitCents: null,
        availableCreditCents: null,
        closingDay: null,
        dueDay: null,
      },
      {
        externalId: 'acc-card',
        type: 'CREDIT_CARD' as const,
        name: 'Cartão',
        number: '9876',
        balanceCents: -150_000,
        creditLimitCents: 1_000_000,
        availableCreditCents: 850_000,
        closingDay: 3,
        dueDay: 10,
      },
    ]);
  }

  listTransactions(account: { externalId: string }, range: { from: string; to: string }) {
    this.ranges.push(range);
    return Promise.resolve(this.transactions[account.externalId] ?? []);
  }

  listBills() {
    this.billCalls += 1;
    return Promise.resolve(this.bills);
  }
}

describe.skipIf(!url)('SyncService (PostgreSQL)', () => {
  let db: PrismaClient;
  let provider: FakeProvider;
  let sync: SyncService;
  const events: { event: string; payload: unknown }[] = [];
  let workspaceId: string;
  let connectionId: string;

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  beforeEach(async () => {
    await truncateAll(db);
    events.length = 0;
    provider = new FakeProvider();
    const realtime = {
      publish: (_: string, event: string, payload: unknown) => {
        events.push({ event, payload });
        return Promise.resolve();
      },
    } as unknown as RealtimePublisher;
    const env = parseEnv({ REDIS_URL: 'redis://x:1', DATABASE_URL: url });
    sync = new SyncService(db, provider, env, realtime);

    const user = await db.user.create({
      data: { email: 'a@x.com', name: 'Ana', passwordHash: 'x' },
    });
    workspaceId = (await db.workspace.create({ data: { name: 'Casa' } })).id;
    connectionId = (
      await db.connection.create({
        data: { workspaceId, ownerId: user.id, externalId: 'item-1' },
      })
    ).id;
  });

  const transactions = () =>
    withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.findMany({ include: { category: true }, orderBy: { externalId: 'asc' } }),
    );

  it('imports accounts and a year of history the first time, then only recent days', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({ externalId: 't1' }),
        tx({
          externalId: 't2',
          amountCents: 320000,
          descriptionRaw: 'SALARIO',
          providerCategory: 'Salary',
        }),
      ],
    };
    const first = await sync.syncConnection(connectionId, 'INITIAL');
    expect(first).toMatchObject({
      status: 'SUCCEEDED',
      accountsUpserted: 2,
      transactionsUpserted: 2,
    });

    const accounts = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.account.findMany({ orderBy: { externalId: 'asc' } }),
    );
    expect(accounts.map((a) => [a.type, a.balanceCents, a.institutionName])).toEqual([
      ['CREDIT_CARD', -150000n, 'Nubank'],
      ['CHECKING', 500000n, 'Nubank'],
    ]);
    const rows = await transactions();
    expect(rows.map((r) => [r.description, r.category?.key, r.categorySource])).toEqual([
      ['Supermercado Dia', 'groceries', 'PROVIDER'],
      ['Salario', 'salary', 'PROVIDER'],
    ]);

    const connection = await db.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection.status).toBe('UPDATED');
    expect(connection.historySyncedAt).not.toBeNull();
    const [initialRange] = provider.ranges;
    const days =
      (Date.parse(initialRange?.to ?? '') - Date.parse(initialRange?.from ?? '')) / 86_400_000;
    expect(days).toBe(365);

    provider.ranges = [];
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const [incremental] = provider.ranges;
    const overlap =
      (Date.parse(incremental?.to ?? '') - Date.parse(incremental?.from ?? '')) / 86_400_000;
    expect(overlap).toBeLessThanOrEqual(8);
    expect(events.map((e) => e.event)).toContain('transactions:changed');
  });

  it('stores provider bills of cards at most once a day', async () => {
    provider.bills = [
      {
        externalId: 'bill-1',
        dueDate: '2026-11-10',
        totalCents: 150_000,
        minimumPaymentCents: 22_500,
        financeCharges: [{ type: 'IOF', amountCents: 380 }],
      },
    ];
    await sync.syncConnection(connectionId, 'INITIAL');
    await sync.syncConnection(connectionId, 'WEBHOOK');
    expect(provider.billCalls).toBe(1);
    const bills = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.creditCardBill.findMany(),
    );
    expect(bills).toEqual([
      expect.objectContaining({
        externalId: 'bill-1',
        totalCents: 150_000n,
        minimumPaymentCents: 22_500n,
        financeChargesCents: 380n,
      }),
    ]);
    expect(events.filter((e) => e.event === 'bill:updated')).toHaveLength(1);
  });

  it('never duplicates, follows bank changes and keeps the household edits', async () => {
    provider.transactions = { 'acc-checking': [tx({ externalId: 't1', status: 'PENDING' })] };
    await sync.syncConnection(connectionId, 'INITIAL');
    const [row] = await transactions();
    const custom = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.category.create({ data: { workspaceId, name: 'Feira', kind: 'EXPENSE' } }),
    );
    await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.update({
        where: { id: row?.id ?? '' },
        data: { categoryId: custom.id, categorySource: 'USER', notes: 'semana' },
      }),
    );

    provider.transactions = {
      'acc-checking': [tx({ externalId: 't1', status: 'POSTED', amountCents: -9990 })],
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const rows = await transactions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      status: 'POSTED',
      amountCents: -9990n,
      categoryId: custom.id,
      categorySource: 'USER',
      notes: 'semana',
    });
  });

  it('takes the merchant a card reports later, keeping renames and picked categories', async () => {
    const generic = {
      descriptionRaw: 'Compra a Vista sem Juros MasterCard',
      providerCategory: 'Interests charged',
    };
    provider.transactions = {
      'acc-card': [
        tx({ externalId: 'c1', status: 'PENDING', ...generic }),
        tx({ externalId: 'c2', status: 'PENDING', ...generic }),
        tx({ externalId: 'c3', status: 'PENDING', ...generic }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    const custom = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.category.create({ data: { workspaceId, name: 'Presentes', kind: 'EXPENSE' } }),
    );
    await withTenant(db, { workspaceId, userId: null }, async (t) => {
      await t.transaction.updateMany({
        where: { externalId: 'c2' },
        data: { description: 'Presente da Ana' },
      });
      await t.transaction.updateMany({
        where: { externalId: 'c3' },
        data: { categoryId: custom.id, categorySource: 'USER' },
      });
    });

    const named = { descriptionRaw: 'PANVEL FILIAL 532', providerCategory: 'Pharmacy' };
    provider.transactions = {
      'acc-card': ['c1', 'c2', 'c3'].map((externalId) =>
        tx({ externalId, status: 'PENDING', ...named }),
      ),
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const [c1, c2, c3] = await transactions();
    expect(c1).toMatchObject({
      descriptionRaw: 'PANVEL FILIAL 532',
      description: 'Panvel Filial 532',
      providerCategory: 'Pharmacy',
      categorySource: 'PROVIDER',
    });
    expect(c1?.category?.key).toBe('pharmacy');
    expect(c2).toMatchObject({ description: 'Presente da Ana', categorySource: 'PROVIDER' });
    expect(c2?.category?.key).toBe('pharmacy');
    expect(c3).toMatchObject({
      description: 'Panvel Filial 532',
      categoryId: custom.id,
      categorySource: 'USER',
    });
  });

  it('never gives money out an income category, even when the bank tags it as income', async () => {
    const income = {
      descriptionRaw: 'Limite convertido em saldo',
      providerCategory: 'Non-recurring income',
    };
    provider.transactions = {
      'acc-card': [tx({ externalId: 'l1', amountCents: -21134, ...income })],
      'acc-checking': [tx({ externalId: 'l2', amountCents: 21134, ...income })],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    const rows = await transactions();
    const out = rows.find((row) => row.externalId === 'l1');
    const received = rows.find((row) => row.externalId === 'l2');
    expect(out?.categoryId).toBeNull();
    expect(received?.category?.key).toBe('other_income');

    // A person's income category on money in goes when the bank turns it into money out.
    await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.update({ where: { id: received?.id ?? '' }, data: { categorySource: 'USER' } }),
    );
    provider.transactions = {
      'acc-checking': [tx({ externalId: 'l2', amountCents: -21134, ...income })],
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const flipped = (await transactions()).find((row) => row.externalId === 'l2');
    expect(flipped).toMatchObject({ amountCents: -21134n, categoryId: null });
  });

  it('pairs the card bill payment with the payment received on the card', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'pay',
          date: '2026-10-10',
          amountCents: -150000,
          descriptionRaw: 'PAGAMENTO FATURA',
          providerCategory: null,
        }),
      ],
      'acc-card': [
        tx({
          externalId: 'recv',
          date: '2026-10-11',
          amountCents: 150000,
          descriptionRaw: 'PAGAMENTO RECEBIDO',
          providerCategory: null,
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    const rows = await transactions();
    expect(rows[0]?.transferPairId).toBeTruthy();
    expect(rows[0]?.transferPairId).toBe(rows[1]?.transferPairId);
    expect(rows.map((r) => r.category?.key)).toEqual(['card_payment', 'card_payment']);
  });

  it('waits for the card credit instead of pairing the bill payment with a same-amount transfer', async () => {
    // Money from a savings box went by Pix to checking, which paid the bill; the card side came
    // a sync later (Inter).
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'fatura',
          date: recent(1),
          amountCents: -105561,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
          providerCategory: 'Transfers',
        }),
        tx({
          externalId: 'box',
          date: recent(1),
          amountCents: 105561,
          descriptionRaw: 'Dinheiro retirado Cofrinho da virada',
          providerCategory: 'Same person transfer',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect((await transactions()).every((row) => row.transferPairId === null)).toBe(true);

    provider.transactions['acc-card'] = [
      tx({
        externalId: 'recv',
        date: recent(0),
        amountCents: 105561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        operationType: 'PAGAMENTO_FATURA',
      }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    const pair = (id: string) => rows.find((row) => row.externalId === id)?.transferPairId;
    expect(pair('fatura')).toBeTruthy();
    expect(pair('fatura')).toBe(pair('recv'));
    expect(pair('box')).toBeNull();
    expect(rows.find((row) => row.externalId === 'recv')?.operationType).toBe('PAGAMENTO_FATURA');
  });

  it('ignores a PENDING row the bank replaced with a POSTED one, and pairs the new one', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'pending',
          date: recent(2),
          amountCents: -64152,
          status: 'PENDING',
          descriptionRaw: 'Débito automático fatura - Débito Automático Fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [
        tx({
          externalId: 'recv',
          date: recent(2),
          amountCents: 64152,
          status: 'PENDING',
          descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
          providerCategory: 'Transfer - Internal',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect(
      (await transactions()).find((row) => row.externalId === 'pending')?.transferPairId,
    ).toBeTruthy();

    // Settled under another id: the PENDING one is no longer returned.
    provider.transactions['acc-checking'] = [
      tx({
        externalId: 'posted',
        date: recent(2),
        amountCents: -64152,
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
        providerCategory: 'Transfers',
      }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('pending')).toMatchObject({ ignored: true, transferPairId: null });
    expect(byId('posted')?.transferPairId).toBeTruthy();
    expect(byId('posted')?.transferPairId).toBe(byId('recv')?.transferPairId);
  });

  it('lets one POSTED row replace only one PENDING row', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({ externalId: 'p1', date: recent(2), status: 'PENDING', amountCents: -5000 }),
        tx({ externalId: 'p2', date: recent(2), status: 'PENDING', amountCents: -5000 }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'posted', date: recent(1), amountCents: -5000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const ignored = (await transactions()).filter((row) => row.ignored);
    expect(ignored).toHaveLength(1);
  });

  it('keeps a PENDING row the provider still returns, or that nothing replaced', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({ externalId: 'still', date: recent(1), status: 'PENDING', amountCents: -1000 }),
        tx({ externalId: 'gone', date: recent(1), status: 'PENDING', amountCents: -2000 }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'still', date: recent(1), status: 'PENDING', amountCents: -1000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    expect(rows.map((row) => [row.externalId, row.ignored])).toEqual([
      ['gone', false],
      ['still', false],
    ]);
  });

  it('deletes what the provider deleted', async () => {
    provider.transactions = {
      'acc-checking': [tx({ externalId: 't1' }), tx({ externalId: 't2' })],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect(await sync.deleteTransactions(connectionId, ['t1'])).toBe(1);
    expect((await transactions()).map((r) => r.externalId)).toEqual(['t2']);
  });

  it('marks the connection when the provider cannot be used, without retrying', async () => {
    provider.failure = new ProviderError('PROVIDER_NOT_CONFIGURED', false);
    const outcome = await sync.syncConnection(connectionId, 'INITIAL');
    expect(outcome).toMatchObject({ status: 'FAILED', errorCode: 'PROVIDER_NOT_CONFIGURED' });
    const connection = await db.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection).toMatchObject({ status: 'ERROR', statusDetail: 'PROVIDER_NOT_CONFIGURED' });
    expect(events.at(-1)).toMatchObject({ event: 'sync:progress', payload: { status: 'failed' } });
  });

  it('rethrows retryable failures for BullMQ to retry', async () => {
    provider.failure = new ProviderError('PROVIDER_UNAVAILABLE', true);
    await expect(sync.syncConnection(connectionId, 'WEBHOOK')).rejects.toThrow(ProviderError);
  });

  it('lists connections that missed their daily sync', async () => {
    expect(await sync.staleConnectionIds()).toEqual([connectionId]);
    await sync.syncConnection(connectionId, 'INITIAL');
    expect(await sync.staleConnectionIds()).toEqual([]);
  });
});
