import { describe, expect, it } from 'vitest';

import { type CardBill, loadCardStates } from './cards.js';
import type { Tx } from './tenant.js';

/**
 * Bill status from both sides of a payment. Shapes follow what each bank sends through Pluggy
 * (anonymised): Inter posts the card side days after the checking debit, C6 sends a PENDING
 * credit and later a POSTED one with another id, BB pays other banks' cards by boleto.
 */
function card(id: string, connectionId: string, closingDay: number, dueDay: number) {
  return {
    id,
    workspaceId: 'ws',
    connectionId,
    type: 'CREDIT_CARD',
    name: id,
    closingDay,
    dueDay,
    balanceCents: 0n,
    creditLimitCents: null,
    availableCreditCents: null,
    archivedAt: null,
  };
}

let seq = 0;
const nextId = () => {
  seq += 1;
  return `t${String(seq).padStart(4, '0')}`;
};

interface CardRowInput {
  accountId: string;
  date: string;
  amountCents: number;
  descriptionRaw?: string;
  providerCategory?: string | null;
  status?: 'PENDING' | 'POSTED';
  transferPairId?: string | null;
  categoryKey?: string | null;
  installmentNumber?: number | null;
  totalInstallments?: number | null;
  operationType?: string | null;
  replacedById?: string | null;
  hiddenBySync?: boolean;
}

function cardRow(input: CardRowInput) {
  const descriptionRaw = input.descriptionRaw ?? 'COMPRA';
  return {
    id: nextId(),
    accountId: input.accountId,
    date: new Date(`${input.date}T00:00:00.000Z`),
    amountCents: BigInt(input.amountCents),
    description: descriptionRaw,
    descriptionRaw,
    merchantKey: null,
    categoryId: null,
    transferPairId: input.transferPairId ?? null,
    installmentNumber: input.installmentNumber ?? null,
    totalInstallments: input.totalInstallments ?? null,
    status: input.status ?? 'POSTED',
    providerCategory: input.providerCategory ?? null,
    operationType: input.operationType ?? null,
    replacedById: input.replacedById ?? null,
    hiddenBySync: input.hiddenBySync ?? false,
    category: input.categoryKey ? { key: input.categoryKey } : null,
  };
}

/** An unpaired bill payment leaving a bank account. */
function bankPayment(
  connectionId: string,
  date: string,
  amountCents: number,
  descriptionRaw = 'Pagamento efetuado - Pagamento Fatura - TITULAR',
  providerCategory = 'Transfers',
  status: 'PENDING' | 'POSTED' = 'POSTED',
) {
  return {
    id: nextId(),
    accountId: `checking-${connectionId}`,
    status,
    transferPairId: null as string | null,
    date: new Date(`${date}T00:00:00.000Z`),
    amountCents: BigInt(-amountCents),
    descriptionRaw,
    providerCategory,
    operationType: null as string | null,
    merchantKey: null as string | null,
    replacedById: null as string | null,
    hiddenBySync: false,
    category: null as { key: string } | null,
    account: { connectionId },
  };
}

function bill(
  accountId: string,
  dueDate: string,
  totalCents: number,
  minimum: number | null = null,
  payments: { externalId: string; date: string; amountCents: number }[] = [],
) {
  return {
    id: `${accountId}-${dueDate}`,
    accountId,
    dueDate: new Date(`${dueDate}T00:00:00.000Z`),
    totalCents: BigInt(totalCents),
    minimumPaymentCents: minimum === null ? null : BigInt(minimum),
    financeChargesCents: 0n,
    financeCharges: [],
    payments,
  };
}

interface World {
  cards: ReturnType<typeof card>[];
  rows: ReturnType<typeof cardRow>[];
  bills: ReturnType<typeof bill>[];
  bank: ReturnType<typeof bankPayment>[];
  /** Bank-side legs of transfer pairs: the debits that paid a card. */
  partners?: { transferPairId: string; date: Date }[];
}

interface FakeWhere {
  id?: { in: string[] };
  account?: unknown;
  status?: string;
  date?: { lte?: Date };
  transferPairId?: { in: string[] } | { not: null };
  OR?: FakeSignal[];
}

/** The signal alternatives of the bank-side payment query, as PostgreSQL applies them. */
interface FakeSignal {
  providerCategory?: { equals: string };
  category?: { key: string };
  descriptionRaw?: { contains: string };
}

function matchesSignal(row: ReturnType<typeof bankPayment>, signal: FakeSignal): boolean {
  const lower = (value: string | null | undefined) => (value ?? '').toLowerCase();
  if (signal.providerCategory) {
    return lower(row.providerCategory) === lower(signal.providerCategory.equals);
  }
  if (signal.category) return row.category?.key === signal.category.key;
  if (signal.descriptionRaw) {
    return lower(row.descriptionRaw).includes(lower(signal.descriptionRaw.contains));
  }
  return false;
}

