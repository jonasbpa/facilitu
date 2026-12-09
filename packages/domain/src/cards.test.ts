import { describe, expect, it } from 'vitest';

import {
  addMonths,
  bestPurchaseDay,
  billForDate,
  billOfMonth,
  billStatus,
  type CardMovement,
  carryOverpayments,
  closingDateFromDue,
  dayInMonth,
  deriveBills,
  groupInstallments,
  type InstallmentMovement,
  monthsBetween,
  monthsUntil,
  nextBusinessDay,
  parseInstallment,
  projectCommitments,
  simulateInstallments,
} from './index.js';

const nubank = { closingDay: 3, dueDay: 10 };
const lateClose = { closingDay: 25, dueDay: 5 };

describe('months', () => {
  it('adds and counts months across years', () => {
    expect(addMonths('2026-11', 3)).toBe('2027-02');
    expect(addMonths('2026-01', -1)).toBe('2025-12');
    expect(monthsBetween('2026-11', '2027-02')).toBe(3);
    expect(monthsUntil('2027-01', 3)).toEqual(['2026-11', '2026-12', '2027-01']);
  });

  it('clamps days to the month length', () => {
    expect(dayInMonth('2026-02', 31)).toBe('2026-02-28');
    expect(dayInMonth('2028-02', 30)).toBe('2028-02-29');
    expect(dayInMonth('2026-04', 31)).toBe('2026-04-30');
  });
});

describe('bill cycles', () => {
  it('puts purchases before the closing day in this month’s bill', () => {
    expect(billForDate('2026-11-02', nubank)).toEqual({
      month: '2026-11',
      startDate: '2026-10-03',
      closingDate: '2026-11-03',
      dueDate: '2026-11-10',
    });
  });

  it('moves purchases on or after the closing day to the next bill', () => {
    expect(billForDate('2026-11-03', nubank).month).toBe('2026-12');
    expect(billForDate('2026-11-20', nubank).dueDate).toBe('2026-12-10');
  });

  it('dues the next month when the due day is before the closing day', () => {
    expect(billOfMonth('2026-11', lateClose)).toEqual({
      month: '2026-11',
      startDate: '2026-10-25',
      closingDate: '2026-11-25',
      dueDate: '2026-12-05',
    });
    expect(closingDateFromDue('2026-12-05', lateClose)).toBe('2026-11-25');
    expect(closingDateFromDue('2026-11-10', nubank)).toBe('2026-11-03');
  });

  it('handles closing days the month does not have', () => {
    const card = { closingDay: 31, dueDay: 8 };
    expect(billOfMonth('2027-02', card).closingDate).toBe('2027-02-28');
    expect(billForDate('2027-02-28', card).month).toBe('2027-03');
  });

  it('finds the best purchase day and how long a purchase today waits', () => {
    expect(bestPurchaseDay('2026-11-01', nubank)).toEqual({
      day: 3,
      daysToPayToday: 9,
      nextBestDate: '2026-11-03',
    });
    expect(bestPurchaseDay('2026-11-03', nubank).daysToPayToday).toBe(37);
    expect(bestPurchaseDay('2026-11-04', nubank).nextBestDate).toBe('2026-12-03');
  });
});

