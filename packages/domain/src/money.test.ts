import { describe, expect, it } from 'vitest';

import {
  absCents,
  allocateCents,
  assertCents,
  directionOf,
  fromCents,
  isCents,
  isInflow,
  isOutflow,
  negateCents,
  signOfCents,
  splitCents,
  sumCents,
  toCents,
  withDirection,
} from './money.js';

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('toCents', () => {
  it.each([
    [0, 0],
    [1, 100],
    [89.9, 8990],
    [1234.56, 123456],
    [0.01, 1],
    [0.1, 10],
    [0.29, 29],
    [1.15, 115],
    [4.35, 435],
    [8.2, 820],
    [19.99, 1999],
    [123456789.12, 12345678912],
  ])('converts %d to %d cents', (amount, cents) => {
    expect(toCents(amount)).toBe(cents);
  });

  it('is not fooled by binary representation error', () => {
    // 1.005 * 100 === 100.49999999999999 in IEEE 754.
    expect(Math.round(1.005 * 100)).toBe(100);
    expect(toCents(1.005)).toBe(101);
    expect(toCents(0.1 + 0.2)).toBe(30);
    expect(toCents(2.675)).toBe(268);
  });

  it('rounds half away from zero on the third decimal', () => {
    expect(toCents(0.004)).toBe(0);
    expect(toCents(0.005)).toBe(1);
    expect(toCents(10.0049)).toBe(1000);
    expect(toCents(-0.005)).toBe(-1);
    expect(toCents(-1.005)).toBe(-101);
  });

  it('keeps the sign convention for outgoing amounts', () => {
    expect(toCents(-89.9)).toBe(-8990);
    expect(toCents(-0.01)).toBe(-1);
  });

  it('never returns negative zero', () => {
    expect(Object.is(toCents(-0), 0)).toBe(true);
    expect(Object.is(toCents(-0.001), 0)).toBe(true);
    expect(Object.is(toCents(-1e-9), 0)).toBe(true);
  });

  it('treats amounts below exponent notation as zero', () => {
    expect(toCents(1e-7)).toBe(0);
    expect(toCents(0.000001)).toBe(0);
  });

  it('rejects values that are not finite or do not fit in safe cents', () => {
    expect(() => toCents(Number.NaN)).toThrow(RangeError);
    expect(() => toCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => toCents(1e14)).toThrow(RangeError);
    expect(() => toCents(-1e21)).toThrow(RangeError);
  });

  it('round-trips with fromCents for two-decimal amounts', () => {
    for (let cents = -1000; cents <= 1000; cents += 7) {
      expect(toCents(fromCents(cents))).toBe(cents);
    }
  });
});

describe('isCents / assertCents', () => {
  it('accepts safe integers only', () => {
    expect(isCents(0)).toBe(true);
    expect(isCents(-150)).toBe(true);
    expect(isCents(1.5)).toBe(false);
    expect(isCents(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
    expect(isCents('100')).toBe(false);
  });

  it('throws with the label', () => {
    expect(() => {
      assertCents(1.5, 'total');
    }).toThrow(/total must be a safe integer/);
  });
});

describe('fromCents', () => {
  it('converts to a decimal number', () => {
    expect(fromCents(8990)).toBe(89.9);
    expect(fromCents(-1)).toBe(-0.01);
  });

  it('rejects fractional cents', () => {
    expect(() => fromCents(1.5)).toThrow(RangeError);
  });
});

describe('sumCents', () => {
  it('adds integer amounts', () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([100, -30, 5])).toBe(75);
  });

  it('fails on overflow and on fractional input', () => {
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
    expect(() => sumCents([1, 0.5])).toThrow(RangeError);
  });
});