/** Applies the filters the loader relies on, so a query that drops one fails the tests. */
function fakeTx(world: World): Tx {
  return {
    account: {
      findMany: (args: { where: FakeWhere }) =>
        Promise.resolve(
          world.cards.filter((each) => !args.where.id || args.where.id.in.includes(each.id)),
        ),
    },
    transaction: {
      findMany: ({ where }: { where: FakeWhere }) => {
        if (where.transferPairId && 'not' in where.transferPairId) {
          // Paired PENDING bank debits (copies of a settled debit).
          return Promise.resolve(
            world.bank.filter((row) => row.status === 'PENDING' && row.transferPairId !== null),
          );
        }
        if (where.transferPairId && where.account) {
          // Card legs of given pairs.
          const ids = 'in' in where.transferPairId ? where.transferPairId.in : [];
          return Promise.resolve(
            world.rows.filter((row) => row.transferPairId && ids.includes(row.transferPairId)),
          );
        }
        if (where.transferPairId) {
          const ids = 'in' in where.transferPairId ? where.transferPairId.in : [];
          return Promise.resolve(
            (world.partners ?? []).filter((leg) => ids.includes(leg.transferPairId)),
          );
        }
        if (!where.account) return Promise.resolve(world.rows);
        const lte = where.date?.lte;
        return Promise.resolve(
          world.bank.filter(
            (row) =>
              (!where.status || row.status === where.status) &&
              row.transferPairId === null &&
              (!lte || row.date <= lte) &&
              (!where.OR || where.OR.some((signal) => matchesSignal(row, signal))),
          ),
        );
      },
    },
    creditCardBill: { findMany: () => Promise.resolve(world.bills) },
  } as unknown as Tx;
}

async function billsOn(world: World, today: string, accountId: string): Promise<CardBill[]> {
  const { states } = await loadCardStates(fakeTx(world), 'ws', today);
  const state = states.find((candidate) => candidate.accountId === accountId);
  if (!state) throw new Error(`no state for ${accountId}`);
  return state.bills;
}

const billOf = (bills: CardBill[], month: string) => {
  const found = bills.find((candidate) => candidate.month === month);
  if (!found) throw new Error(`no bill ${month}`);
  return found;
};

/** Inter: closes on the 1st, due on the 7th; November paid on the card side, as in the bug. */
function interWorld(): World {
  const inter = card('inter', 'login-inter', 1, 7);
  return {
    cards: [inter],
    rows: [
      cardRow({ accountId: 'inter', date: '2026-10-20', amountCents: -64_152 }),
      cardRow({
        accountId: 'inter',
        date: '2026-11-09',
        amountCents: 64_152,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        transferPairId: 'pair-nov',
        categoryKey: 'card_payment',
      }),
      cardRow({ accountId: 'inter', date: '2026-11-20', amountCents: -105_561 }),
    ],
    bills: [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 105_561, 15_834)],
    bank: [],
  };
}

describe('Inter: the card side of the payment arrives days later', () => {
  it('is overdue the day after the due date without any payment', async () => {
    const bills = await billsOn(interWorld(), '2026-12-08', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 64_152 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('is paid by the checking debit while the card credit is missing', async () => {
    const world = interWorld();
    world.bank = [bankPayment('login-inter', '2026-12-07', 105_561)];
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });

  it('counts the payment once when the card credit pairs with it', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-08',
        amountCents: 105_561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        transferPairId: 'pair-dec',
      }),
    );
    // Paired: the checking debit no longer reads as a pending bill payment.
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
    expect(billOf(bills, '2027-01').paidCents).toBe(0);
  });

  it('counts the payment once while the card credit is still unpaired', async () => {
    const world = interWorld();
    world.bank = [bankPayment('login-inter', '2026-12-07', 105_561)];
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-08',
        amountCents: 105_561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
      }),
    );
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
    // Before the fix this credit was a "refund" that shrank the next bill.
    expect(billOf(bills, '2027-01').totalCents).toBe(0);
  });

  it('is not overdue after the minimum payment, and not paid either', async () => {
    const world = interWorld();
    world.bank = [bankPayment('login-inter', '2026-12-07', 15_834)];
    const bills = await billsOn(world, '2026-12-10', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'CLOSED', paidCents: 15_834 });
  });

  it('adds up partial payments from its own bank login', async () => {
    const world = interWorld();
    world.bank = [
      bankPayment('login-inter', '2026-12-03', 50_000),
      bankPayment('login-inter', '2026-12-07', 55_561),
    ];
    const bills = await billsOn(world, '2026-12-10', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });

  it('carries an early payment made before the bill closed', async () => {
    const world = interWorld();
    // December's bill paid on Nov 28, before it closed on Dec 1: November was already paid.
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-11-28',
        amountCents: 105_561,
        descriptionRaw: 'PAGAMENTO ON LINE',
        providerCategory: 'Shopping',
        transferPairId: 'pair-early',
      }),
    );
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 64_152 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });
});

