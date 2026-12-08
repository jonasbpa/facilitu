import type { Redis } from 'ioredis';
import { vi } from 'vitest';

/**
 * Recorded-shape Pluggy responses (docs.pluggy.ai API reference) served by a fake fetch: one
 * item with a checking account, a savings account without a balance and a card, transactions
 * over several pages with each `next` form, and card bills over two pages. Test-only.
 */
export const PLUGGY_ITEM_ID = 'item-pluggy-1';

const item = {
  id: PLUGGY_ITEM_ID,
  status: 'UPDATED',
  executionStatus: 'SUCCESS',
  error: null,
  consentExpiresAt: '2027-11-01T00:00:00.000Z',
  connector: { name: 'Banco Inter', imageUrl: 'https://cdn.pluggy.test/inter.svg' },
};

const accountPages = [
  [
    {
      id: 'acc-checking',
      type: 'BANK',
      subtype: 'CHECKING_ACCOUNT',
      name: 'Conta Corrente',
      number: '0001/12345-6',
      balance: 5000.25,
    },
    {
      id: 'acc-savings',
      type: 'BANK',
      subtype: 'SAVINGS_ACCOUNT',
      name: 'Poupança',
      balance: null,
    },
  ],
  [
    {
      id: 'acc-card',
      type: 'CREDIT',
      subtype: 'CREDIT_CARD',
      name: 'Mastercard',
      marketingName: 'Inter Mastercard Black',
      number: '5162-xxxx-xxxx-9876',
      balance: 1500.5,
      creditData: {
        creditLimit: 10000,
        availableCreditLimit: 8499.5,
        balanceCloseDate: '2026-11-03T03:00:00.000Z',
        balanceDueDate: '2026-11-10T00:00:00.000Z',
      },
    },
  ],
];

/** Transactions by account; each inner array is a page, `next` set by the fake server. */
const transactionPages: Record<string, Record<string, unknown>[][]> = {
  'acc-checking': [
    [
      {
        id: 'tx-salary',
        date: '2026-11-05T03:00:00.000Z',
        description: 'SALARIO',
        amount: 3200,
        type: 'CREDIT',
        status: 'POSTED',
        category: 'Salary',
      },
      // DEBIT with a positive amount: the type decides the direction. 02:30Z is the day before
      // in São Paulo.
      {
        id: 'tx-market',
        date: '2026-11-04T02:30:00.000Z',
        descriptionRaw: '  SUPERMERCADO DIA  ',
        amount: 89.9,
        type: 'DEBIT',
        status: 'POSTED',
        merchant: { name: null, businessName: 'Dia Brasil' },
      },
    ],
    [
      {
        id: 'tx-pix',
        date: '2026-11-06T15:00:00.000Z',
        description: 'PIX ENVIADO',
        amount: -50,
        type: 'DEBIT',
        status: 'PENDING',
      },
    ],
  ],
  'acc-savings': [[]],
  'acc-card': [
    [
      {
        id: 'tx-card-purchase',
        date: '2026-11-02T03:00:00.000Z',
        description: 'LOJA ONLINE',
        amount: 300,
        type: 'DEBIT',
        status: 'POSTED',
        creditCardMetadata: { installmentNumber: 2, totalInstallments: 10, billId: 'bill-nov' },
      },
    ],
    [
      {
        id: 'tx-card-refund',
        date: '2026-11-03T03:00:00.000Z',
        description: 'ESTORNO LOJA',
        amount: -45.5,
        type: 'CREDIT',
        status: 'POSTED',
      },
    ],
    [
      {
        id: 'tx-card-pending',
        date: '2026-11-06T12:00:00.000Z',
        description: '',
        amount: 12.34,
        type: 'DEBIT',
        status: 'PENDING',
      },
    ],
  ],
};

