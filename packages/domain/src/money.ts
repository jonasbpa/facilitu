/**
 * Money is handled as integer cents everywhere (ADR 0005).
 *
 * Sign convention: negative = money out, positive = money in.
 */
export type Cents = number;

/** Direction of a movement: `in` is money received, `out` is money spent. */
export type Direction = 'in' | 'out';

/** Largest absolute decimal amount `toCents` accepts (cents must stay a safe integer). */
const MAX_DECIMAL_AMOUNT = Number.MAX_SAFE_INTEGER / 100;

/** Avoids leaking `-0` out of arithmetic on negative amounts. */
function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

export function isCents(value: unknown): value is Cents {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

export function assertCents(value: number, label = 'amount'): asserts value is Cents {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`${label} must be a safe integer number of cents, got ${String(value)}`);
  }
}

/**
 * Converts a decimal amount, as providers send it in JSON (for example `89.9`), into integer
 * cents.
 *
 * `Math.round(value * 100)` is not reliable on its own: in binary floating point
 * `1.005 * 100 === 100.49999999999999`, so it would round to 100. Instead this reads the
 * shortest decimal representation of the number (the same digits the provider wrote) and rounds
 * half away from zero on the third decimal digit, so `x` and `-x` always convert symmetrically.
 *
 * @throws RangeError when the amount is not finite or does not fit in safe integer cents.
 */
export function toCents(amount: number): Cents {
  if (!Number.isFinite(amount)) {
    throw new RangeError(`amount must be a finite number, got ${String(amount)}`);
  }
  const magnitude = Math.abs(amount);
  if (magnitude > MAX_DECIMAL_AMOUNT) {
    throw new RangeError(`amount ${String(amount)} does not fit in safe integer cents`);
  }
  // Below this, Number#toString switches to exponent notation; such values round to 0 cents.
  if (magnitude < 1e-6) {
    return 0;
  }

  const [integerDigits = '0', fractionDigits = ''] = magnitude.toString().split('.');
  const fraction = fractionDigits.padEnd(3, '0');
  const roundUp = Number(fraction[2]) >= 5 ? 1 : 0;
  const cents = Number(integerDigits) * 100 + Number(fraction.slice(0, 2)) + roundUp;

  assertCents(cents);
  return normalizeZero(amount < 0 ? -cents : cents);
}

/** Converts cents back to a decimal number, for display APIs such as `Intl.NumberFormat`. */
export function fromCents(cents: Cents): number {
  assertCents(cents);
  return cents / 100;
}

/** Sums amounts in cents, failing loudly instead of silently losing precision. */
export function sumCents(amounts: readonly Cents[]): Cents {
  let total = 0;
  for (const amount of amounts) {
    assertCents(amount);
    total += amount;
    assertCents(total, 'sum');
  }
  return total;
}

/**
 * Splits a total into `parts` amounts that differ by at most one cent and add up exactly to the
 * total. Leftover cents go to the first parts, as Brazilian installment plans usually do
 * (R$ 100,00 in 3x = 33,34 + 33,33 + 33,33). Negative totals split into negative parts.
 */
export function splitCents(total: Cents, parts: number): Cents[] {
  assertCents(total, 'total');
  if (!Number.isSafeInteger(parts) || parts < 1) {
    throw new RangeError(`parts must be a positive integer, got ${String(parts)}`);
  }
  const sign = total < 0 ? -1 : 1;
  const magnitude = Math.abs(total);
  const base = Math.floor(magnitude / parts);
  const remainder = magnitude - base * parts;

  return Array.from({ length: parts }, (_, index) =>
    normalizeZero(sign * (base + (index < remainder ? 1 : 0))),
  );
}

/**
 * Allocates a total proportionally to `weights` (for example a split of 70/30) using the
 * largest remainder method, so the parts add up exactly to the total. Ties go to the earlier
 * weight.
 */
export function allocateCents(total: Cents, weights: readonly number[]): Cents[] {
  assertCents(total, 'total');
  if (weights.length === 0) {
    throw new RangeError('weights must not be empty');
  }
  if (weights.some((weight) => !Number.isFinite(weight) || weight < 0)) {
    throw new RangeError('weights must be finite and non-negative');
  }
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);
  if (weightSum <= 0) {
    throw new RangeError('weights must not all be zero');
  }

  const sign = total < 0 ? -1 : 1;
  const magnitude = Math.abs(total);
  const shares = weights.map((weight, index) => {
    const exact = (magnitude * weight) / weightSum;
    const floor = Math.floor(exact);
    return { index, floor, fraction: exact - floor };
  });

  let leftover = magnitude - shares.reduce((sum, share) => sum + share.floor, 0);
  const byFraction = [...shares].sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  const result = shares.map((share) => share.floor);
  for (const share of byFraction) {
    if (leftover <= 0) break;
    result[share.index] = share.floor + 1;
    leftover -= 1;
  }

  return result.map((amount) => normalizeZero(sign * amount));
}

/** Returns -1 for money out, 1 for money in and 0 for zero. */
export function signOfCents(cents: Cents): -1 | 0 | 1 {
  assertCents(cents);
  return cents < 0 ? -1 : cents > 0 ? 1 : 0;
}

export function isInflow(cents: Cents): boolean {
  return signOfCents(cents) === 1;
}

export function isOutflow(cents: Cents): boolean {
  return signOfCents(cents) === -1;
}

/** Direction of a non-zero movement, or `null` for zero. */
export function directionOf(cents: Cents): Direction | null {
  const sign = signOfCents(cents);
  return sign === 0 ? null : sign === 1 ? 'in' : 'out';
}

export function absCents(cents: Cents): Cents {
  assertCents(cents);
  return Math.abs(cents);
}

export function negateCents(cents: Cents): Cents {
  assertCents(cents);
  return normalizeZero(-cents);
}

/**
 * Applies the sign convention to an unsigned amount: `out` becomes negative, `in` positive.
 * The sign of the input is ignored, so provider data with inconsistent signs is normalized.
 */
export function withDirection(cents: Cents, direction: Direction): Cents {
  const magnitude = absCents(cents);
  return normalizeZero(direction === 'out' ? -magnitude : magnitude);
}