describe('payments from another bank', () => {
  function twoCards(): World {
    return {
      cards: [card('nu-a', 'login-nu-a', 30, 6), card('nu-b', 'login-nu-b', 30, 6)],
      rows: [
        cardRow({ accountId: 'nu-a', date: '2026-11-10', amountCents: -27_799 }),
        cardRow({ accountId: 'nu-b', date: '2026-11-12', amountCents: -27_799 }),
        // October's bill, paid in full: the card's feed shows payments.
        cardRow({ accountId: 'nu-a', date: '2026-10-05', amountCents: -1_000 }),
        cardRow({
          accountId: 'nu-a',
          date: '2026-11-06',
          amountCents: 1_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [bill('nu-a', '2026-12-07', 27_799), bill('nu-b', '2026-12-07', 27_799)],
      bank: [],
    };
  }
  const boleto = (date: string, amount: number) =>
    bankPayment('login-bb', date, amount, 'Pagamento de Boleto', 'Credit card payment');

  it('pays the card whose bill matches the amount exactly', async () => {
    const world = twoCards();
    world.bank = [boleto('2026-12-07', 27_799)];
    const [a, b] = await Promise.all([
      billsOn(world, '2026-12-09', 'nu-a'),
      billsOn(world, '2026-12-09', 'nu-b'),
    ]);
    // Same due date and amount: one boleto settles one card, never both.
    const statuses = [billOf(a, '2026-11').status, billOf(b, '2026-11').status].sort();
    expect(statuses).toEqual(['CLOSED', 'PAID']);
  });

  it('gives two cards with the same due date and amount one boleto each', async () => {
    const world = twoCards();
    world.bank = [boleto('2026-12-07', 27_799), boleto('2026-12-07', 27_799)];
    const a = await billsOn(world, '2026-12-09', 'nu-a');
    const b = await billsOn(world, '2026-12-09', 'nu-b');
    expect(billOf(a, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 27_799 });
    expect(billOf(b, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 27_799 });
  });

  it('ignores another bank’s payment that matches nothing on the bill', async () => {
    const world = twoCards();
    world.bank = [boleto('2026-12-07', 12_345)];
    const a = await billsOn(world, '2026-12-09', 'nu-a');
    expect(billOf(a, '2026-11')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });
});

describe('C6: a PENDING payment settled as another POSTED credit', () => {
  function c6World(): World {
    return {
      cards: [card('c6', 'login-c6', 28, 5)],
      rows: [
        cardRow({ accountId: 'c6', date: '2026-11-20', amountCents: -1_125_768 }),
        cardRow({ accountId: 'c6', date: '2026-12-02', amountCents: -30_000 }),
        cardRow({
          accountId: 'c6',
          date: '2026-12-07',
          amountCents: 1_125_768,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
          transferPairId: 'pair-c6',
        }),
        cardRow({
          accountId: 'c6',
          date: '2026-12-07',
          amountCents: 1_125_768,
          descriptionRaw: 'Inclusao de Pagamento Ciclo Corrente',
          providerCategory: 'Transfers',
          status: 'PENDING',
        }),
      ],
      bills: [bill('c6', '2026-12-05', 1_125_768)],
      bank: [],
    };
  }

  it('counts the payment once and leaves the open bill alone', async () => {
    const bills = await billsOn(c6World(), '2026-12-08', 'c6');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 1_125_768 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OPEN', totalCents: 30_000 });
  });
});

describe('converted limit (paid-for credit)', () => {
  it('counts its installments as expenses and never as a payment', async () => {
    const world: World = {
      cards: [card('nu', 'login-nu', 13, 20)],
      rows: [
        cardRow({
          accountId: 'nu',
          date: '2026-11-01',
          amountCents: -30_157,
          descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
          providerCategory: 'Non-recurring income',
          installmentNumber: 3,
          totalInstallments: 12,
        }),
        cardRow({
          accountId: 'nu',
          date: '2026-11-21',
          amountCents: 30_157,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [],
      bank: [],
    };
    const bills = await billsOn(world, '2026-11-25', 'nu');
    expect(billOf(bills, '2026-11')).toMatchObject({
      totalCents: 30_157,
      paidCents: 30_157,
      status: 'PAID',
    });
  });
});

describe('allocation edge cases', () => {
  const boleto = (date: string, amount: number) =>
    bankPayment('login-bb', date, amount, 'Pagamento de Boleto', 'Credit card payment');

  function sameAmountCards(): World {
    return {
      cards: [card('nu-a', 'login-nu-a', 30, 6), card('nu-b', 'login-nu-b', 30, 6)],
      rows: [
        cardRow({ accountId: 'nu-a', date: '2026-11-10', amountCents: -27_799 }),
        cardRow({ accountId: 'nu-b', date: '2026-11-12', amountCents: -27_799 }),
      ],
      bills: [bill('nu-a', '2026-12-07', 27_799), bill('nu-b', '2026-12-07', 27_799)],
      bank: [boleto('2026-12-07', 27_799)],
    };
  }

  it('settles the same card whether one card or all are loaded', async () => {
    const world = sameAmountCards();
    const { states } = await loadCardStates(fakeTx(world), 'ws', '2026-12-09');
    const overview = states.map((state) => billOf(state.bills, '2026-11').status);
    const one = await loadCardStates(fakeTx(world), 'ws', '2026-12-09', ['nu-b']);
    expect(one.states.map((state) => state.accountId)).toEqual(['nu-b']);
    expect(one.accounts.map((account) => account.id)).toEqual(['nu-b']);
    expect(billOf(one.states[0]?.bills ?? [], '2026-11').status).toBe(overview[1]);
    expect(overview.filter((status) => status === 'PAID')).toHaveLength(1);
  });

  it('lets one unpaired card credit account for one bank debit only', async () => {
    const world = sameAmountCards();
    world.bank = [
      bankPayment('login-nu-a', '2026-12-07', 27_799, 'Pagamento de fatura'),
      bankPayment('login-nu-b', '2026-12-07', 27_799, 'Pagamento de fatura'),
    ];
    // Card A's credit arrived but has not paired yet; card B's has not arrived.
    world.rows.push(
      cardRow({
        accountId: 'nu-a',
        date: '2026-12-07',
        amountCents: 27_799,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    const a = await billsOn(world, '2026-12-09', 'nu-a');
    const b = await billsOn(world, '2026-12-09', 'nu-b');
    expect(billOf(a, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 27_799 });
    expect(billOf(b, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 27_799 });
  });

  it('counts a paired PENDING credit and its POSTED replacement once', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-07',
        amountCents: 105_561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        status: 'PENDING',
        transferPairId: 'pair-pending',
      }),
      cardRow({
        accountId: 'inter',
        date: '2026-12-08',
        amountCents: 105_561,
        descriptionRaw: 'PAGAMENTO ON LINE',
        providerCategory: 'Shopping',
      }),
    );
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
    expect(billOf(bills, '2027-01')).toMatchObject({ paidCents: 0, totalCents: 0 });
  });

  it('takes the minimum and then the rest from another bank', async () => {
    const world: World = {
      cards: [card('nu', 'login-nu', 30, 6)],
      rows: [cardRow({ accountId: 'nu', date: '2026-11-10', amountCents: -100_000 })],
      bills: [bill('nu', '2026-12-07', 100_000, 20_000)],
      bank: [boleto('2026-12-07', 80_000), boleto('2026-12-04', 20_000)],
    };
    const bills = await billsOn(world, '2026-12-09', 'nu');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 100_000 });
  });

  it('pays the next bill from a bank debit made before it closed', async () => {
    const world = interWorld();
    // November is paid on the card; December's bill paid from checking on Nov 28.
    world.bank = [bankPayment('login-inter', '2026-11-28', 105_561)];
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 64_152 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });

  it('keeps two payments of the same amount that each paired with their own debit', async () => {
    const world: World = {
      cards: [card('nu', 'login-nu', 30, 6)],
      rows: [
        cardRow({ accountId: 'nu', date: '2026-11-10', amountCents: -100_000 }),
        cardRow({
          accountId: 'nu',
          date: '2026-12-03',
          amountCents: 50_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
          transferPairId: 'pair-a',
        }),
        cardRow({
          accountId: 'nu',
          date: '2026-12-07',
          amountCents: 50_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
          status: 'PENDING',
          transferPairId: 'pair-b',
        }),
      ],
      bills: [bill('nu', '2026-12-07', 100_000)],
      bank: [],
    };
    const bills = await billsOn(world, '2026-12-09', 'nu');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 100_000 });
  });

  it('pays the bill that closed before a bank debit first, then carries the rest', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -20_000 }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 20_000)],
      bank: [bankPayment('login-inter', '2026-11-28', 20_000)],
    };
    const bills = await billsOn(world, '2026-12-03', 'inter');
    // The same split the card credit gives once it arrives dated in November.
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'CLOSED', paidCents: 10_000 });
  });

  it('weighs another bank’s debit against what is left after a carried overpayment', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -10_000 }),
        cardRow({
          accountId: 'inter',
          date: '2026-11-07',
          amountCents: 15_000,
          descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
          providerCategory: 'Transfer - Internal',
          transferPairId: 'pair-nov',
        }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 10_000)],
      bank: [
        bankPayment('login-bb', '2026-12-07', 5_000, 'Pagamento de Boleto', 'Credit card payment'),
      ],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('never settles a bill with a scheduled or future-dated debit', async () => {
    const scheduled = interWorld();
    scheduled.bank = [
      bankPayment('login-inter', '2026-12-07', 105_561, undefined, undefined, 'PENDING'),
    ];
    expect(billOf(await billsOn(scheduled, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'OVERDUE',
      paidCents: 0,
    });
    const typedAhead = interWorld();
    typedAhead.bank = [bankPayment('login-inter', '2026-12-10', 105_561)];
    expect(billOf(await billsOn(typedAhead, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'OVERDUE',
      paidCents: 0,
    });
  });

  it('lets a bank debit vouch only for the bill it paid', async () => {
    // A feed that never shows payments: November, paid from an unlinked bank, stays CLOSED.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -20_000 }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 20_000)],
      bank: [bankPayment('login-inter', '2026-12-07', 20_000)],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'CLOSED', paidCents: 0 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 20_000 });
  });

  it('keeps a debit paid ahead while the open bill has no charges yet', async () => {
    const world = interWorld();
    world.rows = world.rows.filter((row) => row.date.toISOString() < '2026-11-15');
    world.bills = [bill('inter', '2026-11-07', 64_152)];
    world.bank = [bankPayment('login-inter', '2026-11-28', 5_000)];
    const bills = await billsOn(world, '2026-11-29', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 64_152 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OPEN', paidCents: 5_000 });
  });

  it('carries a bank debit’s overpayment before weighing another bank’s debit', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -10_000 }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 10_000)],
      bank: [
        bankPayment('login-inter', '2026-11-07', 15_000),
        bankPayment('login-bb', '2026-12-07', 5_000, 'Pagamento de Boleto', 'Credit card payment'),
      ],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('keeps a payment on its bill when the card credit lands after the closing', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -20_000 }),
        cardRow({
          accountId: 'inter',
          date: '2026-12-02',
          amountCents: 10_000,
          descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
          providerCategory: 'Transfer - Internal',
          transferPairId: 'pair-late',
        }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 20_000)],
      bank: [],
      // The debit left the bank on Nov 30, before December's bill closed.
      partners: [{ transferPairId: 'pair-late', date: new Date('2026-11-30T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('never lets one card’s credit hide another card’s own payment', async () => {
    const world: World = {
      cards: [card('nu-a', 'login-nu-a', 30, 6), card('nu-b', 'login-nu-b', 30, 6)],
      rows: [
        cardRow({ accountId: 'nu-a', date: '2026-11-10', amountCents: -27_799 }),
        cardRow({ accountId: 'nu-b', date: '2026-11-12', amountCents: -27_799 }),
        // Card A's credit came from a boleto at another bank, not yet paired.
        cardRow({
          accountId: 'nu-a',
          date: '2026-12-07',
          amountCents: 27_799,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [bill('nu-a', '2026-12-07', 27_799), bill('nu-b', '2026-12-07', 27_799)],
      bank: [bankPayment('login-nu-b', '2026-12-07', 27_799, 'Pagamento de fatura')],
    };
    expect(billOf(await billsOn(world, '2026-12-09', 'nu-a'), '2026-11').status).toBe('PAID');
    expect(billOf(await billsOn(world, '2026-12-09', 'nu-b'), '2026-11')).toMatchObject({
      status: 'PAID',
      paidCents: 27_799,
    });
  });

  it('offsets unpaired credits against debits without leaving one counted twice', async () => {
    const credit = (date: string) =>
      cardRow({
        accountId: 'inter',
        date,
        amountCents: 10_000,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
      });
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -20_000 }),
        credit('2026-11-30'),
        credit('2026-12-05'),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 20_000)],
      bank: [
        bankPayment('login-inter', '2026-11-26', 10_000),
        bankPayment('login-inter', '2026-11-30', 10_000),
      ],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    // 20,000 paid in all: November settled, December has the 10,000 carried, not 20,000.
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
    expect(billOf(bills, '2026-12').paidCents).toBe(10_000);
    expect(billOf(bills, '2026-12').status).not.toBe('PAID');
  });

  it('never counts a refund as a payment, whatever its category', async () => {
    const world = interWorld();
    world.rows.push({
      ...cardRow({
        accountId: 'inter',
        date: '2026-12-03',
        amountCents: 105_561,
        descriptionRaw: 'ESTORNO',
        providerCategory: 'Credit card payment',
        categoryKey: 'card_payment',
      }),
      operationType: 'ESTORNO',
    });
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('pairs PENDING and POSTED copies of two payments whatever the row order', async () => {
    const copy = (date: string, status: 'PENDING' | 'POSTED') =>
      cardRow({
        accountId: 'inter',
        date,
        amountCents: 50_000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
        status,
      });
    const world = interWorld();
    world.bills = [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 150_000)];
    // Listed so that a greedy pass would take the Dec 5 POSTED copy for the Dec 5 PENDING one.
    world.rows.push(
      copy('2026-12-05', 'PENDING'),
      copy('2026-12-05', 'POSTED'),
      copy('2026-12-01', 'PENDING'),
      copy('2026-12-10', 'POSTED'),
    );
    const bills = await billsOn(world, '2026-12-11', 'inter');
    // Two payments of 50,000, not three.
    expect(billOf(bills, '2026-12').paidCents).toBe(100_000);
  });

  it('keeps the payment when its POSTED copy only says so in the text', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-07',
        amountCents: 105_561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        status: 'PENDING',
      }),
      cardRow({
        accountId: 'inter',
        date: '2026-12-08',
        amountCents: 105_561,
        descriptionRaw: 'PAGAMENTO ON LINE',
        providerCategory: 'Shopping',
      }),
    );
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
    expect(billOf(bills, '2027-01').totalCents).toBe(0);
  });

  it('never counts a settled debit whose PENDING copy already paid the card', async () => {
    const world = interWorld();
    const pendingCopy = {
      ...bankPayment('login-inter', '2026-12-07', 105_561, undefined, undefined, 'PENDING'),
      transferPairId: 'pair-dec',
    };
    world.bank = [pendingCopy, bankPayment('login-inter', '2026-12-08', 105_561)];
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-07',
        amountCents: 105_561,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        status: 'PENDING',
        transferPairId: 'pair-dec',
      }),
    );
    world.bills = [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 211_122)];
    const bills = await billsOn(world, '2026-12-09', 'inter');
    // One payment of 105,561 against a 211,122 bill: not paid twice over.
    expect(billOf(bills, '2026-12').paidCents).toBe(105_561);
  });
});

