import { describe, expect, it } from 'vitest';

import { centsFromDb, centsToDb, nullableCentsFromDb } from './money.js';

describe('bigint cents', () => {
  it('round-trips safe integers', () => {
    expect(centsFromDb(centsToDb(-8990))).toBe(-8990);
    expect(nullableCentsFromDb(null)).toBeNull();
  });

  it('fails loudly outside safe integers', () => {
    expect(() => centsFromDb(2n ** 60n)).toThrow(RangeError);
    expect(() => centsToDb(1.5)).toThrow(RangeError);
  });
});