describe('splitCents', () => {
  it('splits evenly when possible', () => {
    expect(splitCents(900, 3)).toEqual([300, 300, 300]);
  });

  it('gives leftover cents to the first parts', () => {
    expect(splitCents(10000, 3)).toEqual([3334, 3333, 3333]);
    expect(splitCents(101, 4)).toEqual([26, 25, 25, 25]);
  });

  it('splits negative totals into negative parts', () => {
    expect(splitCents(-10000, 3)).toEqual([-3334, -3333, -3333]);
  });

  it('handles totals smaller than the number of parts', () => {
    expect(splitCents(2, 5)).toEqual([1, 1, 0, 0, 0]);
    expect(splitCents(-2, 3)).toEqual([-1, -1, 0]);
    expect(splitCents(0, 3).every((part) => Object.is(part, 0))).toBe(true);
  });

  it('always adds up to the total and parts differ by at most one cent', () => {
    for (const total of [1, 7, 99, 12345, 999999, -1, -4321]) {
      for (const parts of [1, 2, 3, 6, 10, 12, 24]) {
        const result = splitCents(total, parts);
        expect(result).toHaveLength(parts);
        expect(sum(result)).toBe(total);
        const magnitudes = result.map(Math.abs);
        expect(Math.max(...magnitudes) - Math.min(...magnitudes)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('rejects invalid input', () => {
    expect(() => splitCents(100, 0)).toThrow(RangeError);
    expect(() => splitCents(100, 1.5)).toThrow(RangeError);
    expect(() => splitCents(10.5, 2)).toThrow(RangeError);
  });
});

describe('allocateCents', () => {
  it('allocates proportionally', () => {
    expect(allocateCents(10000, [70, 30])).toEqual([7000, 3000]);
    expect(allocateCents(10000, [1, 1, 1])).toEqual([3334, 3333, 3333]);
  });

  it('gives leftover cents to the largest remainders', () => {
    // 100 * [0.333, 0.333, 0.334] = 33.3, 33.3, 33.4
    expect(allocateCents(100, [333, 333, 334])).toEqual([33, 33, 34]);
  });

  it('keeps the sign and supports zero weights', () => {
    expect(allocateCents(-1000, [1, 0, 3])).toEqual([-250, 0, -750]);
  });

  it('always adds up to the total', () => {
    const weightSets = [[1], [1, 2], [3, 3, 4], [0.2, 0.5, 0.3], [5, 1, 1, 1, 1, 1]];
    for (const total of [1, 99, 100, 12345, -777]) {
      for (const weights of weightSets) {
        expect(sum(allocateCents(total, weights))).toBe(total);
      }
    }
  });

  it('rejects invalid weights', () => {
    expect(() => allocateCents(100, [])).toThrow(RangeError);
    expect(() => allocateCents(100, [0, 0])).toThrow(RangeError);
    expect(() => allocateCents(100, [1, -1])).toThrow(RangeError);
    expect(() => allocateCents(100, [Number.NaN])).toThrow(RangeError);
  });
});

describe('sign helpers', () => {
  it('reads the direction of a movement', () => {
    expect(signOfCents(-5)).toBe(-1);
    expect(signOfCents(0)).toBe(0);
    expect(signOfCents(5)).toBe(1);
    expect(isInflow(320000)).toBe(true);
    expect(isInflow(0)).toBe(false);
    expect(isOutflow(-8990)).toBe(true);
    expect(isOutflow(0)).toBe(false);
    expect(directionOf(-1)).toBe('out');
    expect(directionOf(1)).toBe('in');
    expect(directionOf(0)).toBeNull();
  });

  it('negates and takes the absolute value without negative zero', () => {
    expect(absCents(-8990)).toBe(8990);
    expect(negateCents(8990)).toBe(-8990);
    expect(Object.is(negateCents(0), 0)).toBe(true);
  });

  it('applies a direction regardless of the input sign', () => {
    expect(withDirection(8990, 'out')).toBe(-8990);
    expect(withDirection(-8990, 'out')).toBe(-8990);
    expect(withDirection(-8990, 'in')).toBe(8990);
    expect(Object.is(withDirection(0, 'out'), 0)).toBe(true);
  });
});