describe('review round 1', () => {
  const payment = (accountId: string, date: string, amountCents: number, extra = {}) =>
    cardRow({
      accountId,
      date,
      amountCents,
      descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
      providerCategory: 'Transfer - Internal',
      ...extra,
    });

  it('H4: never lets a credit dated after today pay a bill', async () => {
    const world = interWorld();
    world.rows.push(payment('inter', '2026-12-09', 105_561, { status: 'PENDING' }));
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('M6: assigns another bank’s exact payments so both bills are paid', async () => {
    const world: World = {
      cards: [card('nu-a', 'login-nu-a', 1, 7), card('nu-b', 'login-nu-b', 5, 9)],
      rows: [
        cardRow({ accountId: 'nu-a', date: '2026-11-10', amountCents: -10_000 }),
        cardRow({ accountId: 'nu-b', date: '2026-11-12', amountCents: -10_000 }),
      ],
      bills: [bill('nu-a', '2026-12-07', 10_000), bill('nu-b', '2026-12-09', 10_000)],
      bank: [
        bankPayment('login-bb', '2026-12-09', 10_000, 'Pagamento de Boleto', 'Credit card payment'),
        bankPayment('login-bb', '2027-01-02', 10_000, 'Pagamento de Boleto', 'Credit card payment'),
      ],
    };
    const a = await billsOn(world, '2027-01-03', 'nu-a');
    const b = await billsOn(world, '2027-01-03', 'nu-b');
    expect(billOf(a, '2026-12').paidCents).toBe(10_000);
    expect(billOf(b, '2026-12').paidCents).toBe(10_000);
  });

  it('M7: dates a matched credit by its debit, also when the debit is later', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -10_000 }),
        // Credit dated Nov 30, but the money left the bank on Dec 2: it pays December's bill,
        // not November's (which nothing paid).
        payment('inter', '2026-11-30', 10_000, { transferPairId: 'pair-dec' }),
      ],
      bills: [bill('inter', '2026-11-07', 10_000), bill('inter', '2026-12-07', 10_000)],
      bank: [],
      partners: [{ transferPairId: 'pair-dec', date: new Date('2026-12-02T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-11')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('M8: keeps an unconfirmed C6 payment out of the charges, and a legacy refund out of payments', async () => {
    const c6: World = {
      cards: [card('c6', 'login-c6', 28, 5)],
      rows: [
        cardRow({ accountId: 'c6', date: '2026-12-01', amountCents: -20_000 }),
        cardRow({
          accountId: 'c6',
          date: '2026-12-02',
          amountCents: 10_000,
          descriptionRaw: 'Inclusao de Pagamento Ciclo Corrente',
          providerCategory: 'Transfers',
          status: 'PENDING',
        }),
      ],
      bills: [],
      bank: [],
    };
    expect(billOf(await billsOn(c6, '2026-12-03', 'c6'), '2026-12')).toMatchObject({
      status: 'OPEN',
      totalCents: 20_000,
    });
    const legacy = interWorld();
    legacy.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-03',
        amountCents: 105_561,
        descriptionRaw: 'ESTORNO COMPRA',
        providerCategory: 'Shopping',
        transferPairId: 'old-pair',
      }),
    );
    const bills = await billsOn(legacy, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('M9: does not excuse the rest when the minimum was paid late', async () => {
    const world = interWorld();
    world.bills = [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 10_000, 1_500)];
    world.rows = world.rows.filter((row) => row.amountCents !== -105_561n);
    world.rows.push(cardRow({ accountId: 'inter', date: '2026-11-20', amountCents: -10_000 }));
    world.bank = [bankPayment('login-inter', '2026-12-08', 1_500)];
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 1_500 });
  });

  it('M10: drops PENDING copies of paired twins one to one, and keeps a copy a person showed', async () => {
    const world = interWorld();
    world.bills = [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 105_561)];
    world.rows.push(
      payment('inter', '2026-12-01', 10_000, { status: 'POSTED', transferPairId: 'p1' }),
      payment('inter', '2026-11-26', 10_000, { status: 'POSTED', transferPairId: 'p2' }),
      payment('inter', '2026-12-01', 10_000, { status: 'PENDING' }),
      payment('inter', '2026-12-06', 10_000, { status: 'PENDING' }),
    );
    // Nov 26 lands in November's window (already paid, so it carries), Dec 1 in December's:
    // 20,000 in all. A PENDING copy left over would make it 30,000.
    expect(billOf(await billsOn(world, '2026-12-09', 'inter'), '2026-12').paidCents).toBe(20_000);

    const shown = interWorld();
    shown.rows.push(
      payment('inter', '2026-12-03', 20_000, { status: 'POSTED', transferPairId: 'p3' }),
      payment('inter', '2026-12-02', 20_000, {
        status: 'PENDING',
        replacedById: 'whatever',
        hiddenBySync: false,
      }),
    );
    // Like any PENDING credit, it needs the debit that paid it (R2-4).
    shown.bank = [bankPayment('login-inter', '2026-12-02', 20_000)];
    expect(billOf(await billsOn(shown, '2026-12-09', 'inter'), '2026-12').paidCents).toBe(40_000);
  });

  it('alert: counts a payment the bank lists on its bills when no transaction shows it', async () => {
    const world = interWorld();
    world.bills = [
      bill('inter', '2026-11-07', 64_152),
      bill('inter', '2026-12-07', 105_561),
      bill('inter', '2027-01-07', 0, null, [
        { externalId: 'bp-1', date: '2026-12-07', amountCents: 105_561 },
      ]),
    ];
    const bills = await billsOn(world, '2026-12-09', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });
});

