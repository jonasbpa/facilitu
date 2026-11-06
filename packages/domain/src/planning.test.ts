import { describe, expect, it } from 'vitest';

import {
  budgetLevel,
  emergencyFundTarget,
  forecastCashFlow,
  monthlyNeeded,
  occurrences,
  type RecurringRule,
} from './index.js';

const salary: RecurringRule = {
  id: 'salary',
  name: 'Salário',
  amountCents: 800_000,
  dayOfMonth: 5,
  startMonth: null,
  endMonth: null,
};
const rent: RecurringRule = {
  id: 'rent',
  name: 'Aluguel',
  amountCents: -350_000,
  dayOfMonth: 31,
  startMonth: null,
  endMonth: '2026-12',
};

describe('recurring entries', () => {
  it('falls on its day, clamped to short months, inside its months', () => {
    expect(occurrences(rent, '2026-11-06', '2027-02-28')).toEqual(['2026-11-30', '2026-12-31']);
    expect(occurrences(salary, '2026-11-05', '2027-01-10')).toEqual(['2026-12-05', '2027-01-05']);
    expect(occurrences({ ...salary, startMonth: '2027-01' }, '2026-11-01', '2027-01-31')).toEqual([
      '2027-01-05',
    ]);
  });
});

describe('cash flow forecast', () => {
  it('walks the balance through entries and bills and finds the lowest point', () => {
    const forecast = forecastCashFlow({
      today: '2026-11-06',
      horizonDays: 30,
      startBalanceCents: 100_000,
      recurring: [salary, rent],
      bills: [
        { accountId: 'card', dueDate: '2026-11-10', amountCents: 150_000 },
        { accountId: 'card', dueDate: '2026-11-01', amountCents: 10_000 },
        { accountId: 'card', dueDate: '2027-02-10', amountCents: 99_000 },
      ],
    });
    expect(forecast.days).toHaveLength(30);
    expect(forecast.days[0]).toMatchObject({ date: '2026-11-07', balanceCents: 90_000 });
    expect(forecast.lowest).toEqual({ date: '2026-11-30', balanceCents: -410_000 });
    expect(forecast.endBalanceCents).toBe(390_000);
    expect(forecast.incomeCents).toBe(800_000);
    expect(forecast.expenseCents).toBe(510_000);
  });
});

describe('goals and budgets', () => {
  it('targets six months of average spending, ignoring empty months', () => {
    expect(emergencyFundTarget([0, 400_000, 500_000, 600_000])).toBe(3_000_000);
    expect(emergencyFundTarget([])).toBe(0);
  });

  it('spreads what is missing over the months left, target month included', () => {
    expect(monthlyNeeded(1_200_000, 200_000, '2026-11-06', '2027-10-31')).toBe(83_334);
    expect(monthlyNeeded(100, 200, '2026-11-06', null)).toBe(0);
    expect(monthlyNeeded(100, 0, '2026-11-06', null)).toBeNull();
    expect(monthlyNeeded(100, 0, '2026-11-06', '2026-01-01')).toBe(100);
  });

  it('grades budgets at 80% and past 100%', () => {
    expect(budgetLevel(79, 100)).toBe('ok');
    expect(budgetLevel(80, 100)).toBe('warning');
    expect(budgetLevel(101, 100)).toBe('over');
    expect(budgetLevel(1, 0)).toBe('over');
  });
});
