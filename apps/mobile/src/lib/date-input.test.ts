import { describe, expect, it } from 'vitest';

import {
  dateToInput,
  maskDateInput,
  maskMonthInput,
  monthToInput,
  parseDateInput,
  parseMonthInput,
} from './date-input';

describe('date input', () => {
  it('masks digits while typing', () => {
    expect(maskDateInput('0')).toBe('0');
    expect(maskDateInput('0411')).toBe('04/11');
    expect(maskDateInput('04112026')).toBe('04/11/2026');
    expect(maskDateInput('04/11/20269')).toBe('04/11/2026');
  });

  it('reads real dates only', () => {
    expect(parseDateInput('04/11/2026')).toBe('2026-11-04');
    expect(parseDateInput('29/02/2028')).toBe('2028-02-29');
    expect(parseDateInput('29/02/2026')).toBeNull();
    expect(parseDateInput('31/04/2026')).toBeNull();
    expect(parseDateInput('4/11/2026')).toBeNull();
  });

  it('round-trips', () => {
    expect(parseDateInput(dateToInput('2026-11-04'))).toBe('2026-11-04');
  });

  it('handles months', () => {
    expect(maskMonthInput('112026')).toBe('11/2026');
    expect(parseMonthInput('11/2026')).toBe('2026-11');
    expect(parseMonthInput('13/2026')).toBeNull();
    expect(parseMonthInput(monthToInput('2026-01'))).toBe('2026-01');
  });
});
