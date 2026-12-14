import { describe, expect, it } from 'vitest';

import { loadCardStates } from './cards.js';
import type { Tx } from './tenant.js';

/**
 * A card whose bank posts installments only once the bill closes (Inter): the bill that closed
 * today must still ask for the installments it is known to hold, not show R$ 0 as paid.
 */
const account = {
  id: 'card',
  workspaceId: 'ws',
  type: 'CREDIT_CARD',
  name: 'Inter',
  closingDay: 1,
  dueDay: 7,
  balanceCents: -40_000n,
  creditLimitCents: 1_000_000n,
  availableCreditCents: 960_000n,
  archivedAt: null,
};

let next = 0;
function row(date: string, amountCents: number, extra: Record<string, unknown> = {}) {
  next += 1;
  return {
    id: `t${String(next)}`,
    accountId: 'card',
    date: new Date(`${date}T00:00:00.000Z`),
    amountCents: BigInt(amountCents),
    description: 'Compra',
    descriptionRaw: 'COMPRA',
    merchantKey: null,
    categoryId: null,
    transferPairId: null,
    installmentNumber: null,
    totalInstallments: null,
    category: null,
    source: 'PROVIDER',
    ...extra,
  };
}

/** Pix parcelado: principal and "JUROS PARCELADO" rows, Price-amortized. */
function installment(
  date: string,
  merchant: string,
  number: number,
  total: number,
  principalCents: number,
  interestCents: number,
) {
  const parts = { installmentNumber: number, totalInstallments: total };
  return [
    row(date, -principalCents, { ...parts, description: merchant, merchantKey: merchant }),
    row(date, -interestCents, {
      ...parts,
      description: 'Juros parcelado',
      descriptionRaw: 'JUROS PARCELADO',
      merchantKey: 'juros parcelado',
    }),
  ];
}

const payment = (date: string, amountCents: number) =>
  row(date, amountCents, { category: { key: 'card_payment' } });

const rows = [
  ...installment('2015-09-15', 'pix a', 1, 3, 5_040, 960),
  payment('2015-10-07', 6_100),
  ...installment('2015-10-08', 'pix a', 2, 3, 5_340, 660),
  ...installment('2015-10-10', 'pix b', 1, 2, 2_880, 320),
  ...installment('2015-10-14', 'pix c', 1, 2, 4_310, 490),
  ...installment('2015-10-18', 'pix d', 1, 4, 5_480, 1_320),
  ...installment('2015-10-24', 'pix e', 1, 3, 4_850, 850),
  payment('2015-11-09', 61_000),
];

const providerBill = (dueDate: string, totalCents: number) => ({
  id: dueDate,
  accountId: 'card',
  dueDate: new Date(`${dueDate}T00:00:00.000Z`),
  totalCents: BigInt(totalCents),
  minimumPaymentCents: null,
  financeChargesCents: 0n,
  financeCharges: [],
});

function fakeTx(bills: ReturnType<typeof providerBill>[], extra: typeof rows = []): Tx {
  return {
    account: { findMany: () => Promise.resolve([account]) },
    transaction: {
      // The second query reads bill payments from bank accounts: none in these cases.
      findMany: (args: { where: { account?: unknown; transferPairId?: unknown } }) =>
        Promise.resolve(args.where.account || args.where.transferPairId ? [] : [...rows, ...extra]),
    },
    creditCardBill: { findMany: () => Promise.resolve(bills) },
    $queryRaw: () => Promise.resolve([]),
  } as unknown as Tx;
}

const knownBills = [providerBill('2015-10-07', 6_100), providerBill('2015-11-07', 61_000)];

async function stateOn(today: string, bills = knownBills, extra: typeof rows = []) {
  const { states } = await loadCardStates(fakeTx(bills, extra), 'ws', today);
  const state = states[0];
  if (!state) throw new Error('no card state');
  return state;
}

