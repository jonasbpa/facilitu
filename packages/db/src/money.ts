/**
 * Amounts are stored as bigint cents (ADR 0005) and handled as safe-integer numbers everywhere
 * else. Household amounts are far below 2^53 cents; a value beyond it is a bug, so fail loudly.
 */
export function centsFromDb(value: bigint): number {
  const cents = Number(value);
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`stored amount does not fit in safe integer cents: ${value.toString()}`);
  }
  return cents;
}

export function centsToDb(cents: number): bigint {
  if (!Number.isSafeInteger(cents)) {
    throw new RangeError(`cents must be a safe integer, got ${String(cents)}`);
  }
  return BigInt(cents);
}

export function nullableCentsFromDb(value: bigint | null): number | null {
  return value === null ? null : centsFromDb(value);
}