describe('review round 2', () => {
  const credit = (accountId: string, date: string, amountCents: number, extra = {}) =>
    cardRow({
      accountId,
      date,
      amountCents,
      descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
      providerCategory: 'Transfer - Internal',
      ...extra,
    });

  it('R2-4: a PENDING credit paired with a scheduled debit pays nothing yet', async () => {
    const world = interWorld();
    world.rows.push(
      credit('inter', '2026-12-07', 105_561, { status: 'PENDING', transferPairId: 'pf' }),
    );
    world.partners = [{ transferPairId: 'pf', date: new Date('2026-12-09T00:00:00.000Z') }];
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'OVERDUE', paidCents: 0 });
  });

  it('R2-4: an unpaired PENDING credit needs a present debit to pay a bill', async () => {
    const world = interWorld();
    world.rows.push(credit('inter', '2026-12-07', 105_561, { status: 'PENDING' }));
    expect(billOf(await billsOn(world, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'OVERDUE',
      paidCents: 0,
    });
    // The same credit with the checking debit already there: paid.
    world.bank = [bankPayment('login-inter', '2026-12-07', 105_561)];
    expect(billOf(await billsOn(world, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'PAID',
      paidCents: 105_561,
    });
  });

  it('R2-6: an old matching category never turns a legacy refund into a payment', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2026-12-03',
        amountCents: 105_561,
        descriptionRaw: 'ESTORNO COMPRA',
        providerCategory: 'Credit card fees',
        transferPairId: 'old-pair',
        categoryKey: 'card_payment',
      }),
    );
    expect(billOf(await billsOn(world, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'OVERDUE',
      paidCents: 0,
    });
  });

  it('R2-7: counts card payments by the bank’s due date for the minimum', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -10_000 }),
        credit('inter', '2026-12-09', 1_500, { transferPairId: 'pm' }),
      ],
      // The bank moved this bill's due date to the 10th.
      bills: [bill('inter', '2026-12-10', 10_000, 1_500)],
      bank: [],
      partners: [{ transferPairId: 'pm', date: new Date('2026-12-09T00:00:00.000Z') }],
    };
    expect(billOf(await billsOn(world, '2026-12-11', 'inter'), '2026-12').status).toBe('CLOSED');
  });

  it('R2-7: a small bill paid on time by the bank stays on its bill', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2026-10-15', amountCents: -1_000 }),
        credit('inter', '2026-11-07', 1_000, { transferPairId: 'pn' }),
        cardRow({ accountId: 'inter', date: '2026-11-15', amountCents: -90 }),
      ],
      bills: [bill('inter', '2026-11-07', 1_000), bill('inter', '2026-12-07', 90)],
      bank: [bankPayment('login-inter', '2026-12-07', 90)],
      partners: [{ transferPairId: 'pn', date: new Date('2026-11-07T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 90 });
  });

  it('R2-8: only a paired PENDING bill payment stands for a settled bill payment', async () => {
    const world = interWorld();
    // A PENDING groceries debit paired as a transfer elsewhere: not this bill payment's copy.
    world.bank = [
      {
        ...bankPayment(
          'login-inter',
          '2026-12-06',
          105_561,
          'SUPERMERCADO',
          'Groceries',
          'PENDING',
        ),
        transferPairId: 'pair-elsewhere',
      },
      bankPayment('login-inter', '2026-12-07', 105_561),
    ];
    const bills = await billsOn(world, '2026-12-08', 'inter');
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 105_561 });
  });

  it('R2-9: one boleto never pays two cards, two boletos pay both', async () => {
    const boleto = () =>
      bankPayment('login-bb', '2026-12-07', 10_000, 'Pagamento de Boleto', 'Credit card payment');
    const world = (bank: ReturnType<typeof bankPayment>[]): World => ({
      cards: [card('nu-a', 'login-nu-a', 1, 9), card('nu-b', 'login-nu-b', 1, 7)],
      rows: [
        cardRow({ accountId: 'nu-a', date: '2026-11-10', amountCents: -10_000 }),
        cardRow({ accountId: 'nu-b', date: '2026-11-12', amountCents: -10_000 }),
      ],
      bills: [
        bill('nu-a', '2026-12-09', 10_000, null, [
          { externalId: 'bp-a', date: '2026-12-07', amountCents: 10_000 },
        ]),
        bill('nu-b', '2026-12-07', 10_000),
      ],
      bank,
    });
    const one = world([boleto()]);
    const paidA = billOf(await billsOn(one, '2026-12-10', 'nu-a'), '2026-12').paidCents;
    const paidB = billOf(await billsOn(one, '2026-12-10', 'nu-b'), '2026-12').paidCents;
    // The bank says this payment was card A's.
    expect([paidA, paidB]).toEqual([10_000, 0]);
    const two = world([boleto(), boleto()]);
    expect(billOf(await billsOn(two, '2026-12-10', 'nu-a'), '2026-12').paidCents).toBe(10_000);
    expect(billOf(await billsOn(two, '2026-12-10', 'nu-b'), '2026-12').paidCents).toBe(10_000);
  });
});