describe('bills of a card that posts installments after closing', () => {
  it('keeps the installments in the bill that closed today', async () => {
    const state = await stateOn('2015-12-01');
    expect(state.openMonth).toBe('2016-01');
    const closed = state.bills.find((bill) => bill.month === '2015-12');
    // 60 + 32 + 48 + 68 + 57: each installment once.
    expect(closed).toMatchObject({
      source: 'DERIVED',
      status: 'CLOSED',
      dueDate: '2015-12-07',
      transactionCount: 0,
      totalCents: 26_500,
      pendingInstallmentsCents: 26_500,
    });
    expect(state.bills.find((bill) => bill.month === '2016-01')).toMatchObject({
      status: 'OPEN',
      totalCents: 12_500,
    });
    expect(state.commitments.map((slot) => [slot.month, slot.totalCents]).slice(0, 2)).toEqual([
      ['2016-02', 6_800],
      ['2016-03', 0],
    ]);
  });

  it('projects the same installments while the bill is still open', async () => {
    const state = await stateOn('2015-11-30');
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      status: 'OPEN',
      totalCents: 26_500,
    });
  });

  it('lets the bank’s bill replace the estimate', async () => {
    const state = await stateOn('2015-12-02', [...knownBills, providerBill('2015-12-07', 26_000)]);
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      source: 'PROVIDER',
      status: 'CLOSED',
      totalCents: 26_000,
      pendingInstallmentsCents: 0,
    });
  });

  it('drops the estimate once the due date has passed', async () => {
    const state = await stateOn('2015-12-08');
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      totalCents: 0,
      pendingInstallmentsCents: 0,
    });
  });

  // The bank posts pix a #3 (56,60 + 3,40) and pix b #2 (30,50 + 1,50) of the December bill.
  const arrived = (date: string) => [
    ...installment(date, 'pix a', 3, 3, 5_660, 340),
    ...installment(date, 'pix b', 2, 2, 3_050, 150),
  ];

  it.each([
    ['inside the closed cycle', '2015-11-10'],
    ['after the closing', '2015-12-02'],
  ])('counts installments posted %s once', async (_, date) => {
    const state = await stateOn('2015-12-03', knownBills, arrived(date));
    // Same December total; the posted rows replace their share of the estimate.
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      status: 'CLOSED',
      transactionCount: 4,
      totalCents: 26_500,
      pendingInstallmentsCents: 17_300,
    });
    expect(state.bills.find((bill) => bill.month === '2016-01')).toMatchObject({
      status: 'OPEN',
      transactionCount: 0,
      totalCents: 12_500,
      pendingInstallmentsCents: 12_500,
    });
    expect(state.commitments.map((slot) => [slot.month, slot.totalCents]).slice(0, 2)).toEqual([
      ['2016-02', 6_800],
      ['2016-03', 0],
    ]);
  });

  it('keeps installments posted after the closing in their bill once it is due', async () => {
    const state = await stateOn('2015-12-08', knownBills, arrived('2015-12-02'));
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      totalCents: 9_200,
      pendingInstallmentsCents: 0,
    });
    expect(state.bills.find((bill) => bill.month === '2016-01')).toMatchObject({
      totalCents: 12_500,
    });
  });

  // Inter posts the whole December bill at once: every purchase's installment, in one batch.
  const wholeBill = (date: string) => [
    ...arrived(date),
    ...installment(date, 'pix c', 2, 2, 4_520, 280),
    ...installment(date, 'pix d', 2, 4, 5_710, 1_090),
    ...installment(date, 'pix e', 2, 3, 5_080, 620),
  ];

  it.each([
    ['dated inside the closed cycle', '2015-11-10', '2015-12-03'],
    ['dated after the closing', '2015-12-02', '2015-12-03'],
    ['dated after the closing, past the due date', '2015-12-02', '2015-12-08'],
  ])('counts a whole bill posted at once only once: %s', async (_, date, today) => {
    const state = await stateOn(today, knownBills, wholeBill(date));
    expect(state.bills.find((bill) => bill.month === '2015-12')).toMatchObject({
      transactionCount: 10,
      totalCents: 26_500,
      pendingInstallmentsCents: 0,
    });
    expect(state.bills.find((bill) => bill.month === '2016-01')).toMatchObject({
      transactionCount: 0,
      totalCents: 12_500,
      pendingInstallmentsCents: 12_500,
    });
    // pix a's interest #3 stays with pix a; pix e's interest still owes #3 in January.
    const interest = state.plans
      .filter((plan) => plan.description === 'Juros parcelado' && plan.totalInstallments === 3)
      .map((plan) => [plan.firstBillMonth, plan.paidInstallments, plan.transactionIds.length]);
    expect(interest.sort()).toEqual([
      ['2015-10', 3, 3],
      ['2015-11', 2, 2],
    ]);
  });
});