describe('derived bills', () => {
  const movement = (
    id: string,
    date: string,
    amountCents: number,
    extra: Partial<CardMovement> = {},
  ): CardMovement => ({ id, date, amountCents, isPayment: false, categoryId: 'food', ...extra });

  const movements = [
    movement('a', '2026-10-05', -10_000),
    movement('b', '2026-10-20', -5_000, { categoryId: 'fuel' }),
    movement('c', '2026-11-01', 2_000),
    movement('d', '2026-11-04', -7_000),
    movement('p', '2026-11-08', 13_000, { isPayment: true, categoryId: null }),
  ];

  it('adds purchases, subtracts refunds and matches payments', () => {
    const [november, december] = deriveBills(
      movements,
      nubank,
      { fromMonth: '2026-11', toMonth: '2026-12' },
      '2026-11-20',
    );
    expect(november).toMatchObject({
      totalCents: 13_000,
      paidCents: 13_000,
      status: 'PAID',
      transactionCount: 3,
      byCategory: [
        { categoryId: 'food', totalCents: 8_000 },
        { categoryId: 'fuel', totalCents: 5_000 },
      ],
    });
    expect(december).toMatchObject({ totalCents: 7_000, status: 'OPEN' });
  });

  it('calls an unpaid bill past its due date unconfirmed, never overdue', () => {
    const unpaid = movements.filter((row) => row.id !== 'p');
    const [late] = deriveBills(
      [...unpaid, movement('old', '2026-09-10', 5_000, { isPayment: true })],
      nubank,
      { fromMonth: '2026-11', toMonth: '2026-11' },
      '2026-11-20',
    );
    expect(late?.status).toBe('UNCONFIRMED');
    const [unknown] = deriveBills(
      unpaid,
      nubank,
      { fromMonth: '2026-11', toMonth: '2026-11' },
      '2026-11-20',
    );
    expect(unknown?.status).toBe('UNCONFIRMED');
  });

  it('waits for the next business day before calling a bill unconfirmed', () => {
    const period = billOfMonth('2026-11', { closingDay: 30, dueDay: 7 });
    // Due Monday 7 December 2026: still on time that day, late on the 8th.
    expect(billStatus(period, '2026-12-07', 10_000, 0)).toBe('CLOSED');
    expect(billStatus(period, '2026-12-08', 10_000, 0)).toBe('UNCONFIRMED');
    // Due Saturday 5 June 2027: payable on Monday the 7th.
    const weekend = { ...period, dueDate: '2027-06-05' };
    expect(billStatus(weekend, '2027-06-07', 10_000, 0)).toBe('CLOSED');
    expect(billStatus(weekend, '2027-06-08', 10_000, 0)).toBe('UNCONFIRMED');
  });

  it('is not unconfirmed after the minimum payment, but needs a payment for that', () => {
    const period = billOfMonth('2026-11', { closingDay: 30, dueDay: 7 });
    expect(
      billStatus(period, '2026-12-08', 10_000, 1_500, {
        minimumPaymentCents: 1_500,
        onTimePaidCents: 1_500,
      }),
    ).toBe('CLOSED');
    // Only the whole minimum counts: nothing, or less than it, is still unconfirmed.
    expect(billStatus(period, '2026-12-08', 500, 0, { minimumPaymentCents: 75 })).toBe(
      'UNCONFIRMED',
    );
    expect(billStatus(period, '2026-12-08', 10_000, 1, { minimumPaymentCents: 75 })).toBe(
      'UNCONFIRMED',
    );
    expect(billStatus(period, '2026-12-08', 10_000, 74, { minimumPaymentCents: 75 })).toBe(
      'UNCONFIRMED',
    );
  });

  it('review M9: needs the minimum paid by the due date, and a payment for a small bill', () => {
    const period = billOfMonth('2026-11', { closingDay: 30, dueDay: 7 });
    // R$ 15 minimum paid on Dec 8, a day late: the rest is unconfirmed.
    expect(
      billStatus(period, '2026-12-09', 10_000, 1_500, {
        minimumPaymentCents: 1_500,
        onTimePaidCents: 0,
      }),
    ).toBe('UNCONFIRMED');
    // A R$ 0,90 bill is not paid by nothing.
    expect(billStatus(period, '2026-12-08', 90, 0)).toBe('UNCONFIRMED');
    expect(billStatus(period, '2026-12-08', 90, 90)).toBe('PAID');
    // IOF cents on a larger bill are still tolerated.
    expect(billStatus(period, '2026-12-08', 10_000, 9_950)).toBe('PAID');
  });
});