describe('review round 3', () => {
  const credit = (accountId: string, date: string, amountCents: number, extra = {}) =>
    cardRow({
      accountId,
      date,
      amountCents,
      descriptionRaw: 'Pagamento recebido',
      providerCategory: 'Credit card payment',
      ...extra,
    });
  const twoCards = (rows: ReturnType<typeof cardRow>[] = []): World => ({
    cards: [card('a', 'login-a', 1, 8), card('b', 'login-b', 1, 8)],
    rows: [
      cardRow({ accountId: 'a', date: '2026-11-10', amountCents: -10_000 }),
      cardRow({ accountId: 'b', date: '2026-11-12', amountCents: -10_000 }),
      ...rows,
    ],
    bills: [bill('a', '2026-12-08', 10_000), bill('b', '2026-12-08', 10_000)],
    bank: [],
  });
  const paidOf = async (world: World, today: string) => [
    billOf(await billsOn(world, today, 'a'), '2026-12').paidCents,
    billOf(await billsOn(world, today, 'b'), '2026-12').paidCents,
  ];

  it('R3-1: an explicit Pix from A’s login pays B’s card, not A’s too', async () => {
    const world = twoCards([credit('b', '2026-12-04', 10_000)]);
    world.bank = [
      {
        ...bankPayment(
          'login-a',
          '2026-12-04',
          10_000,
          'Pix pagamento de fatura B',
          'Credit card payment',
        ),
        operationType: 'PIX',
      },
    ];
    expect(await paidOf(world, '2026-12-05')).toEqual([0, 10_000]);
  });

  it('R3-2: the bank’s listed payment keeps its debit from a provisional credit elsewhere', async () => {
    const world = twoCards([credit('a', '2026-12-07', 10_000, { status: 'PENDING' })]);
    world.bills = [
      bill('a', '2026-12-08', 10_000),
      bill('b', '2026-12-08', 10_000, null, [
        { externalId: 'bp-b', date: '2026-12-07', amountCents: 10_000 },
      ]),
    ];
    world.bank = [
      bankPayment('login-bb', '2026-12-07', 10_000, 'Pagamento de Boleto', 'Credit card payment'),
    ];
    expect(await paidOf(world, '2026-12-09')).toEqual([0, 10_000]);
  });

  it('R3-2: a listed payment never claims another card’s own debit', async () => {
    const world = twoCards();
    world.bills = [
      bill('a', '2026-12-08', 10_000, null, [
        { externalId: 'bp-a', date: '2026-12-07', amountCents: 10_000 },
      ]),
      bill('b', '2026-12-08', 10_000),
    ];
    // B's own automatic debit, same day and amount; A was paid from an account we do not see.
    world.bank = [bankPayment('login-b', '2026-12-07', 10_000)];
    expect(await paidOf(world, '2026-12-09')).toEqual([10_000, 10_000]);
  });

  it('R3-2: a claimed debit keeps its own date for the minimum', async () => {
    const world: World = {
      cards: [card('a', 'login-a', 1, 8)],
      rows: [cardRow({ accountId: 'a', date: '2026-11-10', amountCents: -10_000 })],
      bills: [
        bill('a', '2026-12-08', 10_000, 1_500, [
          { externalId: 'bp-a', date: '2026-12-09', amountCents: 1_500 },
        ]),
      ],
      bank: [bankPayment('login-a', '2026-12-07', 1_500)],
    };
    expect(billOf(await billsOn(world, '2026-12-10', 'a'), '2026-12')).toMatchObject({
      status: 'CLOSED',
      paidCents: 1_500,
    });
  });

  it('R3-4: a PENDING bank debit a person showed again never hides a settled one', async () => {
    const world = interWorld();
    world.bills = [bill('inter', '2026-11-07', 64_152), bill('inter', '2026-12-07', 10_000)];
    world.rows = world.rows.filter((row) => row.amountCents !== -105_561n);
    world.rows.push(
      cardRow({ accountId: 'inter', date: '2026-11-20', amountCents: -10_000 }),
      credit('inter', '2026-12-05', 5_000, { transferPairId: 'shown-pair' }),
    );
    world.partners = [{ transferPairId: 'shown-pair', date: new Date('2026-12-05T00:00:00.000Z') }];
    world.bank = [
      {
        ...bankPayment('login-inter', '2026-12-05', 5_000, undefined, undefined, 'PENDING'),
        transferPairId: 'shown-pair',
        replacedById: 'some-row',
        hiddenBySync: false,
      },
      bankPayment('login-inter', '2026-12-06', 5_000),
    ];
    expect(billOf(await billsOn(world, '2026-12-08', 'inter'), '2026-12')).toMatchObject({
      status: 'PAID',
      paidCents: 10_000,
    });
  });
});

