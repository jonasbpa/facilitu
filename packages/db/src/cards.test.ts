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
  balanceCents: -37_417n,
  creditLimitCents: 1_350_000n,
  availableCreditCents: 1_312_583n,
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
  ...installment('2026-09-15', 'pix a', 1, 3, 4_241, 809),
  payment('2026-10-07', 5_160),
  ...installment('2026-10-08', 'pix a', 2, 3, 4_495, 555),
  ...installment('2026-10-10', 'pix b', 1, 2, 2_433, 275),
  ...installment('2026-10-14', 'pix c', 1, 2, 3_629, 409),
  ...installment('2026-10-18', 'pix d', 1, 4, 4_607, 1_098),
  ...installment('2026-10-24', 'pix e', 1, 3, 4_104, 714),
  payment('2026-11-09', 55_301),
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

const knownBills = [providerBill('2026-10-07', 5_160), providerBill('2026-11-07', 55_301)];

async function stateOn(today: string, bills = knownBills, extra: typeof rows = []) {
  const { states } = await loadCardStates(fakeTx(bills, extra), 'ws', today);
  const state = states[0];
  if (!state) throw new Error('no card state');
  return state;
}

describe('bills of a card that posts installments after closing', () => {
  it('keeps the installments in the bill that closed today', async () => {
    const state = await stateOn('2026-12-01');
    expect(state.openMonth).toBe('2027-01');
    const closed = state.bills.find((bill) => bill.month === '2026-12');
    // 50,50 + 27,08 + 40,38 + 57,05 + 48,18: each installment once.
    expect(closed).toMatchObject({
      source: 'DERIVED',
      status: 'CLOSED',
      dueDate: '2026-12-07',
      transactionCount: 0,
      totalCents: 22_319,
      pendingInstallmentsCents: 22_319,
    });
    expect(state.bills.find((bill) => bill.month === '2027-01')).toMatchObject({
      status: 'OPEN',
      totalCents: 10_523,
    });
    expect(state.commitments.map((slot) => [slot.month, slot.totalCents]).slice(0, 2)).toEqual([
      ['2027-02', 5_705],
      ['2027-03', 0],
    ]);
  });

  it('projects the same installments while the bill is still open', async () => {
    const state = await stateOn('2026-11-30');
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      status: 'OPEN',
      totalCents: 22_319,
    });
  });

  it('lets the bank’s bill replace the estimate', async () => {
    const state = await stateOn('2026-12-02', [...knownBills, providerBill('2026-12-07', 21_800)]);
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      source: 'PROVIDER',
      status: 'CLOSED',
      totalCents: 21_800,
      pendingInstallmentsCents: 0,
    });
  });

  it('drops the estimate once the due date has passed', async () => {
    const state = await stateOn('2026-12-08');
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      totalCents: 0,
      pendingInstallmentsCents: 0,
    });
  });

  // The bank posts pix a #3 (47,64 + 2,86) and pix b #2 (25,79 + 1,29) of the December bill.
  const arrived = (date: string) => [
    ...installment(date, 'pix a', 3, 3, 4_764, 286),
    ...installment(date, 'pix b', 2, 2, 2_579, 129),
  ];

  it.each([
    ['inside the closed cycle', '2026-11-10'],
    ['after the closing', '2026-12-02'],
  ])('counts installments posted %s once', async (_, date) => {
    const state = await stateOn('2026-12-03', knownBills, arrived(date));
    // Same December total; the posted rows replace their share of the estimate.
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      status: 'CLOSED',
      transactionCount: 4,
      totalCents: 22_319,
      pendingInstallmentsCents: 14_561,
    });
    expect(state.bills.find((bill) => bill.month === '2027-01')).toMatchObject({
      status: 'OPEN',
      transactionCount: 0,
      totalCents: 10_523,
      pendingInstallmentsCents: 10_523,
    });
    expect(state.commitments.map((slot) => [slot.month, slot.totalCents]).slice(0, 2)).toEqual([
      ['2027-02', 5_705],
      ['2027-03', 0],
    ]);
  });

  it('keeps installments posted after the closing in their bill once it is due', async () => {
    const state = await stateOn('2026-12-08', knownBills, arrived('2026-12-02'));
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      totalCents: 7_758,
      pendingInstallmentsCents: 0,
    });
    expect(state.bills.find((bill) => bill.month === '2027-01')).toMatchObject({
      totalCents: 10_523,
    });
  });

  // Inter posts the whole December bill at once: every purchase's installment, in one batch.
  const wholeBill = (date: string) => [
    ...arrived(date),
    ...installment(date, 'pix c', 2, 2, 3_800, 238),
    ...installment(date, 'pix d', 2, 4, 4_800, 905),
    ...installment(date, 'pix e', 2, 3, 4_300, 518),
  ];

  it.each([
    ['dated inside the closed cycle', '2026-11-10', '2026-12-03'],
    ['dated after the closing', '2026-12-02', '2026-12-03'],
    ['dated after the closing, past the due date', '2026-12-02', '2026-12-08'],
  ])('counts a whole bill posted at once only once: %s', async (_, date, today) => {
    const state = await stateOn(today, knownBills, wholeBill(date));
    expect(state.bills.find((bill) => bill.month === '2026-12')).toMatchObject({
      transactionCount: 10,
      totalCents: 22_319,
      pendingInstallmentsCents: 0,
    });
    expect(state.bills.find((bill) => bill.month === '2027-01')).toMatchObject({
      transactionCount: 0,
      totalCents: 10_523,
      pendingInstallmentsCents: 10_523,
    });
    // pix a's interest #3 stays with pix a; pix e's interest still owes #3 in January.
    const interest = state.plans
      .filter((plan) => plan.description === 'Juros parcelado' && plan.totalInstallments === 3)
      .map((plan) => [plan.firstBillMonth, plan.paidInstallments, plan.transactionIds.length]);
    expect(interest.sort()).toEqual([
      ['2026-10', 3, 3],
      ['2026-11', 2, 2],
    ]);
  });
});