describe('business days', () => {
  it('skips weekends and national bank holidays', () => {
    expect(nextBusinessDay('2026-11-06')).toBe('2026-11-06');
    expect(nextBusinessDay('2026-11-07')).toBe('2026-11-09');
    expect(nextBusinessDay('2026-11-20')).toBe('2026-11-23');
    expect(nextBusinessDay('2026-04-03')).toBe('2026-04-06');
    expect(nextBusinessDay('2026-02-16')).toBe('2026-02-18');
    expect(nextBusinessDay('2026-06-04')).toBe('2026-06-05');
    expect(nextBusinessDay('2026-12-25')).toBe('2026-12-28');
  });
});

describe('installments', () => {
  it('parses installment suffixes', () => {
    expect(parseInstallment('MAGALU PARC 02/10')).toEqual({ number: 2, total: 10 });
    expect(parseInstallment('Loja 3/12')).toEqual({ number: 3, total: 12 });
    expect(parseInstallment('Parcela 1 de 6')).toEqual({ number: 1, total: 6 });
    expect(parseInstallment('Uber 12/11')).toBeNull();
    expect(parseInstallment('Padaria')).toBeNull();
  });

  const row = (
    id: string,
    date: string,
    installmentNumber: number,
    extra: Partial<InstallmentMovement> = {},
  ): InstallmentMovement => ({
    id,
    accountId: 'card',
    date,
    amountCents: -15_000,
    description: 'Magalu',
    merchantKey: 'magalu',
    installmentNumber,
    totalInstallments: 6,
    ...extra,
  });
  const days = new Map([['card', nubank]]);

  it('groups cycle-dated installments into one purchase', () => {
    const plans = groupInstallments(
      [row('1', '2026-09-15', 1), row('2', '2026-10-15', 2), row('3', '2026-11-15', 3)],
      days,
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      paidInstallments: 3,
      remainingInstallments: 3,
      remainingCents: 45_000,
      firstBillMonth: '2026-10',
      lastBillMonth: '2027-03',
      transactionIds: ['1', '2', '3'],
    });
  });

  it('groups purchase-dated installments and keeps two equal purchases apart', () => {
    const plans = groupInstallments(
      [
        row('1', '2026-09-15', 1),
        row('2', '2026-09-15', 2),
        row('x', '2026-11-20', 1),
        row('other', '2026-09-15', 1, { amountCents: -9_900 }),
      ],
      days,
    );
    expect(plans.map((plan) => plan.transactionIds.join(',')).sort()).toEqual([
      '1,2',
      'other',
      'x',
    ]);
  });

  it('keeps a first installment with rounding cents in the same purchase', () => {
    const plans = groupInstallments(
      [
        row('1', '2026-09-01', 1, { amountCents: -15_004 }),
        row('2', '2026-09-03', 2),
        row('3', '2026-10-03', 3),
      ],
      days,
    );
    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({ paidInstallments: 3, installmentCents: 15_000 });
  });

  it('tells two identical cycle-dated purchases apart', () => {
    const plans = groupInstallments(
      [
        row('a1', '2026-09-17', 1),
        row('b1', '2026-09-17', 1),
        row('a2', '2026-10-03', 2),
        row('b2', '2026-10-03', 2),
      ],
      days,
    );
    expect(plans.map((plan) => plan.transactionIds.join(',')).sort()).toEqual(['a1,a2', 'b1,b2']);
    expect(plans.every((plan) => plan.firstBillMonth === '2026-10')).toBe(true);
  });

  it('keeps Price-amortized installments of one purchase together', () => {
    const inter = new Map([['card', { closingDay: 1, dueDay: 7 }]]);
    const pix = (id: string, date: string, number: number, amountCents: number) =>
      row(id, date, number, {
        amountCents,
        description: 'PIX CRED PARC FERDINANDA',
        merchantKey: 'ferdinanda',
        totalInstallments: 3,
      });
    const interest = (id: string, date: string, number: number, amountCents: number) =>
      row(id, date, number, {
        amountCents,
        description: 'JUROS PARCELADO',
        merchantKey: 'juros parcelado',
        totalInstallments: 3,
      });
    const plans = groupInstallments(
      [
        pix('p1', '2026-09-15', 1, -4_241),
        interest('j1', '2026-09-15', 1, -809),
        pix('p2', '2026-10-08', 2, -4_495),
        interest('j2', '2026-10-08', 2, -555),
      ],
      inter,
    );
    expect(plans).toHaveLength(2);
    expect(plans.map((plan) => plan.transactionIds.join(',')).sort()).toEqual(['j1,j2', 'p1,p2']);
    expect(plans.every((plan) => plan.firstBillMonth === '2026-10')).toBe(true);
    expect(plans.find((plan) => plan.transactionIds.includes('p1'))).toMatchObject({
      paidInstallments: 2,
      installmentCents: 4_495,
      remainingCents: 4_495,
    });
    // Installment 3 is counted once: R$ 44,95 + 5,55 in the December bill.
    expect(projectCommitments(plans, '2026-12', 1)[0]?.totalCents).toBe(5_050);
  });

  it('keeps two purchases of one merchant apart when they share an installment number', () => {
    const inter = new Map([['card', { closingDay: 1, dueDay: 7 }]]);
    const interest = (id: string, date: string, amountCents: number) =>
      row(id, date, 1, {
        amountCents,
        description: 'JUROS PARCELADO',
        merchantKey: 'juros parcelado',
        totalInstallments: 2,
      });
    const plans = groupInstallments(
      [interest('a', '2026-10-10', -275), interest('b', '2026-10-14', -409)],
      inter,
    );
    expect(plans.map((plan) => plan.installmentCents).sort()).toEqual([275, 409]);
  });

  it('never bridges a gap in installment numbers between purchases of one merchant', () => {
    const inter = new Map([['card', { closingDay: 1, dueDay: 7 }]]);
    const interest = (id: string, date: string, number: number, amountCents: number) =>
      row(id, date, number, {
        amountCents,
        description: 'JUROS PARCELADO',
        merchantKey: 'juros parcelado',
        totalInstallments: 3,
      });
    // Purchase A has only installment 1 (November bill); purchase B shows only installment 3,
    // whose first bill is also November. Merged, A would read as paid 3/3.
    const plans = groupInstallments(
      [interest('a1', '2026-10-24', 1, -714), interest('b3', '2026-12-10', 3, -286)],
      inter,
    );
    expect(plans).toHaveLength(2);
    expect(plans.every((plan) => plan.firstBillMonth === '2026-11')).toBe(true);
    expect(plans.find((plan) => plan.transactionIds.includes('a1'))).toMatchObject({
      paidInstallments: 1,
      remainingCents: 1_428,
    });
  });

  it('joins an installment posted after its bill closed to its own purchase only', () => {
    const inter = new Map([['card', { closingDay: 1, dueDay: 7 }]]);
    const interest = (id: string, date: string, number: number, amountCents: number) =>
      row(id, date, number, {
        amountCents,
        description: 'JUROS PARCELADO',
        merchantKey: 'juros parcelado',
        totalInstallments: 3,
      });
    const plans = groupInstallments(
      [
        // Purchase A: first bill October; installment 3 belongs to December but is dated after
        // the December closing, so its own date points to a November first bill.
        interest('a1', '2026-09-15', 1, -809),
        interest('a2', '2026-10-08', 2, -555),
        interest('a3', '2026-12-02', 3, -286),
        // Purchase B: first bill November, installment 2 not posted yet.
        interest('b1', '2026-10-24', 1, -714),
      ],
      inter,
    );
    expect(plans.map((plan) => plan.transactionIds.join(',')).sort()).toEqual(['a1,a2,a3', 'b1']);
    expect(plans.find((plan) => plan.transactionIds.includes('a1'))).toMatchObject({
      firstBillMonth: '2026-10',
      paidInstallments: 3,
      remainingCents: 0,
    });
    expect(plans.find((plan) => plan.transactionIds.includes('b1'))).toMatchObject({
      firstBillMonth: '2026-11',
      paidInstallments: 1,
    });
    // B's installments 2 and 3 are still to come; A adds nothing more.
    expect(projectCommitments(plans, '2026-12', 2).map((slot) => slot.totalCents)).toEqual([
      714, 714,
    ]);
  });

  it('tells two purchases apart when both post their installments late', () => {
    const inter = new Map([['card', { closingDay: 1, dueDay: 7 }]]);
    const interest = (id: string, date: string, number: number, amountCents: number) =>
      row(id, date, number, {
        amountCents,
        description: 'JUROS PARCELADO',
        merchantKey: 'juros parcelado',
        totalInstallments: 3,
      });
    const plans = groupInstallments(
      [
        interest('a1', '2026-09-15', 1, -809),
        interest('a2', '2026-10-08', 2, -555),
        interest('b1', '2026-10-24', 1, -714),
        // The December bill posts after closing: A's #3 and B's #2, both in the January cycle.
        // A's #3 also reads as an on-time #3 of B; B already has a row in that cycle.
        interest('a3', '2026-12-02', 3, -286),
        interest('b2', '2026-12-02', 2, -518),
      ],
      inter,
    );
    expect(plans.map((plan) => plan.transactionIds.join(',')).sort()).toEqual([
      'a1,a2,a3',
      'b1,b2',
    ]);
    expect(plans.find((plan) => plan.transactionIds.includes('b1'))).toMatchObject({
      firstBillMonth: '2026-11',
      paidInstallments: 2,
      remainingCents: 518,
    });
    // Only B's #3 is still to come, in January.
    expect(projectCommitments(plans, '2026-12', 2).map((slot) => slot.totalCents)).toEqual([
      0, 518,
    ]);
  });

  it('projects the installments still to come per bill month', () => {
    const plans = groupInstallments([row('1', '2026-10-15', 1), row('2', '2026-11-15', 2)], days);
    // Installment 2 sits in the December bill; 3 to 6 come from January on.
    const commitments = projectCommitments(plans, '2026-12', 6);
    expect(commitments.map((slot) => slot.totalCents)).toEqual([
      0, 15_000, 15_000, 15_000, 15_000, 0,
    ]);
    expect(commitments[1]?.byAccount).toEqual({ card: 15_000 });
  });
});