const billPages = [
  [
    {
      id: 'bill-oct',
      dueDate: '2026-10-10T00:00:00.000Z',
      totalAmount: 980.1,
      minimumPaymentAmount: 147,
      financeCharges: [],
    },
  ],
  [
    {
      id: 'bill-nov',
      dueDate: '2026-11-10T03:00:00.000Z',
      totalAmount: -1500.5,
      minimumPaymentAmount: null,
      financeCharges: [
        { type: 'IOF', amount: 3.8 },
        { type: 'LATE_PAYMENT_INTEREST', amount: 0 },
      ],
    },
  ],
];

/** The normalized values the fixtures must produce (signs, cents, São Paulo calendar days). */
export const pluggyExpected = {
  accounts: {
    'acc-checking': { type: 'CHECKING' as const, balanceCents: 500_025 },
    'acc-savings': { type: 'SAVINGS' as const, balanceCents: null },
    'acc-card': { type: 'CREDIT_CARD' as const, balanceCents: -150_050 },
  },
  transactions: {
    'acc-checking': {
      'tx-salary': { amountCents: 320_000, date: '2026-11-05', status: 'POSTED' as const },
      'tx-market': { amountCents: -8_990, date: '2026-11-03', status: 'POSTED' as const },
      'tx-pix': { amountCents: -5_000, date: '2026-11-06', status: 'PENDING' as const },
    },
    'acc-savings': {},
    'acc-card': {
      'tx-card-purchase': { amountCents: -30_000, date: '2026-11-02', status: 'POSTED' as const },
      'tx-card-refund': { amountCents: 4_550, date: '2026-11-03', status: 'POSTED' as const },
      'tx-card-pending': { amountCents: -1_234, date: '2026-11-06', status: 'PENDING' as const },
    },
  },
  bills: {
    'acc-card': {
      'bill-oct': { totalCents: 98_010, dueDate: '2026-10-10' },
      'bill-nov': { totalCents: 150_050, dueDate: '2026-11-10' },
    },
  },
};

export const PLUGGY_BASE_URL = 'https://api.pluggy.test';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function memoryRedis(): Redis {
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

/**
 * A fake Pluggy API over the fixtures. Transaction pages link with a different `next` form per
 * account: a query string (checking), a full URL then a bare cursor (card).
 */
export function pluggyFixtureFetch(): typeof fetch {
  const handler = (input: string | URL | Request): Response => {
    const url = new URL(input instanceof Request ? input.url : input);
    const query = url.searchParams;
    if (url.pathname === '/auth') return json({ apiKey: 'fixture-key' });
    if (url.pathname === `/items/${PLUGGY_ITEM_ID}`) return json(item);
    if (url.pathname.startsWith('/items/')) return json({}, 404);
    if (url.pathname === '/accounts' && query.get('itemId') === PLUGGY_ITEM_ID) {
      const page = Number(query.get('page') ?? 1);
      return json({ results: accountPages[page - 1] ?? [], page, totalPages: accountPages.length });
    }
    if (url.pathname === '/v2/transactions' || url.pathname === '/v2/transactions-next') {
      const accountId = query.get('accountId') ?? '';
      const pages = transactionPages[accountId] ?? [[]];
      const index = Number(query.get('after')?.replace('c', '') ?? 0);
      const after = index + 1;
      let next: string | null = null;
      if (after < pages.length) {
        if (accountId === 'acc-checking') {
          next = `?accountId=${accountId}&dateFrom=${query.get('dateFrom') ?? ''}&dateTo=${query.get('dateTo') ?? ''}&after=c${String(after)}`;
        } else if (index === 0) {
          next = `${PLUGGY_BASE_URL}/v2/transactions-next?accountId=${accountId}&after=c${String(after)}`;
        } else {
          next = `c${String(after)}`;
        }
      }
      return json({ results: pages[index] ?? [], next });
    }
    if (url.pathname === '/bills') {
      if (query.get('accountId') !== 'acc-card') return json({ results: [], totalPages: 0 });
      const page = Number(query.get('page') ?? 1);
      return json({ results: billPages[page - 1] ?? [], page, totalPages: billPages.length });
    }
    return json({}, 404);
  };
  return (input) => Promise.resolve(handler(input));
}
