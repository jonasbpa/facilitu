import { describe, expect, it } from 'vitest';

import {
  isValidRange,
  monthsPeriod,
  normalizePeriod,
  periodFromSearch,
  periodRange,
  periodToSearch,
  previousRange,
  rangeMonths,
  shiftPeriod,
  wholeMonths,
  wholeYears,
  yearsPeriod,
} from './periods.js';

describe('periods', () => {
  it('spans months, years and ranges', () => {
    expect(periodRange({ kind: 'month', month: '2028-02' })).toEqual({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(periodRange({ kind: 'year', year: 2026 })).toEqual({
      from: '2026-01-01',
      to: '2026-12-31',
    });
  });

  it('counts whole months only when the range starts on a 1st and ends on a last day', () => {
    expect(wholeMonths({ from: '2026-09-01', to: '2026-11-30' })).toBe(3);
    expect(wholeMonths({ from: '2026-09-01', to: '2026-11-29' })).toBeNull();
    expect(wholeMonths({ from: '2026-09-02', to: '2026-11-30' })).toBeNull();
  });

  it('turns exact months and years back into their kind', () => {
    expect(normalizePeriod({ from: '2026-11-01', to: '2026-11-30' })).toEqual({
      kind: 'month',
      month: '2026-11',
    });
    expect(normalizePeriod({ from: '2026-01-01', to: '2026-12-31' })).toEqual({
      kind: 'year',
      year: 2026,
    });
    expect(normalizePeriod({ from: '2026-02-01', to: '2027-01-31' }).kind).toBe('range');
    expect(monthsPeriod('2026-11', '2026-09')).toEqual({
      kind: 'range',
      from: '2026-09-01',
      to: '2026-11-30',
    });
  });

  it('steps months, years, whole-month spans and day spans', () => {
    expect(shiftPeriod({ kind: 'month', month: '2026-01' }, -1)).toEqual({
      kind: 'month',
      month: '2025-12',
    });
    expect(shiftPeriod({ kind: 'year', year: 2026 }, 1)).toEqual({ kind: 'year', year: 2027 });
    expect(shiftPeriod({ kind: 'range', from: '2026-09-01', to: '2026-11-30' }, 1)).toEqual({
      kind: 'range',
      from: '2026-12-01',
      to: '2027-02-28',
    });
    expect(shiftPeriod({ kind: 'range', from: '2026-11-01', to: '2026-11-15' }, -1)).toEqual({
      kind: 'range',
      from: '2026-10-17',
      to: '2026-10-31',
    });
  });

  it('compares with the span of the same size before', () => {
    expect(previousRange({ from: '2026-03-01', to: '2026-03-31' })).toEqual({
      from: '2026-02-01',
      to: '2026-02-28',
    });
    expect(previousRange({ from: '2026-01-01', to: '2026-12-31' })).toEqual({
      from: '2025-01-01',
      to: '2025-12-31',
    });
  });

  it('spans several whole years and steps by their count', () => {
    const period = yearsPeriod(2026, 2024);
    expect(period).toEqual({ kind: 'range', from: '2024-01-01', to: '2026-12-31' });
    expect(wholeYears(periodRange(period))).toBe(3);
    expect(wholeYears({ from: '2024-01-01', to: '2026-11-30' })).toBeNull();
    expect(yearsPeriod(2025, 2025)).toEqual({ kind: 'year', year: 2025 });
    expect(shiftPeriod(period, -1)).toEqual({
      kind: 'range',
      from: '2021-01-01',
      to: '2023-12-31',
    });
  });

  it('lists the months a range touches', () => {
    expect(rangeMonths({ from: '2026-11-20', to: '2027-01-05' })).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
  });

  it('reads search params: range, then year, then month, then the fallback', () => {
    expect(
      periodFromSearch({ from: '2026-11-01', to: '2026-11-15', month: '2026-01' }, '2026-11'),
    ).toEqual({ kind: 'range', from: '2026-11-01', to: '2026-11-15' });
    expect(periodFromSearch({ year: '2025' }, '2026-11')).toEqual({ kind: 'year', year: 2025 });
    // Past MAX_PERIOD_DAYS (ten years) the range is ignored, as the API rejects it.
    expect(periodFromSearch({ from: '2015-01-01', to: '2026-12-31' }, '2026-11')).toEqual({
      kind: 'month',
      month: '2026-11',
    });
    expect(isValidRange({ from: '2017-01-01', to: '2026-12-31' })).toBe(true);
    expect(periodFromSearch({ month: '2026-02' }, '2026-11')).toEqual({
      kind: 'month',
      month: '2026-02',
    });
    expect(periodFromSearch({ from: '2026-11-15', to: '2026-11-01' }, '2026-11')).toEqual({
      kind: 'month',
      month: '2026-11',
    });
    expect(periodToSearch({ kind: 'year', year: 2025 })).toEqual({
      month: undefined,
      year: 2025,
      from: undefined,
      to: undefined,
    });
  });
});
