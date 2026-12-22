import {
  applyTransferMatching,
  createDbClient,
  loadCardStates,
  type PrismaClient,
  withTenant,
} from '@facilitu/db';
import { syncJobs } from '@facilitu/contracts';
import { addDays, todayIn } from '@facilitu/domain';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from '@facilitu/db/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Job, Queue } from 'bullmq';

import { parseEnv } from '../config/env.js';
import {
  type BankConnector,
  type ConnectionReader,
  type ConnectorCapabilities,
  type ProviderAccount,
  type ProviderAccountRef,
  type ProviderBill,
  ProviderError,
  type ProviderItem,
  type ProviderTransaction,
  type SyncRequest,
} from '../provider/connector.js';
import { ConnectorRegistry } from '../provider/connector-registry.js';
import { pluggyMappers } from '../provider/pluggy.connector.js';
import type { RealtimePublisher } from '../realtime/realtime.publisher.js';
import { ReconcileScheduler } from './reconcile.scheduler.js';
import { SyncProcessor } from './sync.processor.js';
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
  descriptionClean: null,
  descriptionIsFallback: false,
  merchantName: null,
  providerCategory: 'Groceries',
  operationType: null,
  providerId: null,
  installmentNumber: null,
  totalInstallments: null,
  providerBillId: null,
  ...overrides,
});

/** A connector whose data the test changes between syncs. Pages one transaction at a time. */
class FakeConnector implements BankConnector {
  readonly provider = 'fake-bank';
  readonly capabilities: ConnectorCapabilities = {
    balances: true,
    transactions: { bank: true, card: true },
    bills: { refreshHours: 20 },
    positions: false,
    investmentMovements: false,
    maxHistoryDays: null,
    events: ['polling'],
  };
  failure: ProviderError | null = null;
  /** The checking account's name: a bank's own bill payment text counts only on its account. */
  checkingName = 'NUBANK CONTA';
  /** Accounts whose reads answer the same page token forever. */
  stuckPaging = new Set<string>();
  pageCalls = 0;
  checkingBalance: ProviderAccount['balance'] = {
    cents: 500_000,
    currency: 'BRL',
    observedAt: new Date('2026-11-05T12:00:00Z'),
  };
  transactions: Record<string, ProviderTransaction[]> = {};
  ranges: { from: string; to: string }[] = [];
  billCalls = 0;
  bills: ProviderBill[] = [];

  reader(): ConnectionReader {
    return {
      getItem: () => (this.failure ? Promise.reject(this.failure) : Promise.resolve(item)),
      listAccounts: () => Promise.resolve(this.accounts()),
      listTransactions: (account, request) => Promise.resolve(this.page(account, request)),
      listBills: () => {
        this.billCalls += 1;
        return Promise.resolve(this.bills);
      },
    };
  }

  /** Lists the card before the checking account, so sync reads it first. */
  cardFirst = false;

  private accounts(): ProviderAccount[] {
    const accounts: ProviderAccount[] = [
      {
        externalId: 'acc-checking',
        type: 'CHECKING',
        name: this.checkingName,
        number: '1234',
        balance: this.checkingBalance,
        creditLimitCents: null,
        availableCreditCents: null,
        closingDay: null,
        dueDay: null,
      },
      {
        externalId: 'acc-card',
        type: 'CREDIT_CARD',
        name: 'Cartão',
        number: '9876',
        balance: { cents: -150_000, currency: 'BRL', observedAt: new Date() },
        creditLimitCents: 1_000_000,
        availableCreditCents: 850_000,
        closingDay: 3,
        dueDay: 10,
      },
    ];
    return this.cardFirst ? accounts.reverse() : accounts;
  }

  /** Accounts whose transaction reads fail with a retryable provider error. */
  failingReads = new Set<string>();

  private page(account: ProviderAccountRef, request: SyncRequest) {
    this.pageCalls += 1;
    if (this.failingReads.has(account.externalId)) {
      throw new ProviderError('PROVIDER_UNAVAILABLE', true);
    }
    if (this.stuckPaging.has(account.externalId)) return { items: [], nextPageToken: 'same' };
    const index = Number(request.pageToken ?? 0);
    if (index === 0) this.ranges.push({ from: request.from, to: request.to });
    const all = this.transactions[account.externalId] ?? [];
    return {
      items: all.slice(index, index + 1),
      ...(index + 1 < all.length ? { nextPageToken: String(index + 1) } : {}),
    };
  }
}