describe('review round 4', () => {
  const credit = (accountId: string, date: string, amountCents: number, extra = {}) =>
    cardRow({
      accountId,
      date,
      amountCents,
      descriptionRaw: 'Pagamento recebido',
      providerCategory: 'Credit card payment',
      ...extra,
    });
  const boleto = (date: string, amount: number) =>
    bankPayment('login-bb', date, amount, 'Pagamento de Boleto', 'Credit card payment');

  it('R4-1: a listing, its debit and its PENDING copy are one payment, not two', async () => {
    const world: World = {
      cards: [card('a', 'login-a', 1, 8), card('b', 'login-b', 1, 8)],
      rows: [
        cardRow({ accountId: 'a', date: '2026-11-10', amountCents: -10_000 }),
        cardRow({ accountId: 'b', date: '2026-11-12', amountCents: -10_000 }),
        credit('a', '2026-12-07', 10_000, { status: 'PENDING' }),
      ],
      bills: [
        bill('a', '2026-12-08', 10_000, null, [
          { externalId: 'bp-a', date: '2026-12-07', amountCents: 10_000 },
        ]),
        bill('b', '2026-12-08', 10_000),
      ],
      // A's own debit, and B's separate payment by boleto.
      bank: [bankPayment('login-a', '2026-12-07', 10_000), boleto('2026-12-07', 10_000)],
    };
    const a = await billsOn(world, '2026-12-09', 'a');
    const b = await billsOn(world, '2026-12-09', 'b');
    expect(billOf(a, '2026-12').paidCents).toBe(10_000);
    expect(billOf(a, '2027-01').paidCents).toBe(0);
    expect(billOf(b, '2026-12').paidCents).toBe(10_000);
  });

  it('R4-2: a PENDING credit confirmed by a listing takes the listed date', async () => {
    const world: World = {
      cards: [card('a', 'login-a', 1, 7)],
      rows: [
        cardRow({ accountId: 'a', date: '2026-11-10', amountCents: -10_000 }),
        credit('a', '2026-12-07', 1_500, { status: 'PENDING' }),
      ],
      bills: [
        bill('a', '2026-12-07', 10_000, 1_500, [
          { externalId: 'bp-a', date: '2026-12-09', amountCents: 1_500 },
        ]),
      ],
      bank: [],
    };
    expect(billOf(await billsOn(world, '2026-12-14', 'a'), '2026-12')).toMatchObject({
      status: 'OVERDUE',
      paidCents: 1_500,
    });
  });

  it('R4-2: the listed date also decides the bill across a closing', async () => {
    const world: World = {
      cards: [card('a', 'login-a', 1, 7)],
      rows: [
        cardRow({ accountId: 'a', date: '2026-10-10', amountCents: -10_000 }),
        cardRow({ accountId: 'a', date: '2026-11-10', amountCents: -10_000 }),
        // Dated Nov 30, but the bank says it was paid on Dec 2: December's bill.
        credit('a', '2026-11-30', 10_000, { status: 'PENDING' }),
      ],
      bills: [
        bill('a', '2026-11-07', 10_000),
        bill('a', '2026-12-07', 10_000, null, [
          { externalId: 'bp-a', date: '2026-12-02', amountCents: 10_000 },
        ]),
      ],
      bank: [],
    };
    const bills = await billsOn(world, '2026-12-09', 'a');
    expect(billOf(bills, '2026-11').paidCents).toBe(0);
    expect(billOf(bills, '2026-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('R4-3: a listing on a card without bill days never takes another card’s debit', async () => {
    const world: World = {
      cards: [card('a', 'login-a', 0, 0), card('b', 'login-b', 1, 8)],
      rows: [cardRow({ accountId: 'b', date: '2026-11-12', amountCents: -10_000 })],
      bills: [
        bill('a', '2026-12-08', 10_000, null, [
          { externalId: 'bp-a', date: '2026-12-07', amountCents: 10_000 },
        ]),
        bill('b', '2026-12-08', 10_000),
      ],
      bank: [boleto('2026-12-07', 10_000)],
    };
    expect(billOf(await billsOn(world, '2026-12-09', 'b'), '2026-12').paidCents).toBe(10_000);
  });
});