describe('simulateInstallments', () => {
  it('puts each part in the right bill, the odd cents in the first', () => {
    const days = { closingDay: 13, dueDay: 20 };
    expect(simulateInstallments('2026-11-13', days, 100_000, 3)).toEqual([
      { number: 1, month: '2026-12', dueDate: '2026-12-20', amountCents: 33_334 },
      { number: 2, month: '2027-01', dueDate: '2027-01-20', amountCents: 33_333 },
      { number: 3, month: '2027-02', dueDate: '2027-02-20', amountCents: 33_333 },
    ]);
    expect(simulateInstallments('2026-11-12', days, 5_000, 1)).toEqual([
      { number: 1, month: '2026-11', dueDate: '2026-11-20', amountCents: 5_000 },
    ]);
  });
});

describe('carryOverpayments', () => {
  it('carries a surplus to the next bill', () => {
    expect(
      carryOverpayments([
        { totalCents: 100, paidCents: 200 },
        { totalCents: 100, paidCents: 0 },
      ]),
    ).toEqual([100, 100]);
  });

  it('passes nothing on from a bill whose total is not known', () => {
    expect(
      carryOverpayments([
        { totalCents: 100, paidCents: 200, totalUnknown: true },
        { totalCents: 100, paidCents: 0 },
      ]),
    ).toEqual([200, 0]);
  });
});