describe.skipIf(!url)('SyncService (PostgreSQL)', () => {
  let db: PrismaClient;
  let provider: FakeConnector;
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
    provider = new FakeConnector();
    const realtime = {
      publish: (_: string, event: string, payload: unknown) => {
        events.push({ event, payload });
        return Promise.resolve();
      },
    } as unknown as RealtimePublisher;
    const env = parseEnv({ REDIS_URL: 'redis://x:1', DATABASE_URL: url });
    sync = new SyncService(db, new ConnectorRegistry([provider]), env, realtime);

    const user = await db.user.create({
      data: { email: 'a@x.com', name: 'Ana', passwordHash: 'x' },
    });
    workspaceId = (await db.workspace.create({ data: { name: 'Casa' } })).id;
    connectionId = (
      await db.connection.create({
        data: { workspaceId, ownerId: user.id, provider: 'fake-bank', externalId: 'item-1' },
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
        payments: [{ externalId: 'pay-1', date: '2026-10-09', amountCents: 120_000 }],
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
        payments: [{ externalId: 'pay-1', date: '2026-10-09', amountCents: 120_000 }],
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

    const named = { descriptionRaw: 'DROGARIA AZUL 100', providerCategory: 'Pharmacy' };
    provider.transactions = {
      'acc-card': ['c1', 'c2', 'c3'].map((externalId) =>
        tx({ externalId, status: 'PENDING', ...named }),
      ),
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const [c1, c2, c3] = await transactions();
    expect(c1).toMatchObject({
      descriptionRaw: 'DROGARIA AZUL 100',
      description: 'Drogaria Azul 100',
      providerCategory: 'Pharmacy',
      categorySource: 'PROVIDER',
    });
    expect(c1?.category?.key).toBe('pharmacy');
    expect(c2).toMatchObject({ description: 'Presente da Ana', categorySource: 'PROVIDER' });
    expect(c2?.category?.key).toBe('pharmacy');
    expect(c3).toMatchObject({
      description: 'Drogaria Azul 100',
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
      'acc-card': [tx({ externalId: 'l1', amountCents: -20000, ...income })],
      'acc-checking': [tx({ externalId: 'l2', amountCents: 20000, ...income })],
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
      'acc-checking': [tx({ externalId: 'l2', amountCents: -20000, ...income })],
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const flipped = (await transactions()).find((row) => row.externalId === 'l2');
    expect(flipped).toMatchObject({ amountCents: -20000n, categoryId: null });
  });

  it('pairs the card bill payment with the payment received on the card', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'pay',
          date: '2026-10-10',
          amountCents: -150000,
          descriptionRaw: 'Pagamento de fatura',
          providerCategory: null,
        }),
      ],
      'acc-card': [
        tx({
          externalId: 'recv',
          date: '2026-10-11',
          amountCents: 150000,
          descriptionRaw: 'Pagamento recebido',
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
    provider.checkingName = 'BANCO INTER TITULAR';
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'fatura',
          date: recent(1),
          amountCents: -120000,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
          providerCategory: 'Transfers',
        }),
        tx({
          externalId: 'box',
          date: recent(1),
          amountCents: 120000,
          descriptionRaw: 'Dinheiro retirado Cofrinho reserva',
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
        amountCents: 120000,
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

  it('ignores a PENDING row the bank re-issued under its own id, and pairs the new one', async () => {
    provider.checkingName = 'BANCO INTER TITULAR';
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'pending',
          providerId: 'pid-bill',
          date: recent(2),
          amountCents: -70000,
          status: 'PENDING',
          descriptionRaw: 'Débito automático fatura - Débito Automático Fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [
        // POSTED on the card side: two PENDING legs never pair.
        tx({
          externalId: 'recv',
          date: recent(2),
          amountCents: 70000,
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
        providerId: 'pid-bill',
        date: recent(2),
        amountCents: -70000,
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
        tx({
          externalId: 'p1',
          providerId: 'pid-same',
          date: recent(2),
          status: 'PENDING',
          amountCents: -5000,
        }),
        tx({
          externalId: 'p2',
          providerId: 'pid-same',
          date: recent(2),
          status: 'PENDING',
          amountCents: -5000,
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'posted', providerId: 'pid-same', date: recent(1), amountCents: -5000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).filter((row) => row.ignored)).toHaveLength(1);
    // The POSTED row stays taken on later syncs too.
    await sync.syncConnection(connectionId, 'MANUAL');
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).filter((row) => row.ignored)).toHaveLength(1);
  });

  it('pairs a card payment once while the bank returns its PENDING and POSTED copies', async () => {
    const debit = tx({
      externalId: 'debit',
      date: recent(3),
      amountCents: -30000,
      descriptionRaw: 'Pagamento de fatura',
      providerCategory: 'Transfers',
    });
    const pendingCredit = tx({
      externalId: 'credit-pending',
      date: recent(3),
      amountCents: 30000,
      status: 'PENDING',
      descriptionRaw: 'Pagamento recebido',
      providerCategory: 'Credit card payment',
    });
    provider.transactions = { 'acc-checking': [debit], 'acc-card': [pendingCredit] };
    await sync.syncConnection(connectionId, 'INITIAL');

    // Both copies come back, next to a same-amount Pix to oneself.
    const pixOut = tx({
      externalId: 'pix-out',
      date: recent(1),
      amountCents: -30000,
      descriptionRaw: 'Pix enviado',
      providerCategory: 'Same person transfer',
    });
    provider.transactions = {
      'acc-checking': [debit, pixOut],
      'acc-card': [
        pendingCredit,
        tx({
          externalId: 'credit-posted',
          date: recent(1),
          amountCents: 30000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
    };
    // The Pix lands on a second, manual account of the household.
    await withTenant(db, { workspaceId, userId: null }, async (t) => {
      const checking = await t.account.findFirstOrThrow({ where: { externalId: 'acc-checking' } });
      const savings = await t.account.create({
        data: {
          workspaceId,
          ownerId: checking.ownerId,
          source: 'MANUAL',
          type: 'SAVINGS',
          name: 'Poupança',
        },
      });
      await t.transaction.create({
        data: {
          workspaceId,
          accountId: savings.id,
          externalId: 'pix-in',
          source: 'MANUAL',
          date: new Date(`${recent(1)}T00:00:00.000Z`),
          amountCents: 30000n,
          descriptionRaw: 'Pix recebido',
          description: 'Pix recebido',
          providerCategory: 'Same person transfer',
        },
      });
    });
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    const pair = (id: string) => rows.find((row) => row.externalId === id)?.transferPairId;
    expect(pair('credit-posted')).toBeNull();
    expect(pair('pix-out')).toBeTruthy();
    expect(pair('pix-out')).toBe(pair('pix-in'));
  });

  it('keeps a POSTED row taken after a person hides the row it replaced', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'p1',
          providerId: 'pid-same',
          date: recent(2),
          status: 'PENDING',
          amountCents: -5000,
        }),
        tx({
          externalId: 'p2',
          providerId: 'pid-same',
          date: recent(2),
          status: 'PENDING',
          amountCents: -5000,
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'posted', providerId: 'pid-same', date: recent(1), amountCents: -5000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const hiddenId = (await transactions()).find((row) => row.ignored)?.externalId;
    await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.updateMany({
        where: { externalId: hiddenId },
        data: { ignored: true, hiddenBySync: false },
      }),
    );
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).filter((row) => row.ignored)).toHaveLength(1);
  });

  it('a provider deletion never leaves a pair with one leg', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'debit',
          date: recent(2),
          amountCents: -10000,
          descriptionRaw: 'Pagamento de fatura',
          providerCategory: 'Transfers',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    // The card credit lands before matching ran on it.
    await withTenant(db, { workspaceId, userId: null }, async (t) => {
      const card = await t.account.findFirstOrThrow({ where: { externalId: 'acc-card' } });
      await t.transaction.create({
        data: {
          workspaceId,
          accountId: card.id,
          externalId: 'credit',
          source: 'PROVIDER',
          date: new Date(`${recent(2)}T00:00:00.000Z`),
          amountCents: 10000n,
          descriptionRaw: 'Pagamento recebido',
          description: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        },
      });
    });
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let matchedOnce = () => {};
    const matched = new Promise<void>((resolve) => {
      matchedOnce = resolve;
    });
    const matching = withTenant(db, { workspaceId, userId: null }, async (t) => {
      await applyTransferMatching(t, workspaceId, recent(3), recent(0));
      matchedOnce();
      await gate;
    });
    await matched;
    const deletion = sync.deleteTransactions(connectionId, ['credit']);
    setTimeout(release, 300);
    await matching;
    await deletion;
    expect(await transactions()).toEqual([
      expect.objectContaining({ externalId: 'debit', transferPairId: null }),
    ]);
  });

  it('never hides a renamed or tax-flagged PENDING row', async () => {
    for (const [externalId, data] of [
      ['renamed', { description: 'Remédio da Ana' }],
      ['tax', { taxDeductible: true }],
    ] as const) {
      await truncateAll(db);
      const user = await db.user.create({
        data: { email: `${externalId}@x.com`, name: 'A', passwordHash: 'x' },
      });
      workspaceId = (await db.workspace.create({ data: { name: 'Casa' } })).id;
      connectionId = (
        await db.connection.create({
          data: { workspaceId, ownerId: user.id, provider: 'fake-bank', externalId: 'item-1' },
        })
      ).id;
      const pending = tx({
        externalId,
        providerId: `pid-${externalId}`,
        date: recent(2),
        status: 'PENDING',
        amountCents: -5000,
        descriptionRaw: 'DROGARIA X',
      });
      provider.transactions = { 'acc-checking': [pending] };
      await sync.syncConnection(connectionId, 'INITIAL');
      await withTenant(db, { workspaceId, userId: null }, (t) =>
        t.transaction.updateMany({ where: { externalId }, data }),
      );
      provider.transactions['acc-checking'] = [
        tx({
          externalId: `${externalId}-posted`,
          date: recent(1),
          amountCents: -5000,
          descriptionRaw: 'DROGARIA X',
        }),
      ];
      await sync.syncConnection(connectionId, 'MANUAL');
      expect((await transactions()).find((row) => row.externalId === externalId)?.ignored).toBe(
        false,
      );
    }
  });

  it('the exact provider id wins over a nearer look-alike', async () => {
    const bill = (externalId: string, date: string, extra = {}) =>
      tx({
        externalId,
        date,
        amountCents: -60000,
        descriptionRaw: 'Pagamento de fatura',
        providerCategory: 'Transfers',
        ...extra,
      });
    provider.transactions = {
      'acc-checking': [bill('pending', recent(4), { status: 'PENDING', providerId: 'identity-7' })],
      'acc-card': [
        tx({
          externalId: 'credit',
          date: recent(4),
          amountCents: 60000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      bill('lookalike', recent(3)),
      bill('reissued', recent(1), { providerId: 'identity-7' }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('pending')).toMatchObject({ ignored: true, replacedById: byId('reissued')?.id });
    expect(byId('reissued')?.transferPairId).toBe(byId('credit')?.transferPairId);
    expect(byId('lookalike')?.transferPairId).toBeNull();
  });

  it('the same provider id is the same transaction, whatever the text', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'old',
          date: recent(2),
          status: 'PENDING',
          amountCents: -7000,
          descriptionRaw: 'COMPRA PENDENTE',
          providerCategory: null,
          providerId: 'of-123',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [
      tx({
        externalId: 'new',
        date: recent(1),
        amountCents: -7000,
        descriptionRaw: 'PADARIA CENTRAL',
        providerCategory: null,
        providerId: 'of-123',
      }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).find((row) => row.externalId === 'old')?.ignored).toBe(true);
  });

  it('never hides a PENDING row without the institution id, whatever else matches', async () => {
    // Same amount and text, a bill payment and a refund, a missing description, an uncategorized
    // purchase: none of it is the bank saying it is the same transaction.
    const shapes = [
      { descriptionRaw: 'Pagamento de fatura', providerCategory: 'Transfers', amountCents: -25000 },
      {
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
        amountCents: 25000,
      },
      { descriptionRaw: '-', providerCategory: null, amountCents: -4000 },
      { descriptionRaw: 'RESTAURANTE BOM PRATO', providerCategory: null, amountCents: -15000 },
    ];
    provider.transactions = {
      'acc-checking': shapes.map((shape, index) =>
        tx({ ...shape, externalId: `p${String(index)}`, date: recent(2), status: 'PENDING' }),
      ),
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = shapes.map((shape, index) =>
      tx({ ...shape, externalId: `q${String(index)}`, date: recent(1) }),
    );
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).filter((row) => row.ignored)).toEqual([]);
  });

  it('never hides a PENDING row a member edited', async () => {
    const pending = tx({
      externalId: 'p',
      providerId: 'pid-e',
      date: recent(2),
      status: 'PENDING',
      amountCents: -5000,
    });
    provider.transactions = { 'acc-checking': [pending] };
    await sync.syncConnection(connectionId, 'INITIAL');
    await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.updateMany({ where: { externalId: 'p' }, data: { notes: 'presente' } }),
    );
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'posted', providerId: 'pid-e', date: recent(1), amountCents: -5000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).find((row) => row.externalId === 'p')?.ignored).toBe(false);
  });

  it('never takes a split part for a replacement', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'gone',
          providerId: 'pid-s',
          date: recent(2),
          status: 'PENDING',
          amountCents: -5000,
        }),
        tx({ externalId: 'whole', providerId: 'pid-s', date: recent(1), amountCents: -10000 }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    await withTenant(db, { workspaceId, userId: null }, async (t) => {
      const whole = await t.transaction.findFirstOrThrow({ where: { externalId: 'whole' } });
      await t.transaction.update({ where: { id: whole.id }, data: { isSplit: true } });
      for (const part of [1, 2]) {
        await t.transaction.create({
          data: {
            workspaceId,
            accountId: whole.accountId,
            source: 'MANUAL',
            date: whole.date,
            amountCents: -5000n,
            descriptionRaw: `parte ${String(part)}`,
            description: `parte ${String(part)}`,
            parentId: whole.id,
          },
        });
      }
    });
    provider.transactions['acc-checking'] = [
      tx({ externalId: 'whole', providerId: 'pid-s', date: recent(1), amountCents: -10000 }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect((await transactions()).find((row) => row.externalId === 'gone')?.ignored).toBe(false);
  });

  it('moves a replaced card credit’s pair to its replacement while the pair still pays', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'debit',
          date: recent(7),
          amountCents: -25000,
          descriptionRaw: 'Pagamento de fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [
        tx({
          externalId: 'pending-credit',
          providerId: 'pid-credit',
          date: recent(6),
          amountCents: 25000,
          status: 'PENDING',
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    const before = await transactions();
    const pairId = before.find((row) => row.externalId === 'debit')?.transferPairId;
    expect(pairId).toBeTruthy();

    // Settled five days after the debit: the pair moves to it.
    provider.transactions['acc-card'] = [
      tx({
        externalId: 'posted-credit',
        providerId: 'pid-credit',
        date: recent(2),
        amountCents: 25000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    ];
    await sync.syncConnection(connectionId, 'MANUAL');
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('pending-credit')).toMatchObject({ ignored: true, transferPairId: null });
    expect(byId('posted-credit')?.transferPairId).toBe(pairId);
    expect(byId('debit')?.transferPairId).toBe(pairId);
  });

  it('releases the debit when the replacement no longer pays the bill with it', async () => {
    // Inter: a POSTED bill payment and the card's text-only PENDING credit a day later.
    // Keep the pending credit inside the overlap when UTC has advanced past São Paulo's day.
    provider.checkingName = 'BANCO INTER TITULAR';
    const pending = tx({
      externalId: 'pending-credit',
      providerId: 'pid-credit',
      date: recent(6),
      amountCents: 25000,
      status: 'PENDING',
      descriptionRaw: 'Pagamento on line',
      providerCategory: null,
    });
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'debit',
          date: recent(7),
          amountCents: -25000,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [pending],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect((await transactions()).find((row) => row.externalId === 'debit')?.transferPairId).toBe(
      (await transactions()).find((row) => row.externalId === 'pending-credit')?.transferPairId,
    );
    expect(
      (await transactions()).find((row) => row.externalId === 'debit')?.transferPairId,
    ).toBeTruthy();

    // It settles five days after the PENDING copy, six after the debit: no longer one payment
    // the bill can count, so no row keeps the pair.
    provider.transactions['acc-card'] = [
      { ...pending, externalId: 'posted-credit', date: recent(1), status: 'POSTED' },
    ];
    expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
    });
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('pending-credit')).toMatchObject({ ignored: true, transferPairId: null });
    expect(byId('posted-credit')?.transferPairId).toBeNull();
    expect(byId('debit')?.transferPairId).toBeNull();
    // Storage and the bill agree: no stored pair the loader would reject.
    const { states } = await withTenant(db, { workspaceId, userId: null }, (t) =>
      loadCardStates(t, workspaceId, todayIn()),
    );
    expect(states.flatMap((state) => state.bills).every((bill) => bill.paidCents === 0)).toBe(true);
  });

  it('releases the debit when the replacement’s card identity disagrees with itself', async () => {
    // Inter: the pair moves to the POSTED replacement, but another PENDING copy of that card
    // identity arrives with another amount: the bill counts none of it, so no pair stays.
    provider.checkingName = 'BANCO INTER TITULAR';
    const pending = tx({
      externalId: 'pending-credit',
      providerId: 'pid-credit',
      date: recent(5),
      amountCents: 25000,
      status: 'PENDING',
      descriptionRaw: 'Pagamento on line',
      providerCategory: null,
    });
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'debit',
          date: recent(6),
          amountCents: -25000,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [pending],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect(
      (await transactions()).find((row) => row.externalId === 'debit')?.transferPairId,
    ).toBeTruthy();

    provider.transactions['acc-card'] = [
      { ...pending, externalId: 'posted-credit', date: recent(2), status: 'POSTED' },
      { ...pending, externalId: 'other-copy', date: recent(2), amountCents: 12000 },
    ];
    expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
    });
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('posted-credit')?.transferPairId).toBeNull();
    expect(byId('debit')?.transferPairId).toBeNull();
  });

  it('releases two card pairs whose debits the bank gives one institution id', async () => {
    // Inter: two bill payments pair with their card credits. A later read gives both debits the
    // same institution id: the bill counts neither pair, so no row may keep one.
    provider.checkingName = 'BANCO INTER TITULAR';
    const debit = (externalId: string, daysAgo: number, amountCents: number) =>
      tx({
        externalId,
        date: recent(daysAgo),
        amountCents: -amountCents,
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
        providerCategory: 'Transfers',
      });
    const credit = (externalId: string, daysAgo: number, amountCents: number, providerId: string) =>
      tx({
        externalId,
        providerId,
        date: recent(daysAgo),
        amountCents,
        status: 'PENDING',
        descriptionRaw: 'Pagamento on line',
        providerCategory: null,
      });
    const firstCredit = credit('credit-1', 6, 10000, 'pid-c1');
    provider.transactions = {
      'acc-checking': [debit('debit-1', 7, 10000), debit('debit-2', 6, 15000)],
      'acc-card': [firstCredit, credit('credit-2', 5, 15000, 'pid-c2')],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    const paired = (await transactions()).filter((row) => row.transferPairId !== null);
    expect(paired).toHaveLength(4);

    provider.transactions = {
      'acc-checking': [
        { ...debit('debit-1', 7, 10000), providerId: 'pid-debit' },
        { ...debit('debit-2', 6, 15000), providerId: 'pid-debit' },
      ],
      'acc-card': [
        { ...firstCredit, externalId: 'credit-1-posted', date: recent(4), status: 'POSTED' },
        credit('credit-2', 5, 15000, 'pid-c2'),
      ],
    };
    expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
    });
    const rows = await transactions();
    const byId = (id: string) => rows.find((row) => row.externalId === id);
    expect(byId('debit-1')?.transferPairId).toBeNull();
    expect(byId('debit-2')?.transferPairId).toBeNull();
    expect(rows.filter((row) => row.transferPairId !== null)).toHaveLength(0);
  });

  for (const cardFirst of [false, true]) {
    it(`releases debits a card update makes contested, reading the ${cardFirst ? 'card' : 'checking account'} first`, async () => {
      // Inter: two bill payments pair with their card credits. The R$150 credit turns into a
      // refund (its pair stays stored, the bill counts only R$100). Then one read gives both
      // debits one institution id and makes the R$150 credit a payment again: two pairs claim one
      // debit identity, whichever account the read takes first.
      provider.checkingName = 'BANCO INTER TITULAR';
      provider.cardFirst = cardFirst;
      const debit = (externalId: string, daysAgo: number, amountCents: number) =>
        tx({
          externalId,
          date: recent(daysAgo),
          amountCents: -amountCents,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
          providerCategory: 'Transfers',
        });
      const credit = (externalId: string, daysAgo: number, amountCents: number) =>
        tx({
          externalId,
          date: recent(daysAgo),
          amountCents,
          status: 'PENDING',
          descriptionRaw: 'Pagamento on line',
          providerCategory: null,
        });
      const debits = [debit('debit-1', 7, 10000), debit('debit-2', 6, 15000)];
      const credits = [credit('credit-1', 6, 10000), credit('credit-2', 5, 15000)];
      provider.transactions = { 'acc-checking': debits, 'acc-card': credits };
      await sync.syncConnection(connectionId, 'INITIAL');
      expect((await transactions()).filter((row) => row.transferPairId !== null)).toHaveLength(4);

      provider.transactions['acc-card'] = [
        credits[0] ?? credit('credit-1', 6, 10000),
        { ...credit('credit-2', 5, 15000), operationType: 'ESTORNO' },
      ];
      await sync.syncConnection(connectionId, 'MANUAL');

      provider.transactions = {
        'acc-checking': debits.map((row) => ({ ...row, providerId: 'pid-debit' })),
        // The card feed names the R$150 credit's operation again: a bill payment, no longer a refund.
        'acc-card': credits.map((row) =>
          row.externalId === 'credit-2' ? { ...row, operationType: 'PAGAMENTO_FATURA' } : row,
        ),
      };
      expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
        status: 'SUCCEEDED',
      });
      const rows = await transactions();
      expect(rows.find((row) => row.externalId === 'debit-1')?.transferPairId).toBeNull();
      expect(rows.find((row) => row.externalId === 'debit-2')?.transferPairId).toBeNull();
      expect(rows.filter((row) => row.transferPairId !== null)).toHaveLength(0);
    });
  }

  it('releases debits made contested even when a later account read fails', async () => {
    // Inter: two bill payments pair with their card credits. The next read gives both debits
    // one institution id, then the card read fails: the ids are written, so the pairs resting on
    // them must go too, even though the run fails.
    provider.checkingName = 'BANCO INTER TITULAR';
    const debit = (externalId: string, daysAgo: number, amountCents: number) =>
      tx({
        externalId,
        date: recent(daysAgo),
        amountCents: -amountCents,
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
        providerCategory: 'Transfers',
      });
    const credit = (externalId: string, daysAgo: number, amountCents: number) =>
      tx({
        externalId,
        date: recent(daysAgo),
        amountCents,
        status: 'PENDING',
        descriptionRaw: 'Pagamento on line',
        providerCategory: null,
      });
    const debits = [debit('debit-1', 7, 10000), debit('debit-2', 6, 15000)];
    provider.transactions = {
      'acc-checking': debits,
      'acc-card': [credit('credit-1', 6, 10000), credit('credit-2', 5, 15000)],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect((await transactions()).filter((row) => row.transferPairId !== null)).toHaveLength(4);

    provider.transactions['acc-checking'] = debits.map((row) => ({
      ...row,
      providerId: 'pid-debit',
    }));
    provider.failingReads.add('acc-card');
    // A retryable provider error fails the run and reaches the queue for a retry.
    await expect(sync.syncConnection(connectionId, 'MANUAL')).rejects.toThrow(ProviderError);
    const rows = await transactions();
    expect(rows.find((row) => row.externalId === 'debit-1')?.providerId).toBe('pid-debit');
    expect(rows.filter((row) => row.transferPairId !== null)).toHaveLength(0);

    // The next read succeeds and gives each debit its own institution id: both pairs come back.
    provider.failingReads.clear();
    provider.transactions['acc-checking'] = debits.map((row, index) => ({
      ...row,
      providerId: `pid-debit-${String(index)}`,
    }));
    expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
      status: 'SUCCEEDED',
    });
    expect((await transactions()).filter((row) => row.transferPairId !== null)).toHaveLength(4);
  });

  for (const cardFirst of [false, true]) {
    it(`keeps a valid pair when the same read resolves a debit conflict, reading the ${cardFirst ? 'card' : 'checking account'} first`, async () => {
      // Inter: two bill payments pair with their card credits. One read gives both debits one
      // institution id and makes the R$150 credit a refund: once every account is written only
      // the R$100 pair claims that id, so it stays, whichever account the read takes first.
      provider.checkingName = 'BANCO INTER TITULAR';
      provider.cardFirst = cardFirst;
      const debit = (externalId: string, daysAgo: number, amountCents: number) =>
        tx({
          externalId,
          date: recent(daysAgo),
          amountCents: -amountCents,
          descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
          providerCategory: 'Transfers',
        });
      const credit = (externalId: string, daysAgo: number, amountCents: number) =>
        tx({
          externalId,
          date: recent(daysAgo),
          amountCents,
          status: 'PENDING',
          descriptionRaw: 'Pagamento on line',
          providerCategory: null,
        });
      const debits = [debit('debit-1', 7, 10000), debit('debit-2', 6, 15000)];
      const credits = [credit('credit-1', 6, 10000), credit('credit-2', 5, 15000)];
      provider.transactions = { 'acc-checking': debits, 'acc-card': credits };
      await sync.syncConnection(connectionId, 'INITIAL');
      expect((await transactions()).filter((row) => row.transferPairId !== null)).toHaveLength(4);

      provider.transactions = {
        'acc-checking': debits.map((row) => ({ ...row, providerId: 'pid-debit' })),
        'acc-card': [
          credits[0] ?? credit('credit-1', 6, 10000),
          { ...credit('credit-2', 5, 15000), operationType: 'ESTORNO' },
        ],
      };
      expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
        status: 'SUCCEEDED',
      });
      const rows = await transactions();
      const pairOf = (id: string) => rows.find((row) => row.externalId === id)?.transferPairId;
      expect(pairOf('debit-1')).toBeTruthy();
      expect(pairOf('credit-1')).toBe(pairOf('debit-1'));
    });
  }

  it('keeps a known institution id when a later read omits it', async () => {
    // Two R$100 debits the bank gives one institution id are one payment's copies: neither pairs.
    // A later read that leaves the optional id out must not make them two payments.
    provider.checkingName = 'BANCO INTER TITULAR';
    const debit = (externalId: string, providerId: string | null) =>
      tx({
        externalId,
        providerId,
        date: recent(6),
        amountCents: -10000,
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura',
        providerCategory: 'Transfers',
      });
    const credit = (externalId: string) =>
      tx({
        externalId,
        date: recent(5),
        amountCents: 10000,
        status: 'PENDING',
        descriptionRaw: 'Pagamento on line',
        providerCategory: null,
      });
    provider.transactions = {
      'acc-checking': [debit('debit-1', 'pid-debit'), debit('debit-2', 'pid-debit')],
      'acc-card': [credit('credit-1'), credit('credit-2')],
    };
    const paired = async () =>
      (await transactions()).filter((row) => row.transferPairId !== null).length;
    for (const providerId of ['pid-debit', null, 'pid-debit']) {
      provider.transactions['acc-checking'] = [
        debit('debit-1', providerId),
        debit('debit-2', providerId),
      ];
      expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
        status: 'SUCCEEDED',
      });
      const rows = await transactions();
      expect(rows.find((row) => row.externalId === 'debit-1')?.providerId).toBe('pid-debit');
      expect(await paired()).toBe(0);
    }
  });

  const omissions: {
    name: string;
    full: Partial<ProviderTransaction>;
    omit: Partial<ProviderTransaction>;
    kept: Record<string, unknown>;
  }[] = [
    {
      name: 'operation',
      full: { operationType: 'ESTORNO', providerCategory: 'Transfer - Internal' },
      omit: { operationType: null },
      kept: { operationType: 'ESTORNO' },
    },
    {
      name: 'category',
      full: { operationType: 'PAGAMENTO_FATURA', providerCategory: 'Credit card fees' },
      omit: { providerCategory: null },
      kept: { providerCategory: 'Credit card fees' },
    },
    {
      name: 'description',
      full: { descriptionRaw: 'Estorno tarifa', providerCategory: 'Transfer - Internal' },
      // The Pluggy mapper writes "-" when both description fields are missing.
      omit: { descriptionRaw: '-' },
      kept: { descriptionRaw: 'Estorno tarifa' },
    },
  ];
  for (const { name, full, omit, kept } of omissions) {
    it(`keeps a card credit's known ${name} when a later read omits it`, async () => {
      // A R$100 POSTED card credit whose ${name} vetoes it as a payment: a read that leaves the
      // ${name} out says nothing new, so the veto stays and nothing pays the bill.
      const row = (extra: Partial<ProviderTransaction>) =>
        tx({
          externalId: 'card-credit',
          providerId: 'pid-credit',
          date: recent(2),
          amountCents: 10000,
          merchantName: 'Banco',
          providerBillId: 'bill-1',
          ...full,
          ...extra,
        });
      const paid = async () => {
        const { states } = await withTenant(db, { workspaceId, userId: null }, (t) =>
          loadCardStates(t, workspaceId, todayIn()),
        );
        return states
          .flatMap((state) => state.bills)
          .reduce((sum, bill) => sum + bill.paidCents, 0);
      };
      for (const extra of [{}, omit, {}]) {
        provider.transactions = { 'acc-card': [row(extra)] };
        expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
          status: 'SUCCEEDED',
        });
        const stored = await db.transaction.findFirstOrThrow({
          where: { externalId: 'card-credit' },
        });
        expect(stored).toMatchObject({ ...kept, merchantName: 'Banco', providerBillId: 'bill-1' });
        expect(await paid()).toBe(0);
      }
    });
  }

  it('lets a read replace an optional field with a new value', async () => {
    const row = (operationType: string | null) =>
      tx({ externalId: 'card-credit', date: recent(2), amountCents: 10000, operationType });
    provider.transactions = { 'acc-card': [row('ESTORNO')] };
    await sync.syncConnection(connectionId, 'MANUAL');
    provider.transactions = { 'acc-card': [row('CASHBACK')] };
    await sync.syncConnection(connectionId, 'MANUAL');
    expect(
      (await db.transaction.findFirstOrThrow({ where: { externalId: 'card-credit' } }))
        .operationType,
    ).toBe('CASHBACK');
  });

  describe('raw and cleaned descriptions, from Pluggy payload to bill', () => {
    type Payload = Parameters<typeof pluggyMappers.transaction>[0];
    const REFUND = 'Estorno tarifa';
    /** Syncs one R$100 POSTED card credit and returns what the bills count as paid. */
    const paidAfter = async (payload: Partial<Payload>) => {
      provider.transactions = {
        'acc-card': [
          pluggyMappers.transaction(
            {
              id: 'card-credit',
              providerId: 'pid-credit',
              date: `${recent(2)}T12:00:00.000Z`,
              amount: -100,
              type: 'CREDIT',
              status: 'POSTED',
              category: 'Transfer - Internal',
              ...payload,
            },
            'CREDIT_CARD',
          ),
        ],
      };
      expect(await sync.syncConnection(connectionId, 'MANUAL')).toMatchObject({
        status: 'SUCCEEDED',
      });
      const { states } = await withTenant(db, { workspaceId, userId: null }, (t) =>
        loadCardStates(t, workspaceId, todayIn()),
      );
      return states.flatMap((state) => state.bills).reduce((sum, bill) => sum + bill.paidCents, 0);
    };
    const stored = () => db.transaction.findFirstOrThrow({ where: { externalId: 'card-credit' } });

    for (const blank of ['   ', '-']) {
      const label = JSON.stringify(blank);

      it(`keeps a raw refund when the raw text becomes ${label} and the cleaned one stays`, async () => {
        const full = { descriptionRaw: REFUND, description: 'Ajuste' };
        expect(await paidAfter(full)).toBe(0);
        expect(await paidAfter({ ...full, descriptionRaw: blank })).toBe(0);
        // Repeating the partial read never wears the refund out.
        expect(await paidAfter({ ...full, descriptionRaw: blank })).toBe(0);
        expect((await stored()).descriptionRaw).toBe(REFUND);
        expect(await paidAfter(full)).toBe(0);
      });

      for (const before of [undefined, 'Ajuste', 'Pagamento recebido']) {
        it(`takes an explicit payment correction with raw text ${label}, cleaned before: ${String(before)}`, async () => {
          expect(await paidAfter({ descriptionRaw: REFUND, description: before })).toBe(0);
          const corrected = {
            descriptionRaw: blank,
            description: 'Pagamento recebido',
            operationType: 'PAGAMENTO_FATURA',
          };
          expect(await paidAfter(corrected)).toBe(10000);
          expect(await paidAfter(corrected)).toBe(10000);
          // The bank names the refund again: its raw text is explicit and wins.
          expect(await paidAfter({ ...corrected, descriptionRaw: REFUND })).toBe(0);
        });
      }
    }

    it('keeps a raw refund when both texts said so and only the cleaned one turns neutral', async () => {
      expect(await paidAfter({ descriptionRaw: REFUND, description: REFUND })).toBe(0);
      expect(await paidAfter({ descriptionRaw: ' ', description: 'Ajuste' })).toBe(0);
      expect(await paidAfter({ descriptionRaw: ' ', description: 'Ajuste de saldo' })).toBe(0);
    });

    it('keeps a refund stored before the cleaned text was', async () => {
      expect(await paidAfter({ descriptionRaw: REFUND, description: 'Pagamento recebido' })).toBe(
        0,
      );
      await db.$executeRaw`UPDATE "Transaction" SET "descriptionClean" = NULL, "descriptionIsFallback" = false`;
      expect(await paidAfter({ descriptionRaw: ' ', description: 'Pagamento recebido' })).toBe(0);
    });

    it('keeps a refund stored before it was known whether its text is raw', async () => {
      expect(await paidAfter({ descriptionRaw: REFUND, description: 'Pagamento recebido' })).toBe(
        0,
      );
      await withTenant(db, { workspaceId, userId: null }, (t) =>
        t.transaction.updateMany({
          where: { workspaceId },
          data: { descriptionClean: null, descriptionIsFallback: null },
        }),
      );
      expect(await paidAfter({ descriptionRaw: ' ', description: 'Pagamento recebido' })).toBe(0);
      const refund = await withTenant(db, { workspaceId, userId: null }, (t) =>
        t.transaction.findFirstOrThrow({ where: { workspaceId, externalId: 'card-credit' } }),
      );
      expect(refund.descriptionRaw).toBe(REFUND);
    });

    it('takes a cleaned text the bank changed to its own payment wording', async () => {
      expect(await paidAfter({ descriptionRaw: REFUND, description: 'Ajuste' })).toBe(0);
      expect(await paidAfter({ descriptionRaw: ' ', description: 'Pagamento recebido' })).toBe(
        10000,
      );
    });

    it('reads a refund from the cleaned text too, and keeps it when that text is omitted', async () => {
      expect(await paidAfter({ descriptionRaw: 'Ajuste', description: REFUND })).toBe(0);
      expect(await paidAfter({ descriptionRaw: 'Ajuste' })).toBe(0);
      expect(await paidAfter({ descriptionRaw: 'Ajuste', description: 'Ajuste' })).toBe(10000);
    });

    it('follows the cleaned text of a row the bank never gave a raw one', async () => {
      await paidAfter({ description: 'Ajuste' });
      await paidAfter({ description: 'Ajuste de saldo' });
      expect((await stored()).descriptionRaw).toBe('Ajuste de saldo');
      await paidAfter({});
      expect((await stored()).descriptionRaw).toBe('Ajuste de saldo');
    });
  });

  it('replaces the generic text of a row stored before its raw text was told apart', async () => {
    const generic = 'Compra a Vista sem Juros MasterCard';
    const named = 'MERCADO AZUL';
    // As the mapper reads a transaction the bank gave only a cleaned text.
    const cleanedOnly = (externalId: string, text: string) =>
      tx({
        externalId,
        descriptionRaw: text,
        descriptionClean: text,
        descriptionIsFallback: true,
        providerCategory: null,
      });
    provider.transactions = {
      'acc-card': ['legacy', 'known'].map((id) => cleanedOnly(id, generic)),
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    // Stored before the migration: the generic text taken as raw, its origin now unknown. And a
    // row stored after the migration with a real raw text.
    await withTenant(db, { workspaceId, userId: null }, async (t) => {
      await t.transaction.updateMany({
        where: { workspaceId, externalId: 'legacy' },
        data: { descriptionClean: null, descriptionIsFallback: null },
      });
      await t.transaction.updateMany({
        where: { workspaceId, externalId: 'known' },
        data: { descriptionClean: null, descriptionIsFallback: false },
      });
    });

    provider.transactions = {
      'acc-card': ['legacy', 'known'].map((id) => cleanedOnly(id, named)),
    };
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const rows = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.transaction.findMany({ where: { workspaceId }, orderBy: { externalId: 'asc' } }),
    );
    const byId = new Map(rows.map((row) => [row.externalId, row]));
    expect(byId.get('legacy')).toMatchObject({
      descriptionRaw: named,
      descriptionClean: named,
      descriptionIsFallback: true,
      description: 'Mercado Azul',
    });
    // A raw text known to be the bank's stays until the bank sends another one.
    expect(byId.get('known')).toMatchObject({
      descriptionRaw: generic,
      descriptionClean: named,
      descriptionIsFallback: false,
    });
  });

  it('restores an ignored PENDING row the provider returns again', async () => {
    const pending = tx({
      externalId: 'p',
      providerId: 'pid-p',
      date: recent(2),
      status: 'PENDING',
      amountCents: -5000,
    });
    const posted = tx({
      externalId: 'posted',
      providerId: 'pid-p',
      date: recent(1),
      amountCents: -5000,
    });
    provider.transactions = { 'acc-checking': [pending] };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    const byId = async (id: string) => (await transactions()).find((row) => row.externalId === id);
    const postedId = (await byId('posted'))?.id;
    expect(await byId('p')).toMatchObject({ ignored: true, replacedById: postedId });

    provider.transactions['acc-checking'] = [pending, posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect(await byId('p')).toMatchObject({ ignored: false, replacedById: null });
  });

  it('respects a person who shows or hides a replaced row', async () => {
    const pending = tx({
      externalId: 'p',
      providerId: 'pid-p',
      date: recent(2),
      status: 'PENDING',
      amountCents: -5000,
    });
    const posted = tx({
      externalId: 'posted',
      providerId: 'pid-p',
      date: recent(1),
      amountCents: -5000,
    });
    provider.transactions = { 'acc-checking': [pending] };
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.transactions['acc-checking'] = [posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    const byId = async (id: string) => (await transactions()).find((row) => row.externalId === id);
    // What the API writes when a person hides or shows a row.
    const update = (ignored: boolean) =>
      withTenant(db, { workspaceId, userId: null }, (t) =>
        t.transaction.updateMany({
          where: { externalId: 'p' },
          data: { ignored, hiddenBySync: false },
        }),
      );

    // Shown again (the API keeps the mark): later syncs never hide it a second time, even
    // after the provider returns it once and omits it again.
    await update(false);
    await sync.syncConnection(connectionId, 'MANUAL');
    expect(await byId('p')).toMatchObject({ ignored: false });
    provider.transactions['acc-checking'] = [pending, posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    provider.transactions['acc-checking'] = [posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect(await byId('p')).toMatchObject({ ignored: false });

    // Hidden by the person (the API drops the mark): the provider returning it changes nothing.
    await update(true);
    provider.transactions['acc-checking'] = [pending, posted];
    await sync.syncConnection(connectionId, 'MANUAL');
    expect(await byId('p')).toMatchObject({ ignored: true, hiddenBySync: false });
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

  it('releases the partner of a row the provider deleted', async () => {
    provider.transactions = {
      'acc-checking': [
        tx({
          externalId: 'debit',
          date: recent(2),
          amountCents: -30000,
          descriptionRaw: 'Pagamento de fatura',
          providerCategory: 'Transfers',
        }),
      ],
      'acc-card': [
        tx({
          externalId: 'credit',
          date: recent(2),
          amountCents: 30000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
    };
    await sync.syncConnection(connectionId, 'INITIAL');
    expect((await transactions()).every((row) => row.transferPairId !== null)).toBe(true);
    await sync.deleteTransactions(connectionId, ['credit']);
    expect(await transactions()).toEqual([
      expect.objectContaining({ externalId: 'debit', transferPairId: null }),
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

  it('fails a connection whose provider has no connector, without retrying', async () => {
    await db.connection.update({ where: { id: connectionId }, data: { provider: 'unknown' } });
    const outcome = await sync.syncConnection(connectionId, 'INITIAL');
    expect(outcome).toMatchObject({ status: 'FAILED', errorCode: 'PROVIDER_NOT_CONFIGURED' });
    expect(provider.ranges).toEqual([]);
  });

  it('refuses an account whose paging does not end and still finishes the rest', async () => {
    provider.stuckPaging.add('acc-checking');
    provider.transactions = {
      'acc-checking': [tx({ externalId: 'chk-1' })],
      'acc-card': [tx({ externalId: 'card-1', amountCents: -4_500, descriptionRaw: 'PADARIA' })],
    };
    provider.bills = [
      {
        externalId: 'bill-1',
        dueDate: '2026-11-10',
        totalCents: 4_500,
        minimumPaymentCents: null,
        financeCharges: [],
        payments: [],
      },
    ];
    const outcome = await sync.syncConnection(connectionId, 'INITIAL');
    expect(outcome).toMatchObject({
      status: 'FAILED',
      errorCode: 'PROVIDER_UNAVAILABLE',
      workspaceId,
      accountsUpserted: 2,
      transactionsUpserted: 1,
    });
    // The stalled cursor was read twice, not up to the page limit.
    expect(provider.pageCalls).toBe(3);
    // Nothing of the refused account; the card, its bills and the events still went through.
    expect((await transactions()).map((row) => row.externalId)).toEqual(['card-1']);
    expect(provider.billCalls).toBe(1);
    const bills = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.creditCardBill.findMany(),
    );
    expect(bills.map((bill) => bill.externalId)).toEqual(['bill-1']);
    expect(events.map((e) => e.event)).toEqual(
      expect.arrayContaining(['transactions:changed', 'bill:updated']),
    );
    expect(
      events
        .filter((e) => e.event === 'sync:progress')
        .map((e) => (e.payload as { status: string }).status),
    ).toEqual(['started', 'failed']);

    // The window did not move: the next run reads the refused history again in full.
    const connection = await db.connection.findUniqueOrThrow({ where: { id: connectionId } });
    expect(connection).toMatchObject({
      status: 'ERROR',
      statusDetail: 'PROVIDER_UNAVAILABLE',
      lastSyncAt: null,
      historySyncedAt: null,
    });
    const run = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.syncRun.findFirstOrThrow({ orderBy: { startedAt: 'desc' } }),
    );
    expect(run).toMatchObject({ status: 'FAILED', errorCode: 'PROVIDER_UNAVAILABLE' });

    provider.stuckPaging.clear();
    provider.ranges = [];
    expect(await sync.syncConnection(connectionId, 'SCHEDULED')).toMatchObject({
      status: 'SUCCEEDED',
    });
    const [retried] = provider.ranges;
    expect((Date.parse(retried?.to ?? '') - Date.parse(retried?.from ?? '')) / 86_400_000).toBe(
      365,
    );
    expect((await transactions()).map((row) => row.externalId)).toEqual(['card-1', 'chk-1']);
    expect(await db.connection.findUniqueOrThrow({ where: { id: connectionId } })).toMatchObject({
      status: 'UPDATED',
    });
  });

  it('keeps the stored balance when the provider reports none', async () => {
    await sync.syncConnection(connectionId, 'INITIAL');
    provider.checkingBalance = null;
    await sync.syncConnection(connectionId, 'WEBHOOK');
    const checking = await withTenant(db, { workspaceId, userId: null }, (t) =>
      t.account.findFirstOrThrow({ where: { externalId: 'acc-checking' } }),
    );
    expect(checking.balanceCents).toBe(500000n);
    expect(checking.balanceUpdatedAt).toEqual(new Date('2026-11-05T12:00:00Z'));
  });

  it('rethrows retryable failures for BullMQ to retry', async () => {
    provider.failure = new ProviderError('PROVIDER_UNAVAILABLE', true);
    await expect(sync.syncConnection(connectionId, 'WEBHOOK')).rejects.toThrow(ProviderError);
  });

  it('lists connections that missed their daily sync', async () => {
    expect(await sync.staleConnectionIds()).toEqual([connectionId]);
    await sync.syncConnection(connectionId, 'INITIAL');
    expect(await sync.staleConnectionIds()).toEqual([]);
    // After an update the webhooks of the downtime are gone, so every connection is read again.
    expect(await sync.staleConnectionIds(true)).toEqual([connectionId]);
  });

  it('keeps the request to read everything again until every connection is queued', async () => {
    await sync.syncConnection(connectionId, 'INITIAL');
    await db.instanceSettings.upsert({
      where: { id: 1 },
      create: { id: 1, reconcileAt: new Date() },
      update: { reconcileAt: new Date() },
    });
    const pending = async () =>
      (await db.instanceSettings.findUniqueOrThrow({ where: { id: 1 } })).reconcileAt;
    const add = vi.fn().mockRejectedValueOnce(new Error('redis')).mockResolvedValue(undefined);
    const queue = { add, upsertJobScheduler: vi.fn() } as unknown as Queue;
    const processor = new SyncProcessor(sync, queue, queue, db);
    const job = { name: syncJobs.reconcile, data: {} } as Job;
    await expect(processor.process(job)).rejects.toThrow('redis');
    expect(await pending()).not.toBeNull();
    const env = parseEnv({ REDIS_URL: 'redis://x:1', DATABASE_URL: url });
    await new ReconcileScheduler(queue, env, db).schedule();
    expect(add).toHaveBeenLastCalledWith(
      syncJobs.reconcile,
      {},
      expect.objectContaining({ attempts: 4 }),
    );
    expect(await pending()).not.toBeNull();
    expect(await processor.process(job)).toBe(1);
    expect(await pending()).toBeNull();
  });
});
